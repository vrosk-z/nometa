import type {
	Document as XmlDocument,
	Element as XmlElement,
} from "@xmldom/xmldom";
import { type Unzipped, zipSync } from "fflate";
import { CoreError } from "../errors";
import type { EditableKey, FieldEdit } from "../format";
import type { Entry, ResolvedCleanOptions, RetainedEntry } from "../report";
import {
	byTagNS,
	NS,
	PART,
	parseXml,
	readPackage,
	serializeXml,
} from "./ooxml";
import { readEntries } from "./read";
import { type StripResult, stripDocx } from "./strip";

/** Fixed timestamp for every repacked entry, matching stripDocx. */
const FIXED_MTIME = new Date("1980-01-01T00:00:00Z");

interface DocxEditSpec {
	ns: string;
	local: string;
	/** The reader key this element surfaces under (docx/read CORE_FIELDS). */
	readerKey: string;
	isDate: boolean;
}

/** EditableKey -> docProps/core.xml element + the reader key it surfaces under. */
const DOCX_EDITS: Partial<Record<EditableKey, DocxEditSpec>> = {
	"author.name": {
		ns: NS.dc,
		local: "creator",
		readerKey: "creator",
		isDate: false,
	},
	title: { ns: NS.dc, local: "title", readerKey: "title", isDate: false },
	subject: { ns: NS.dc, local: "subject", readerKey: "subject", isDate: false },
	keywords: {
		ns: NS.cp,
		local: "keywords",
		readerKey: "keywords",
		isDate: false,
	},
	description: {
		ns: NS.dc,
		local: "description",
		readerKey: "description",
		isDate: false,
	},
	"timestamp.original": {
		ns: NS.dcterms,
		local: "created",
		readerKey: "created",
		isDate: true,
	},
	"timestamp.modified": {
		ns: NS.dcterms,
		local: "modified",
		readerKey: "modified",
		isDate: true,
	},
};

const EXIF_DATE = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const ISO_DATE =
	/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function isLeapYear(year: number): boolean {
	return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isValidCalendarParts(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	second: number,
): boolean {
	if (month < 1 || month > 12) return false;
	const maxDay =
		month === 2 && isLeapYear(year) ? 29 : (DAYS_IN_MONTH[month - 1] ?? 0);
	if (day < 1 || day > maxDay) return false;
	return hour <= 23 && minute <= 59 && second <= 59;
}

/**
 * Normalize an edit date value to W3CDTF (ISO 8601 without milliseconds, the
 * form Word writes for dcterms). Accepts ISO 8601 or the EXIF
 * "YYYY:MM:DD HH:MM:SS" form (interpreted as UTC). Components are validated as
 * a real calendar instant (no 2020-02-30 / month 13 / hour 25 rollover).
 * Throws INVALID_EDIT_VALUE naming the offending key when unparseable.
 */
function toW3cdtf(key: EditableKey, value: string): string {
	let candidate = value;
	let year: number;
	let month: number;
	let day: number;
	let hour: number;
	let minute: number;
	let second: number;

	const exif = EXIF_DATE.exec(value);
	if (exif) {
		const [, y = "", mo = "", d = "", h = "", mi = "", s = ""] = exif;
		year = Number(y);
		month = Number(mo);
		day = Number(d);
		hour = Number(h);
		minute = Number(mi);
		second = Number(s);
		candidate = `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
	} else {
		const iso = ISO_DATE.exec(value);
		if (!iso) {
			throw new CoreError(
				"INVALID_EDIT_VALUE",
				`Value for "${key}" is not a valid date: ${value}`,
			);
		}
		const [, y = "", mo = "", d = "", h = "0", mi = "0", s = "0"] = iso;
		year = Number(y);
		month = Number(mo);
		day = Number(d);
		hour = Number(h);
		minute = Number(mi);
		second = Number(s);
	}

	if (!isValidCalendarParts(year, month, day, hour, minute, second)) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Value for "${key}" is not a valid date: ${value}`,
		);
	}
	const date = new Date(candidate);
	if (Number.isNaN(date.getTime())) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Value for "${key}" is not a valid date: ${value}`,
		);
	}
	return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Find the first `ns:local` element under the coreProperties root. */
function firstEl(
	doc: XmlDocument,
	ns: string,
	local: string,
): XmlElement | null {
	return byTagNS(doc, ns, local)[0] ?? null;
}

/**
 * Set (or create) a core-property element to `value`. dcterms date elements
 * carry the required `xsi:type="dcterms:W3CDTF"` attribute. The coreProperties
 * root already declares the cp/dc/dcterms/xsi prefixes in every fixture, so a
 * created element's qualified name resolves without adding namespace decls.
 */
function setEl(doc: XmlDocument, spec: DocxEditSpec, value: string): void {
	const prefix =
		spec.ns === NS.dc ? "dc" : spec.ns === NS.cp ? "cp" : "dcterms";
	let el = firstEl(doc, spec.ns, spec.local);
	if (!el) {
		el = doc.createElementNS(spec.ns, `${prefix}:${spec.local}`);
		doc.documentElement?.appendChild(el);
	}
	el.textContent = value;
	if (spec.isDate) {
		el.setAttributeNS(NS.xsi, "xsi:type", "dcterms:W3CDTF");
	}
}

/**
 * Edit a DOCX: run the metadata strip, then in docProps/core.xml write exactly
 * the provided descriptive/identity/date fields. stripDocx's always-on
 * identity pass already blanks every descriptive prop unconditionally, so the
 * output carries precisely the edit list without any extra blanking here (the
 * empty-list case is handled by the top-level `edit()`, which routes to
 * `clean()` instead of calling this writer).
 *
 * `user-edit` retained entries are derived by re-inspecting the output, so their
 * values match a re-inspection (and the edit verifier) exactly.
 */
export function writeDocx(
	bytes: Uint8Array,
	fields: FieldEdit[],
	options: ResolvedCleanOptions,
): StripResult {
	// Validate and collect specs first so an inapplicable key or bad date fails
	// before any repacking work.
	const applies: { spec: DocxEditSpec; value: string }[] = [];
	const writtenReaderKeys = new Set<string>();
	for (const f of fields) {
		const spec = DOCX_EDITS[f.key];
		if (!spec) {
			throw new CoreError(
				"INVALID_EDIT_VALUE",
				`Field "${f.key}" is not applicable to DOCX.`,
			);
		}
		const value = spec.isDate ? toW3cdtf(f.key, f.value) : f.value;
		applies.push({ spec, value });
		writtenReaderKeys.add(spec.readerKey);
	}

	const stripped = stripDocx(bytes, options);

	const files: Unzipped = readPackage(stripped.bytes);
	const corePart = files[PART.core];
	if (!corePart) {
		// Every editable field lives in docProps/core.xml; without it there is no
		// place to write and no override/relationship to hang a synthesized part
		// on that would round-trip through a reader. Treat as unsupported input.
		throw new CoreError(
			"INVALID_STRUCTURE",
			"DOCX has no docProps/core.xml to write metadata into.",
		);
	}

	const doc = parseXml(corePart, PART.core);
	// Descriptive props the caller did not provide are already blank: stripDocx's
	// always-on identity strip blanks title/subject/keywords/description
	// unconditionally. Only the provided fields need writing.
	for (const { spec, value } of applies) {
		setEl(doc, spec, value);
	}
	files[PART.core] = serializeXml(doc);

	// Repack deterministically (same policy as stripDocx).
	const zippable: Record<string, [Uint8Array, { mtime: Date; level: 6 }]> = {};
	for (const [name, part] of Object.entries(files)) {
		zippable[name] = [part, { mtime: FIXED_MTIME, level: 6 }];
	}
	const out = zipSync(zippable);

	// Derive user-edit retained entries from the actual output.
	const outEntries = readEntries(readPackage(out));
	const userEdit: RetainedEntry[] = outEntries
		.filter((e) => e.category === "privacy" && writtenReaderKeys.has(e.key))
		.map((e) => ({ ...e, retainReason: "user-edit" }));

	// Stripped originals stay in `removed` with their pre-edit values even when
	// the edit list overwrites that key: the old value really was removed, and
	// the receipt must not present it as kept. Original retained values (e.g.
	// kept timestamps) that the edit overwrote move to `removed` for the same
	// reason. The new values appear only as user-edit retained entries.
	const removed: Entry[] = [...stripped.removed];
	const retained: RetainedEntry[] = [];
	for (const entry of stripped.retained) {
		if (writtenReaderKeys.has(entry.key)) {
			removed.push({
				id: entry.id,
				category: entry.category,
				key: entry.key,
				label: entry.label,
				value: entry.value,
				...(entry.risk ? { risk: entry.risk } : {}),
			});
		} else {
			retained.push(entry);
		}
	}
	retained.push(...userEdit);

	return { bytes: out, removed, retained, warnings: stripped.warnings };
}
