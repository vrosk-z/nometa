import type { PDFDocument } from "pdf-lib";
import { CoreError } from "../errors";
import type { EditableKey, FieldEdit } from "../format";
import type { ResolvedCleanOptions, RetainedEntry } from "../report";
import { inspectPdf, loadPdf } from "./read";
import { type StripResult, stripPdf } from "./strip";

/**
 * Parse an edit date value into a Date. Accepts ISO 8601 directly and the EXIF
 * "YYYY:MM:DD HH:MM:SS" form (interpreted as UTC). Throws INVALID_EDIT_VALUE
 * naming the offending key when unparseable.
 */
function parseEditDate(key: EditableKey, value: string): Date {
	let candidate = value;
	const exif = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(value);
	if (exif) {
		candidate = `${exif[1]}-${exif[2]}-${exif[3]}T${exif[4]}Z`;
	}
	const date = new Date(candidate);
	if (Number.isNaN(date.getTime())) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Value for "${key}" is not a valid date: ${value}`,
		);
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
	const out = await doc.save({ useObjectStreams: true });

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
