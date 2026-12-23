import { DOMParser, onErrorStopParsing } from "@xmldom/xmldom";
import * as ExifReader from "exifreader";
import type { Unzipped } from "fflate";
import type { Category, Entry, RawTag, Risk } from "../report";
import {
	allElements,
	byTagNS,
	isHeaderFooterPart,
	isWordprocessingPart,
	NS,
	PART,
	parseXml,
	readPackage,
	textOf,
} from "./ooxml";

/**
 * Read all metadata entries from an OOXML package. Every part is parsed through
 * the DOM; nothing is scraped by regex. The same entry inventory is reused by
 * `strip` to build its `removed` receipt, so the two never disagree about what
 * was present.
 */

/** True for a `word/media/*` part. */
function isMediaPart(name: string): boolean {
	return name.startsWith("word/media/");
}

interface CoreField {
	ns: string;
	local: string;
	key: string;
	label: string;
	category: Category;
	risk?: Risk;
}

/** Simple single-valued fields in docProps/core.xml. */
const CORE_FIELDS: CoreField[] = [
	{
		ns: NS.dc,
		local: "creator",
		key: "creator",
		label: "Author (creator)",
		category: "privacy",
		risk: { severity: "high", code: "ACCOUNT_NAME" },
	},
	{
		ns: NS.cp,
		local: "lastModifiedBy",
		key: "lastModifiedBy",
		label: "Last modified by",
		category: "privacy",
		risk: { severity: "high", code: "ACCOUNT_NAME" },
	},
	{
		ns: NS.dc,
		local: "title",
		key: "title",
		label: "Title",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		ns: NS.dc,
		local: "subject",
		key: "subject",
		label: "Subject",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		ns: NS.cp,
		local: "keywords",
		key: "keywords",
		label: "Keywords",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		ns: NS.dc,
		local: "description",
		key: "description",
		label: "Description",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		ns: NS.cp,
		local: "revision",
		key: "revision",
		label: "Revision number",
		category: "privacy",
		risk: { severity: "low", code: "REVISION" },
	},
	{
		ns: NS.dcterms,
		local: "created",
		key: "created",
		label: "Created date",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	{
		ns: NS.dcterms,
		local: "modified",
		key: "modified",
		label: "Modified date",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	{
		ns: NS.cp,
		local: "lastPrinted",
		key: "lastPrinted",
		label: "Last printed date",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	{
		ns: NS.cp,
		local: "category",
		key: "category",
		label: "Category",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		ns: NS.cp,
		local: "contentStatus",
		key: "contentStatus",
		label: "Content status",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
];

/** Fields in docProps/app.xml (non-namespaced extended-properties elements). */
const APP_FIELDS: CoreField[] = [
	{
		ns: NS.ext,
		local: "Company",
		key: "company",
		label: "Company",
		category: "privacy",
		risk: { severity: "medium", code: "ORG_IDENTITY" },
	},
	{
		ns: NS.ext,
		local: "Manager",
		key: "manager",
		label: "Manager",
		category: "privacy",
		risk: { severity: "medium", code: "ORG_IDENTITY" },
	},
	{
		ns: NS.ext,
		local: "Application",
		key: "application",
		label: "Application",
		category: "privacy",
		risk: { severity: "low", code: "SOFTWARE" },
	},
	{
		ns: NS.ext,
		local: "AppVersion",
		key: "appVersion",
		label: "Application version",
		category: "privacy",
		risk: { severity: "low", code: "SOFTWARE" },
	},
	{
		ns: NS.ext,
		local: "TotalTime",
		key: "totalTime",
		label: "Total editing time",
		category: "privacy",
		risk: { severity: "low", code: "EDITING_TIME" },
	},
	{
		ns: NS.ext,
		local: "Template",
		key: "template",
		label: "Template",
		category: "privacy",
		risk: { severity: "low", code: "TEMPLATE" },
	},
	{
		ns: NS.ext,
		local: "HyperlinkBase",
		key: "hyperlinkBase",
		label: "Hyperlink base",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
];

function pushSimpleFields(
	entries: Entry[],
	part: Uint8Array | undefined,
	partName: string,
	fields: CoreField[],
): void {
	if (!part) {
		return;
	}
	const doc = parseXml(part, partName);
	for (const f of fields) {
		for (const el of byTagNS(doc, f.ns, f.local)) {
			const value = textOf(el);
			if (value.length === 0) {
				continue;
			}
			entries.push({
				id: f.key,
				category: f.category,
				key: f.key,
				label: f.label,
				value,
				...(f.risk ? { risk: f.risk } : {}),
			});
		}
	}
}

function readCustomProps(entries: Entry[], part: Uint8Array | undefined): void {
	if (!part) {
		return;
	}
	const doc = parseXml(part, PART.custom);
	for (const prop of byTagNS(doc, NS.custom, "property")) {
		const name = prop.getAttribute("name") ?? "";
		const value = textOf(prop);
		entries.push({
			id: `custom.${name || entries.length}`,
			category: "privacy",
			key: "custom",
			label: `Custom property${name ? ` (${name})` : ""}`,
			value: value.length > 0 ? value : "(empty)",
			risk: { severity: "medium", code: "CUSTOM_PROPERTY" },
		});
	}
}

function readComments(entries: Entry[], part: Uint8Array | undefined): void {
	if (!part) {
		return;
	}
	const doc = parseXml(part, PART.comments);
	for (const c of byTagNS(doc, NS.w, "comment")) {
		const author = c.getAttributeNS(NS.w, "author") ?? "";
		const id = c.getAttributeNS(NS.w, "id") ?? String(entries.length);
		if (author.length > 0) {
			entries.push({
				id: `comment.author.${id}`,
				category: "privacy",
				key: "comment.author",
				label: "Comment author",
				value: author,
				risk: { severity: "medium", code: "COMMENT_AUTHOR" },
			});
		}
		const text = textOf(c);
		if (text.length > 0) {
			entries.push({
				id: `comment.text.${id}`,
				category: "privacy",
				key: "comment.text",
				label: "Comment text",
				value: text,
				risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
			});
		}
	}
}

function readPeople(entries: Entry[], part: Uint8Array | undefined): void {
	if (!part) {
		return;
	}
	const doc = parseXml(part, PART.people);
	for (const person of byTagNS(doc, NS.w15, "person")) {
		const author = person.getAttributeNS(NS.w15, "author") ?? "";
		if (author.length > 0) {
			entries.push({
				id: `person.${author}`,
				category: "privacy",
				key: "person",
				label: "Document editor (people.xml)",
				value: author,
				risk: { severity: "high", code: "EDITOR_IDENTITY" },
			});
		}
	}
}

function readRsids(entries: Entry[], part: Uint8Array | undefined): void {
	if (!part) {
		return;
	}
	const doc = parseXml(part, PART.settings);
	const seen = new Map<string, number>();
	// The <w:rsids> block holds <w:rsid>/<w:rsidRoot> children, each a w:val.
	for (const el of allElements(doc)) {
		if (el.localName !== "rsid" && el.localName !== "rsidRoot") {
			continue;
		}
		if (el.namespaceURI !== NS.w) {
			continue;
		}
		const val = el.getAttributeNS(NS.w, "val") ?? "";
		if (val.length > 0) {
			const count = (seen.get(val) ?? 0) + 1;
			seen.set(val, count);
			entries.push({
				id: count === 1 ? `rsid.${val}` : `rsid.${val}.${count}`,
				category: "privacy",
				key: "rsid",
				label: "Editing-session fingerprint (rsid)",
				value: val,
				risk: { severity: "low", code: "SESSION_FINGERPRINT" },
			});
		}
	}
}

/**
 * Report `w:rsid*` attributes (w:rsidR, w:rsidRPr, w:rsidP, w:rsidDel,
 * w:rsidTr, ...) anywhere in a WordprocessingML part. Word stamps these on
 * paragraphs, runs, table cells and rows, so they are aggregated per part to
 * keep the report readable while retaining every distinct value.
 */
function readRsidAttributes(
	entries: Entry[],
	partName: string,
	part: Uint8Array,
): void {
	const doc = parseXml(part, partName);
	const values: string[] = [];
	const seen = new Set<string>();
	for (const el of allElements(doc)) {
		const attrs = el.attributes;
		for (let i = 0; i < attrs.length; i += 1) {
			const attr = attrs.item(i);
			const local = attr?.localName;
			const value = attr?.value ?? "";
			if (
				!local?.startsWith("rsid") ||
				attr?.namespaceURI !== NS.w ||
				value.length === 0
			) {
				continue;
			}
			const item = `${local}=${value}`;
			if (!seen.has(item)) {
				seen.add(item);
				values.push(item);
			}
		}
	}
	if (values.length > 0) {
		entries.push({
			id: `rsid.attr.${partName}`,
			category: "privacy",
			key: "rsid",
			label: `Editing-session fingerprint (w:rsid attributes in ${partName.replace("word/", "")})`,
			value: values.join(", "),
			risk: { severity: "low", code: "SESSION_FINGERPRINT" },
		});
	}
}

/**
 * Collect `w:author` attributes from a WordprocessingML part (document,
 * headers/footers, footnotes, endnotes, comments, glossary, ...). Covers w:ins,
 * w:del, moves, and pPrChange/rPrChange - any revision element carries its
 * editor's name in w:author. Comment authors in comments.xml are reported by
 * readComments under their own key, so the w:comment element is skipped here.
 */
function readTrackedChangeAuthors(
	entries: Entry[],
	partName: string,
	part: Uint8Array,
): void {
	const doc = parseXml(part, partName);
	for (const el of allElements(doc)) {
		if (partName === PART.comments && el.localName === "comment") {
			continue;
		}
		const author = el.getAttributeNS(NS.w, "author");
		if (author && author.length > 0) {
			entries.push({
				id: `trackedChange.author.${partName}.${entries.length}`,
				category: "privacy",
				key: "trackedChange.author",
				label: `Tracked-change author (${partName.replace("word/", "")})`,
				value: author,
				risk: { severity: "medium", code: "TRACKED_CHANGE_AUTHOR" },
			});
		}
	}
}

/**
 * Report embedded-image metadata. ExifReader is read-only here; v1 does not
 * clean media, so this only surfaces what a downstream tool would leak.
 */
function readMediaExif(entries: Entry[], name: string, part: Uint8Array): void {
	let tags: ExifReader.ExpandedTags;
	try {
		const view = new DataView(part.buffer, part.byteOffset, part.byteLength);
		tags = ExifReader.loadView(view, {
			expanded: true,
			domParser: new DOMParser({ onError: onErrorStopParsing }),
		});
	} catch (err) {
		if (err instanceof ExifReader.errors.MetadataMissingError) {
			return;
		}
		// An unreadable embedded image is not fatal to the document scan.
		return;
	}

	const present: string[] = [];
	const exif = (tags.exif ?? {}) as Record<string, { description?: string }>;
	for (const field of ["Make", "Model", "Artist", "Software"]) {
		const desc = exif[field]?.description;
		if (typeof desc === "string" && desc.length > 0) {
			present.push(`${field}=${desc}`);
		}
	}
	const lat = tags.gps?.Latitude;
	const lon = tags.gps?.Longitude;
	if (typeof lat === "number" && typeof lon === "number") {
		present.push(`GPS=${lat.toFixed(6)},${lon.toFixed(6)}`);
	}
	if (present.length === 0) {
		return;
	}
	entries.push({
		id: `media.exif.${name}`,
		category: "privacy",
		key: "media.exif",
		label: `Embedded image metadata (${name.replace("word/media/", "")})`,
		value: present.join("; "),
		risk: { severity: "medium", code: "EMBEDDED_IMAGE_METADATA" },
	});
}

/** Build the full entry inventory from an already-unzipped package. */
export function readEntries(files: Unzipped): Entry[] {
	const entries: Entry[] = [];

	pushSimpleFields(entries, files[PART.core], PART.core, CORE_FIELDS);
	pushSimpleFields(entries, files[PART.app], PART.app, APP_FIELDS);
	readCustomProps(entries, files[PART.custom]);
	readComments(entries, files[PART.comments]);
	readPeople(entries, files[PART.people]);
	readRsids(entries, files[PART.settings]);

	// Tracked-change authors: main document, headers/footers, then every other
	// WordprocessingML part (footnotes, endnotes, comments revisions, glossary).
	const documentPart = files[PART.document];
	const scannedAuthors = new Set<string>();
	if (documentPart) {
		readTrackedChangeAuthors(entries, PART.document, documentPart);
		scannedAuthors.add(PART.document);
	}
	for (const [name, part] of Object.entries(files)) {
		if (isHeaderFooterPart(name)) {
			readTrackedChangeAuthors(entries, name, part);
			scannedAuthors.add(name);
		}
	}
	for (const [name, part] of Object.entries(files)) {
		if (!isWordprocessingPart(name) || scannedAuthors.has(name)) {
			continue;
		}
		readTrackedChangeAuthors(entries, name, part);
	}

	// w:rsid* attributes can sit on elements in any WordprocessingML part.
	for (const [name, part] of Object.entries(files)) {
		if (isWordprocessingPart(name)) {
			readRsidAttributes(entries, name, part);
		}
	}

	// Embedded images (reported, not cleaned in v1).
	for (const [name, part] of Object.entries(files)) {
		if (isMediaPart(name)) {
			readMediaExif(entries, name, part);
		}
	}

	return entries;
}

function addPropertyTags(
	allTags: RawTag[],
	part: Uint8Array | undefined,
	partName: string,
	group: "CoreProperties" | "AppProperties",
	allowedNamespaces: ReadonlySet<string>,
): void {
	if (!part) {
		return;
	}
	const doc = parseXml(part, partName);
	for (const element of allElements(doc)) {
		if (!element.namespaceURI || !allowedNamespaces.has(element.namespaceURI)) {
			continue;
		}
		const value = textOf(element);
		if (value.length === 0) {
			continue;
		}
		const key = element.tagName;
		allTags.push({ group, key, label: key, value });
	}
}

function buildAllTags(files: Unzipped): RawTag[] {
	const allTags: RawTag[] = [];
	addPropertyTags(
		allTags,
		files[PART.core],
		PART.core,
		"CoreProperties",
		new Set([NS.dc, NS.cp]),
	);
	addPropertyTags(
		allTags,
		files[PART.app],
		PART.app,
		"AppProperties",
		new Set([NS.ext]),
	);
	const partNames = Object.keys(files).sort();
	allTags.push({
		group: "Structure",
		key: "Parts",
		label: "Part list",
		value: partNames.join(", "),
	});
	return allTags;
}

/** Unzip and inspect in one step (the FormatModule entry point). */
export function inspectDocx(bytes: Uint8Array): {
	entries: Entry[];
	allTags: RawTag[];
} {
	const files = readPackage(bytes);
	return { entries: readEntries(files), allTags: buildAllTags(files) };
}
