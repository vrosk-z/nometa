import type {
	Document as XmlDocument,
	Element as XmlElement,
} from "@xmldom/xmldom";
import { type Unzipped, zipSync } from "fflate";
import { CoreError } from "../errors";
import type { EditableKey, FieldEdit } from "../format";
import type { ResolvedCleanOptions, RetainedEntry } from "../report";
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

/** Descriptive core props that a non-empty edit must reduce to only the ones
 * written. stripDocx leaves these in the bytes, so the writer blanks any that
 * the caller did not provide. */
const DESCRIPTIVE: { ns: string; local: string }[] = [
	{ ns: NS.dc, local: "title" },
	{ ns: NS.dc, local: "subject" },
	{ ns: NS.cp, local: "keywords" },
	{ ns: NS.dc, local: "description" },
];

/**
 * Normalize an edit date value to W3CDTF (ISO 8601 without milliseconds, the
 * form Word writes for dcterms). Accepts ISO 8601 or the EXIF
 * "YYYY:MM:DD HH:MM:SS" form (interpreted as UTC). Throws INVALID_EDIT_VALUE
 * naming the offending key when unparseable.
 */
function toW3cdtf(key: EditableKey, value: string): string {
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

/** Blank the text of the first `ns:local` element, if present. */
function blankEl(doc: XmlDocument, ns: string, local: string): void {
	const el = firstEl(doc, ns, local);
	if (el && (el.textContent ?? "").length > 0) {
		el.textContent = "";
	}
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
 * the provided descriptive/identity/date fields. Descriptive properties the
 * caller did not provide are blanked so the output carries precisely the edit
 * list (the empty-list case is handled by the top-level `edit()`, which routes
 * to `clean()` instead of calling this writer).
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
	const providedLocals = new Set<string>();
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
		providedLocals.add(`${spec.ns}|${spec.local}`);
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

	const doc = parseXml(corePart);
	// Blank descriptive props the caller did not provide (strip leaves them).
	for (const d of DESCRIPTIVE) {
		if (!providedLocals.has(`${d.ns}|${d.local}`)) {
			blankEl(doc, d.ns, d.local);
		}
	}
	// Write the provided fields.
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

	// Drop written keys from strip's removed/retained; the user-edit entry is now
	// the authority for those fields.
	const removed = stripped.removed.filter((e) => !writtenReaderKeys.has(e.key));
	const retained: RetainedEntry[] = stripped.retained
		.filter((e) => !writtenReaderKeys.has(e.key))
		.concat(userEdit);

	return { bytes: out, removed, retained, warnings: stripped.warnings };
}
