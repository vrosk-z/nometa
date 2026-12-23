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
const VT_NS =
	"http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes";
const CUSTOM_FMTID = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}";
const CUSTOM_REL_TYPE =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";
const CUSTOM_CONTENT_TYPE =
	"application/vnd.openxmlformats-officedocument.custom-properties+xml";

interface DocxEditSpec {
	part: string;
	ns: string;
	local: string;
	/** The reader key this element surfaces under (docx/read). */
	readerKey: string;
	isDate: boolean;
}

const CORE = PART.core;
const APP = PART.app;

/** EditableKey -> docProps XML element + the reader key it surfaces under. */
const DOCX_EDITS: Partial<Record<EditableKey, DocxEditSpec>> = {
	"author.name": {
		part: CORE,
		ns: NS.dc,
		local: "creator",
		readerKey: "creator",
		isDate: false,
	},
	lastModifiedBy: {
		part: CORE,
		ns: NS.cp,
		local: "lastModifiedBy",
		readerKey: "lastModifiedBy",
		isDate: false,
	},
	title: {
		part: CORE,
		ns: NS.dc,
		local: "title",
		readerKey: "title",
		isDate: false,
	},
	subject: {
		part: CORE,
		ns: NS.dc,
		local: "subject",
		readerKey: "subject",
		isDate: false,
	},
	keywords: {
		part: CORE,
		ns: NS.cp,
		local: "keywords",
		readerKey: "keywords",
		isDate: false,
	},
	description: {
		part: CORE,
		ns: NS.dc,
		local: "description",
		readerKey: "description",
		isDate: false,
	},
	revision: {
		part: CORE,
		ns: NS.cp,
		local: "revision",
		readerKey: "revision",
		isDate: false,
	},
	"timestamp.original": {
		part: CORE,
		ns: NS.dcterms,
		local: "created",
		readerKey: "created",
		isDate: true,
	},
	"timestamp.modified": {
		part: CORE,
		ns: NS.dcterms,
		local: "modified",
		readerKey: "modified",
		isDate: true,
	},
	lastPrinted: {
		part: CORE,
		ns: NS.cp,
		local: "lastPrinted",
		readerKey: "lastPrinted",
		isDate: true,
	},
	category: {
		part: CORE,
		ns: NS.cp,
		local: "category",
		readerKey: "category",
		isDate: false,
	},
	contentStatus: {
		part: CORE,
		ns: NS.cp,
		local: "contentStatus",
		readerKey: "contentStatus",
		isDate: false,
	},
	company: {
		part: APP,
		ns: NS.ext,
		local: "Company",
		readerKey: "company",
		isDate: false,
	},
	manager: {
		part: APP,
		ns: NS.ext,
		local: "Manager",
		readerKey: "manager",
		isDate: false,
	},
	application: {
		part: APP,
		ns: NS.ext,
		local: "Application",
		readerKey: "application",
		isDate: false,
	},
	appVersion: {
		part: APP,
		ns: NS.ext,
		local: "AppVersion",
		readerKey: "appVersion",
		isDate: false,
	},
	totalTime: {
		part: APP,
		ns: NS.ext,
		local: "TotalTime",
		readerKey: "totalTime",
		isDate: false,
	},
	template: {
		part: APP,
		ns: NS.ext,
		local: "Template",
		readerKey: "template",
		isDate: false,
	},
	hyperlinkBase: {
		part: APP,
		ns: NS.ext,
		local: "HyperlinkBase",
		readerKey: "hyperlinkBase",
		isDate: false,
	},
};

const CUSTOM_PREFIX = "custom.";
function isCustomKey(key: string): key is `custom.${string}` {
	return key.startsWith(CUSTOM_PREFIX) && key.length > CUSTOM_PREFIX.length;
}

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

/** Find the first `ns:local` element under a part root. */
function firstEl(
	doc: XmlDocument,
	ns: string,
	local: string,
): XmlElement | null {
	return byTagNS(doc, ns, local)[0] ?? null;
}

/**
 * Set (or create) a property element to `value`. dcterms/cp date elements
 * carry `xsi:type="dcterms:W3CDTF"`; core.xml already declares the cp/dc/
 * dcterms/xsi prefixes, and app.xml uses the default extended-properties
 * namespace, so created elements inherit their namespace correctly.
 */
function setEl(doc: XmlDocument, spec: DocxEditSpec, value: string): void {
	const prefix =
		spec.ns === NS.dc
			? "dc"
			: spec.ns === NS.cp
				? "cp"
				: spec.ns === NS.dcterms
					? "dcterms"
					: undefined;
	let el = firstEl(doc, spec.ns, spec.local);
	if (!el) {
		el = prefix
			? doc.createElementNS(spec.ns, `${prefix}:${spec.local}`)
			: doc.createElementNS(spec.ns, spec.local);
		doc.documentElement?.appendChild(el);
	}
	el.textContent = value;
	if (spec.isDate) {
		el.setAttributeNS(NS.xsi, "xsi:type", "dcterms:W3CDTF");
	}
}

function xmlEscape(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function ensureCustomPropertyPackage(
	files: Unzipped,
	properties: Map<string, string>,
): void {
	const xml =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
		`<Properties xmlns="${NS.custom}" xmlns:vt="${VT_NS}">` +
		Array.from(properties, ([name, value], index) => {
			const pid = index + 2;
			return `<property fmtid="${CUSTOM_FMTID}" pid="${pid}" name="${xmlEscape(name)}"><vt:lpwstr>${xmlEscape(value)}</vt:lpwstr></property>`;
		}).join("") +
		"</Properties>";
	files[PART.custom] = new TextEncoder().encode(xml);

	const contentTypes = files[PART.contentTypes];
	if (!contentTypes) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"DOCX has no [Content_Types].xml part.",
		);
	}
	const ctDoc = parseXml(contentTypes, PART.contentTypes);
	const ctRoot = ctDoc.documentElement;
	if (!ctRoot) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"DOCX [Content_Types].xml has no root element.",
		);
	}
	const hasOverride = byTagNS(ctDoc, NS.ct, "Override").some(
		(el) => el.getAttribute("PartName") === "/docProps/custom.xml",
	);
	if (!hasOverride) {
		const override = ctDoc.createElementNS(NS.ct, "Override");
		override.setAttribute("PartName", "/docProps/custom.xml");
		override.setAttribute("ContentType", CUSTOM_CONTENT_TYPE);
		ctRoot.appendChild(override);
		files[PART.contentTypes] = serializeXml(ctDoc);
	}

	const rels = files[PART.rootRels];
	if (!rels) {
		throw new CoreError("INVALID_STRUCTURE", "DOCX has no _rels/.rels part.");
	}
	const relsDoc = parseXml(rels, PART.rootRels);
	const relsRoot = relsDoc.documentElement;
	if (!relsRoot) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"DOCX _rels/.rels has no root element.",
		);
	}
	const existingRels = byTagNS(relsDoc, NS.rels, "Relationship");
	const hasRel = existingRels.some((el) => {
		const target = el.getAttribute("Target") ?? "";
		return (
			target === "docProps/custom.xml" ||
			target.endsWith("/docProps/custom.xml")
		);
	});
	if (!hasRel) {
		const ids = new Set(existingRels.map((el) => el.getAttribute("Id") ?? ""));
		let n = 1;
		while (ids.has(`rId${n}`)) n += 1;
		const relationship = relsDoc.createElementNS(NS.rels, "Relationship");
		relationship.setAttribute("Id", `rId${n}`);
		relationship.setAttribute("Type", CUSTOM_REL_TYPE);
		relationship.setAttribute("Target", "docProps/custom.xml");
		relsRoot.appendChild(relationship);
		files[PART.rootRels] = serializeXml(relsDoc);
	}
}

/**
 * Edit a DOCX: run the metadata strip, then write exactly the provided fields
 * into docProps/core.xml, docProps/app.xml, and/or a freshly built
 * docProps/custom.xml. stripDocx already blanked every original property, so
 * the output carries precisely the edit list.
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
	const customProps = new Map<string, string>();
	const writtenReaderKeys = new Set<string>();
	for (const f of fields) {
		if (isCustomKey(f.key)) {
			const name = f.key.slice(CUSTOM_PREFIX.length);
			customProps.set(name, f.value);
			writtenReaderKeys.add("custom");
			continue;
		}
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
	const partDocs = new Map<string, XmlDocument>();
	const getPartDoc = (part: string): XmlDocument => {
		const existing = partDocs.get(part);
		if (existing) return existing;
		const partBytes = files[part];
		if (!partBytes) {
			throw new CoreError(
				"INVALID_STRUCTURE",
				`DOCX has no ${part} part to write metadata into.`,
			);
		}
		const doc = parseXml(partBytes, part);
		partDocs.set(part, doc);
		return doc;
	};

	for (const { spec, value } of applies) {
		setEl(getPartDoc(spec.part), spec, value);
	}
	for (const [part, doc] of partDocs) {
		files[part] = serializeXml(doc);
	}
	if (customProps.size > 0) {
		ensureCustomPropertyPackage(files, customProps);
	}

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
	// reason. New values appear only as user-edit retained entries.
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
