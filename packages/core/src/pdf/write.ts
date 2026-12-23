import { type PDFDict, type PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { CoreError } from "../errors";
import type { EditableKey, FieldEdit } from "../format";
import type { ResolvedCleanOptions, RetainedEntry } from "../report";
import {
	getInfoDict,
	inspectPdf,
	loadPdf,
	pruneUnreachableObjects,
	savePdf,
} from "./read";
import { type StripResult, stripPdf } from "./strip";

function isLeapYear(year: number): boolean {
	return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
	if (month === 2) {
		return isLeapYear(year) ? 29 : 28;
	}
	if (month === 4 || month === 6 || month === 9 || month === 11) {
		return 30;
	}
	return 31;
}

function invalidDate(key: EditableKey, value: string): CoreError {
	return new CoreError(
		"INVALID_EDIT_VALUE",
		`Value for "${key}" is not a valid date: ${value}`,
	);
}

function assertCalendarParts(
	key: EditableKey,
	value: string,
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	second: number,
): void {
	if (
		year < 0 ||
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > daysInMonth(year, month) ||
		hour < 0 ||
		hour > 23 ||
		minute < 0 ||
		minute > 59 ||
		second < 0 ||
		second > 59
	) {
		throw invalidDate(key, value);
	}
}

/**
 * Parse an edit date value into a Date. Accepts ISO 8601 directly and the EXIF
 * "YYYY:MM:DD HH:MM:SS" form (interpreted as UTC). Calendar components are
 * validated before Date construction so invalid dates like February 30 do not
 * silently roll into the next month. Throws INVALID_EDIT_VALUE naming the
 * offending key when unparseable or out of range.
 */
function parseEditDate(key: EditableKey, value: string): Date {
	const exif = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
	if (exif) {
		const year = Number(exif[1]);
		const month = Number(exif[2]);
		const day = Number(exif[3]);
		const hour = Number(exif[4]);
		const minute = Number(exif[5]);
		const second = Number(exif[6]);
		assertCalendarParts(key, value, year, month, day, hour, minute, second);
		const date = new Date(0);
		date.setUTCFullYear(year, month - 1, day);
		date.setUTCHours(hour, minute, second, 0);
		return date;
	}

	const iso =
		/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(?:Z|([+-])(\d{2}):(\d{2}))?$/.exec(
			value,
		);
	if (!iso) {
		throw invalidDate(key, value);
	}
	const year = Number(iso[1]);
	const month = Number(iso[2]);
	const day = Number(iso[3]);
	const hour = iso[4] !== undefined ? Number(iso[4]) : 0;
	const minute = iso[5] !== undefined ? Number(iso[5]) : 0;
	const second = iso[6] !== undefined ? Number(iso[6]) : 0;
	assertCalendarParts(key, value, year, month, day, hour, minute, second);
	if (iso[8] !== undefined) {
		const offsetHour = Number(iso[9]);
		const offsetMinute = Number(iso[10]);
		if (offsetHour > 23 || offsetMinute > 59) {
			throw invalidDate(key, value);
		}
	}
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) {
		throw invalidDate(key, value);
	}
	return date;
}

/** Split a free-text keywords value into individual keywords for pdf-lib. */
function splitKeywords(value: string): string[] {
	return value
		.split(/[,;]/)
		.map((k) => k.trim())
		.filter((k) => k.length > 0);
}

interface PdfEditSpec {
	apply: (doc: PDFDocument, value: string) => void;
	/** The key `readPdfEntries` emits for this field, used to reconcile output. */
	readerKey: string;
}

/** EditableKey -> pdf-lib mutation + the reader key it later surfaces under. */
const PDF_EDITS: Partial<Record<EditableKey, PdfEditSpec>> = {
	"author.name": {
		apply: (doc, v) => doc.setAuthor(v),
		readerKey: "author.name",
	},
	title: { apply: (doc, v) => doc.setTitle(v), readerKey: "title" },
	subject: { apply: (doc, v) => doc.setSubject(v), readerKey: "subject" },
	keywords: {
		apply: (doc, v) => doc.setKeywords(splitKeywords(v)),
		readerKey: "keywords",
	},
	"software.creator": {
		apply: (doc, v) => doc.setCreator(v),
		readerKey: "software.creator",
	},
	"software.producer": {
		apply: (doc, v) => doc.setProducer(v),
		readerKey: "software.producer",
	},
	"timestamp.original": {
		apply: (doc, v) =>
			doc.setCreationDate(parseEditDate("timestamp.original", v)),
		readerKey: "timestamp.creation",
	},
	"timestamp.modified": {
		apply: (doc, v) =>
			doc.setModificationDate(parseEditDate("timestamp.modified", v)),
		readerKey: "timestamp.modification",
	},
};

const CUSTOM_INFO_PREFIX = "custom.";

function isCustomPdfKey(key: string): key is `custom.${string}` {
	return (
		key.startsWith(CUSTOM_INFO_PREFIX) && key.length > CUSTOM_INFO_PREFIX.length
	);
}

function setCustomInfoField(
	doc: PDFDocument,
	key: string,
	value: string,
): void {
	const name = key.slice(CUSTOM_INFO_PREFIX.length);
	if (name.length === 0) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Field "${key}" has an empty custom property name.`,
		);
	}
	let info = getInfoDict(doc);
	if (!info) {
		info = doc.context.obj({}) as PDFDict;
		doc.context.trailerInfo.Info = doc.context.register(info);
	}
	info.set(PDFName.of(name), PDFHexString.fromText(value));
}

/**
 * Edit a PDF: run the metadata strip (which deletes every Info key and every
 * XMP `/Metadata` stream), reload the cleaned bytes, then set exactly the
 * provided Info fields.
 * Because strip clears the whole Info dictionary, the output carries precisely
 * the written fields and nothing else: no residual to blank.
 *
 * The `user-edit` retained entries are derived by re-inspecting the output, so
 * their values match what a re-inspection (and the verifier) reads back exactly
 *: dates round-trip through pdf-lib's PDFString.fromDate / toISOString, and
 * keywords through the space-joined normalization.
 */
export async function writePdf(
	bytes: Uint8Array,
	fields: FieldEdit[],
	options: ResolvedCleanOptions,
): Promise<StripResult> {
	// Validate/collect specs first so an inapplicable key fails before any work.
	const writtenReaderKeys = new Set<string>();
	const applies: { spec: PdfEditSpec; value: string }[] = [];
	for (const f of fields) {
		if (isCustomPdfKey(f.key)) {
			applies.push({
				spec: {
					apply: (doc, value) => setCustomInfoField(doc, f.key, value),
					readerKey: "custom",
				},
				value: f.value,
			});
			writtenReaderKeys.add("custom");
			continue;
		}
		const spec = PDF_EDITS[f.key];
		if (!spec) {
			throw new CoreError(
				"INVALID_EDIT_VALUE",
				`Field "${f.key}" is not applicable to PDF.`,
			);
		}
		// Validate date values up front (parseEditDate throws on bad input).
		if (f.key === "timestamp.original" || f.key === "timestamp.modified") {
			parseEditDate(f.key, f.value);
		}
		applies.push({ spec, value: f.value });
		writtenReaderKeys.add(spec.readerKey);
	}

	const stripped = await stripPdf(bytes, options);

	const doc = await loadPdf(stripped.bytes);
	for (const { spec, value } of applies) {
		spec.apply(doc, value);
	}
	pruneUnreachableObjects(doc);
	const out = await savePdf(doc);

	// Derive user-edit retained entries from the actual output so their values
	// match a re-inspection exactly.
	const { entries } = await inspectPdf(out);
	const userEdit: RetainedEntry[] = entries
		.filter((e) => e.category === "privacy" && writtenReaderKeys.has(e.key))
		.map((e) => ({ ...e, retainReason: "user-edit" }));

	// Keep strip's provenance/kept-timestamp retains, but drop any whose key the
	// user just rewrote (the user-edit entry supersedes the stale value).
	const retained: RetainedEntry[] = stripped.retained
		.filter((e) => !writtenReaderKeys.has(e.key))
		.concat(userEdit);

	return {
		bytes: out,
		removed: stripped.removed,
		retained,
		warnings: stripped.warnings,
	};
}
