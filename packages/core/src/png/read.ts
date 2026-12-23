import {
	DOMParser,
	type Document,
	type Element,
	type Node,
	onErrorStopParsing,
} from "@xmldom/xmldom";
import * as ExifReader from "exifreader";
import { unzlibSync } from "fflate";
import { CoreError } from "../errors";
import { buildAllTags } from "../exif-all-tags";
import type { Category, Entry, RawTag, Risk } from "../report";
import { type PngChunk, type PngStructure, parsePng } from "./chunks";

/**
 * Minimal shape of an ExifReader tag. The library's own types are a large
 * tagged union; we only ever need a display string, so we narrow to this and
 * read `description` (human-friendly) with `value` as fallback.
 */
interface TagLike {
	description?: string;
	value?: unknown;
}

function asRecord(obj: object | undefined): Record<string, TagLike> {
	return (obj ?? {}) as Record<string, TagLike>;
}

function tagText(tag: TagLike | TagLike[] | undefined): string | undefined {
	if (!tag) {
		return undefined;
	}
	if (Array.isArray(tag)) {
		const parts: string[] = [];
		for (const item of tag) {
			const text = tagText(item);
			if (text !== undefined) {
				parts.push(text);
			}
		}
		return parts.length > 0 ? parts.join(", ") : undefined;
	}
	if (typeof tag.description === "string" && tag.description.length > 0) {
		return tag.description;
	}
	const v = tag.value;
	if (typeof v === "string") {
		return v.length > 0 ? v : undefined;
	}
	if (typeof v === "number") {
		return String(v);
	}
	if (Array.isArray(v)) {
		const parts: string[] = [];
		for (const item of v) {
			if (typeof item === "string" && item.length > 0) {
				parts.push(item);
			} else if (typeof item === "number") {
				parts.push(String(item));
			} else if (typeof item === "object" && item !== null) {
				const text = tagText(item as TagLike);
				if (text !== undefined) {
					parts.push(text);
				}
			}
		}
		return parts.length > 0 ? parts.join(", ") : undefined;
	}
	return undefined;
}

/** One decoded PNG tEXt/zTXt/iTXt chunk. */
export interface PngTextRecord {
	type: "tEXt" | "zTXt" | "iTXt";
	keyword: string;
	value: string;
}

const XMP_TEXT_KEYWORD = "xml:com.adobe.xmp";
const latin1 = new TextDecoder("latin1");
const utf8 = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

function toPngCoreError(err: unknown, context: string): CoreError {
	if (err instanceof CoreError) {
		return err;
	}
	const detail = err instanceof Error ? err.message : String(err);
	return new CoreError("INVALID_STRUCTURE", `${context}: ${detail}`);
}

function inflateText(
	data: Uint8Array,
	type: string,
	keyword: string,
): Uint8Array {
	try {
		return unzlibSync(data);
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err);
		throw new CoreError(
			"INVALID_STRUCTURE",
			`Malformed compressed ${type} chunk "${keyword}": ${detail}`,
		);
	}
}

function decodeTextChunk(bytes: Uint8Array, chunk: PngChunk): PngTextRecord {
	const data = bytes.subarray(chunk.dataStart, chunk.dataEnd);
	const keywordEnd = data.indexOf(0);
	if (keywordEnd < 1) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			`PNG ${chunk.type} chunk at offset ${chunk.start} has no NUL-terminated keyword.`,
		);
	}
	const keyword = latin1.decode(data.subarray(0, keywordEnd));

	if (chunk.type === "tEXt") {
		return {
			type: "tEXt",
			keyword,
			value: latin1.decode(data.subarray(keywordEnd + 1)),
		};
	}

	if (chunk.type === "zTXt") {
		const method = data[keywordEnd + 1];
		if (method !== 0) {
			throw new CoreError(
				"INVALID_STRUCTURE",
				`PNG zTXt chunk "${keyword}" uses unsupported compression method ${method}.`,
			);
		}
		const inflated = inflateText(
			data.subarray(keywordEnd + 2),
			"zTXt",
			keyword,
		);
		return { type: "zTXt", keyword, value: latin1.decode(inflated) };
	}

	// iTXt: keyword NUL, compression flag, compression method, language tag NUL,
	// translated keyword NUL, then UTF-8 text (optionally zlib-compressed).
	const compressionFlag = data[keywordEnd + 1];
	const compressionMethod = data[keywordEnd + 2];
	if (compressionFlag !== 0 && compressionFlag !== 1) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			`PNG iTXt chunk "${keyword}" has invalid compression flag ${compressionFlag}.`,
		);
	}
	let p = keywordEnd + 3;
	const languageEnd = data.indexOf(0, p);
	if (languageEnd < 0) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			`PNG iTXt chunk "${keyword}" is missing its language-tag terminator.`,
		);
	}
	p = languageEnd + 1;
	const translatedEnd = data.indexOf(0, p);
	if (translatedEnd < 0) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			`PNG iTXt chunk "${keyword}" is missing its translated-keyword terminator.`,
		);
	}
	p = translatedEnd + 1;
	let textBytes = data.subarray(p);
	if (compressionFlag === 1) {
		if (compressionMethod !== 0) {
			throw new CoreError(
				"INVALID_STRUCTURE",
				`PNG iTXt chunk "${keyword}" uses unsupported compression method ${compressionMethod}.`,
			);
		}
		textBytes = inflateText(textBytes, "iTXt", keyword);
	}
	return { type: "iTXt", keyword, value: utf8.decode(textBytes) };
}

/**
 * Decode every tEXt/zTXt/iTXt chunk in document order. ExifReader's synchronous
 * PNG path skips zTXt (compression is async-only there), so we walk the chunks
 * ourselves to surface every text carrier and keep duplicate keywords distinct.
 */
export function readPngTextChunks(
	bytes: Uint8Array,
	structure: PngStructure,
): PngTextRecord[] {
	const records: PngTextRecord[] = [];
	for (const chunk of structure.chunks) {
		if (
			chunk.type === "tEXt" ||
			chunk.type === "zTXt" ||
			chunk.type === "iTXt"
		) {
			try {
				records.push(decodeTextChunk(bytes, chunk));
			} catch (err) {
				throw toPngCoreError(
					err,
					`Failed to decode PNG ${chunk.type} chunk at offset ${chunk.start}`,
				);
			}
		}
	}
	return records;
}

/**
 * Read all metadata ExifReader can see from the buffer, plus zTXt and other
 * text-chunk values ExifReader's sync path skips. This covers the eXIf chunk,
 * iTXt XMP, and the pngText group (tEXt/zTXt/iTXt keywords). XMP requires an
 * injected XML parser in Node/worker environments (no native DOMParser);
 * `@xmldom/xmldom` with `onErrorStopParsing` is the documented mechanism and
 * avoids an infinite loop on malformed XML.
 */
export function loadTags(
	bytes: Uint8Array,
	structure: PngStructure = parsePng(bytes),
): ExifReader.ExpandedTags {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let tags: ExifReader.ExpandedTags;
	try {
		tags = ExifReader.loadView(view, {
			expanded: true,
			includeUnknown: true,
			domParser: new DOMParser({ onError: onErrorStopParsing }),
		});
	} catch (err) {
		// A file with no metadata at all is not an error for our purposes: the
		// chunk walk still surfaces text/eXIf/tIME chunks directly.
		if (err instanceof ExifReader.errors.MetadataMissingError) {
			tags = {};
		} else {
			throw toPngCoreError(err, "Failed to parse PNG metadata");
		}
	}
	return mergeTextTags(tags, readPngTextChunks(bytes, structure));
}

function mergeTextTags(
	tags: ExifReader.ExpandedTags,
	textChunks: PngTextRecord[],
): ExifReader.ExpandedTags {
	// Copy through Object.fromEntries rather than assigning into a normal object:
	// keywords like "__proto__" must become own data properties, never prototype
	// mutations or inherited lookups.
	const entries: [string, { value: string; description: string }][] =
		Object.entries(tags.pngText ?? {});
	const seen = new Set(entries.map(([keyword]) => keyword));
	let changed = false;
	for (const record of textChunks) {
		if (record.keyword.toLowerCase() === XMP_TEXT_KEYWORD) {
			continue; // represented by per-chunk XMP entries in readEntries
		}
		if (seen.has(record.keyword)) {
			continue;
		}
		seen.add(record.keyword);
		entries.push([
			record.keyword,
			{ value: record.value, description: record.value },
		]);
		changed = true;
	}
	return changed ? { ...tags, pngText: Object.fromEntries(entries) } : tags;
}

/** Numeric EXIF orientation (1-8) from a PNG eXIf chunk, if present. */
export function getPngOrientation(
	tags: ExifReader.ExpandedTags,
): number | undefined {
	const value = asRecord(tags.exif).Orientation?.value;
	return typeof value === "number" ? value : undefined;
}

interface FieldMap {
	tag: string;
	id: string;
	key: string;
	label: string;
	category: Category;
	risk?: Risk;
}

const EXIF_FIELDS: FieldMap[] = [
	{
		tag: "Make",
		id: "device.make",
		key: "device.make",
		label: "Camera make",
		category: "privacy",
		risk: { severity: "low", code: "DEVICE_MODEL" },
	},
	{
		tag: "Model",
		id: "device.model",
		key: "device.model",
		label: "Camera model",
		category: "privacy",
		risk: { severity: "low", code: "DEVICE_MODEL" },
	},
	{
		tag: "LensModel",
		id: "device.lens",
		key: "device.lens",
		label: "Lens model",
		category: "privacy",
		risk: { severity: "low", code: "DEVICE_MODEL" },
	},
	{
		tag: "Software",
		id: "software.exif",
		key: "software",
		label: "Software",
		category: "privacy",
		risk: { severity: "low", code: "SOFTWARE" },
	},
	{
		tag: "Artist",
		id: "author.exif",
		key: "author.name",
		label: "Author",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "Copyright",
		id: "author.copyright",
		key: "author.copyright",
		label: "Copyright",
		category: "privacy",
		risk: { severity: "medium", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "ImageDescription",
		id: "description.exif",
		key: "description",
		label: "Image description",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
];

const EXIF_TIMESTAMPS: FieldMap[] = [
	{
		tag: "DateTimeOriginal",
		id: "timestamp.original",
		key: "timestamp.original",
		label: "Original date/time",
		category: "privacy",
		risk: { severity: "medium", code: "TIMESTAMP" },
	},
	{
		tag: "DateTimeDigitized",
		id: "timestamp.digitized",
		key: "timestamp.digitized",
		label: "Digitized date/time",
		category: "privacy",
		risk: { severity: "medium", code: "TIMESTAMP" },
	},
	{
		tag: "DateTime",
		id: "timestamp.modified",
		key: "timestamp.modified",
		label: "Modification date/time",
		category: "privacy",
		risk: { severity: "medium", code: "TIMESTAMP" },
	},
];

const XMP_FIELDS: FieldMap[] = [
	{
		tag: "CreatorTool",
		id: "software.xmp",
		key: "software",
		label: "Creator tool",
		category: "privacy",
		risk: { severity: "low", code: "SOFTWARE" },
	},
	{
		// ExifReader strips the namespace and keeps the XMP local name verbatim;
		// dc:creator / dc:rights are lowercase per the XMP standard (only
		// xmp:CreatorTool is capitalized). Matching "Creator"/"Rights" here would
		// never fire, silently missing XMP author identity.
		tag: "creator",
		id: "author.xmp",
		key: "author.name",
		label: "Author (XMP)",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "rights",
		id: "author.rights",
		key: "author.copyright",
		label: "Rights (XMP)",
		category: "privacy",
		risk: { severity: "medium", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "title",
		id: "title.xmp",
		key: "title",
		label: "Title (XMP)",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "description",
		id: "description.xmp",
		key: "description",
		label: "Description (XMP)",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "subject",
		id: "subject.xmp",
		key: "subject",
		label: "Subject (XMP)",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "City",
		id: "location.city.xmp",
		key: "location.city",
		label: "City (XMP)",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "CreateDate",
		id: "timestamp.xmp.created",
		key: "timestamp.created",
		label: "Creation date (XMP)",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	{
		tag: "ModifyDate",
		id: "timestamp.xmp.modified",
		key: "timestamp.modified",
		label: "Modification date (XMP)",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	{
		tag: "MetadataDate",
		id: "timestamp.xmp.metadata",
		key: "timestamp.modified",
		label: "Metadata date (XMP)",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	{
		tag: "Headline",
		id: "headline.xmp",
		key: "headline",
		label: "Headline (XMP)",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "AuthorsPosition",
		id: "author.title.xmp",
		key: "author.title",
		label: "By-line title (XMP)",
		category: "privacy",
		risk: { severity: "medium", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "Credit",
		id: "credit.xmp",
		key: "credit",
		label: "Credit (XMP)",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Source",
		id: "source.xmp",
		key: "source",
		label: "Source (XMP)",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "State",
		id: "location.state.xmp",
		key: "location.state",
		label: "Province/state (XMP)",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Country",
		id: "location.country.xmp",
		key: "location.country",
		label: "Country (XMP)",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Location",
		id: "location.sublocation.xmp",
		key: "location.sublocation",
		label: "Sub-location (XMP)",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "CountryCode",
		id: "location.countryCode.xmp",
		key: "location.countryCode",
		label: "Country code (XMP)",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "ContactInfo",
		id: "contact.xmp",
		key: "contact",
		label: "Contact (XMP)",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
	},
];

/**
 * PNG text-chunk keywords that carry identifying metadata, keyed lower-case
 * for case-insensitive matching. "Raw profile type exif" is ImageMagick's
 * classic EXIF-in-text hack and is surfaced as a privacy disclosure regardless
 * of its (hex) payload. Unrecognized keywords still get a generic entry so no
 * text carrier is silently dropped from the report or receipt.
 */
const PNG_TEXT_FIELD_DEFS: Record<string, FieldMap> = {
	author: {
		tag: "Author",
		id: "author.png",
		key: "author.name",
		label: "Author",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
	},
	artist: {
		tag: "Artist",
		id: "author.png.artist",
		key: "author.name",
		label: "Author",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
	},
	copyright: {
		tag: "Copyright",
		id: "author.png.copyright",
		key: "author.copyright",
		label: "Copyright",
		category: "privacy",
		risk: { severity: "medium", code: "AUTHOR_IDENTITY" },
	},
	software: {
		tag: "Software",
		id: "software.png",
		key: "software",
		label: "Software",
		category: "privacy",
		risk: { severity: "low", code: "SOFTWARE" },
	},
	comment: {
		tag: "Comment",
		id: "comment.png",
		key: "comment",
		label: "Comment",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	"creation time": {
		tag: "Creation Time",
		id: "timestamp.png",
		key: "timestamp.created",
		label: "Creation time",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	description: {
		tag: "Description",
		id: "description.png",
		key: "description",
		label: "Image description",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	title: {
		tag: "Title",
		id: "title.png",
		key: "title",
		label: "Title",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	disclaimer: {
		tag: "Disclaimer",
		id: "disclaimer.png",
		key: "disclaimer",
		label: "Disclaimer",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	"date:create": {
		tag: "date:create",
		id: "timestamp.png.datecreate",
		key: "timestamp.created",
		label: "Creation time (PNG text)",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	"date:modify": {
		tag: "date:modify",
		id: "timestamp.png.datemodify",
		key: "timestamp.modified",
		label: "Modification time (PNG text)",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	"date:timestamp": {
		tag: "date:timestamp",
		id: "timestamp.png.datetimestamp",
		key: "timestamp.png",
		label: "PNG timestamp",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	"raw profile type exif": {
		tag: "Raw profile type exif",
		id: "rawprofile.exif",
		key: "rawprofile.exif",
		label: "Embedded EXIF (raw profile)",
		category: "privacy",
		risk: { severity: "high", code: "RAW_PROFILE_EXIF" },
	},
	"raw profile type iptc": {
		tag: "Raw profile type iptc",
		id: "rawprofile.iptc",
		key: "rawprofile.iptc",
		label: "Embedded IPTC (raw profile)",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
};

// Lookup goes through a Map: arbitrary chunk keywords such as "constructor" or
// "__proto__" must never resolve inherited Object.prototype properties.
const PNG_TEXT_FIELDS = new Map<string, FieldMap>(
	Object.entries(PNG_TEXT_FIELD_DEFS),
);

const XMP_LOCAL_TAGS = new Map<string, string>(
	XMP_FIELDS.map((field) => [field.tag.toLowerCase(), field.tag]),
);

function xmlLocalName(qualifiedName: string): string {
	const colon = qualifiedName.indexOf(":");
	return colon === -1 ? qualifiedName : qualifiedName.slice(colon + 1);
}

/**
 * Map an XML element/attribute name to our canonical XMP field tag. Only
 * namespace-qualified non-RDF names qualify: rdf:Description is structural and
 * must never be mistaken for dc:description.
 */
function xmpTagForName(qualifiedName: string): string | undefined {
	const colon = qualifiedName.indexOf(":");
	if (colon < 1) {
		return undefined;
	}
	const prefix = qualifiedName.slice(0, colon).toLowerCase();
	if (prefix === "xmlns" || prefix === "rdf") {
		return undefined;
	}
	return XMP_LOCAL_TAGS.get(qualifiedName.slice(colon + 1).toLowerCase());
}

function isXmlElement(node: Node): node is Element {
	return node.nodeType === 1;
}

function visitXmlElements(root: Node, visit: (element: Element) => void): void {
	for (let i = 0; i < root.childNodes.length; i += 1) {
		const child = root.childNodes.item(i);
		if (!child || !isXmlElement(child)) {
			continue;
		}
		visit(child);
		visitXmlElements(child, visit);
	}
}

function xmpElementValue(element: Element): string | undefined {
	const items: string[] = [];
	visitXmlElements(element, (descendant) => {
		if (xmlLocalName(descendant.nodeName).toLowerCase() === "li") {
			const text = (descendant.textContent ?? "").trim();
			if (text.length > 0) {
				items.push(text);
			}
		}
	});
	if (items.length > 0) {
		return items.join(", ");
	}
	const text = (element.textContent ?? "").trim();
	return text.length > 0 ? text : undefined;
}

/**
 * Parse the XMP fields this report maps out of a single iTXt XMP packet. Each
 * PNG XMP carrier is parsed on its own so multiple packets do not overwrite
 * each other. Malformed or field-less packets return undefined and the caller
 * records a generic privacy entry for that carrier.
 */
function parseXmpChunkFields(xml: string): Record<string, TagLike> | undefined {
	if (xml.trim().length === 0) {
		return undefined;
	}
	let doc: Document;
	try {
		doc = new DOMParser({ onError: onErrorStopParsing }).parseFromString(
			xml,
			"application/xml",
		);
	} catch {
		// Malformed XMP: the caller surfaces a generic presence entry instead.
		return undefined;
	}
	const values = new Map<string, string[]>();
	const collect = (tag: string, value: string): void => {
		const text = value.trim();
		if (text.length === 0) {
			return;
		}
		const existing = values.get(tag);
		if (existing) {
			existing.push(text);
		} else {
			values.set(tag, [text]);
		}
	};

	visitXmlElements(doc, (element) => {
		try {
			for (let i = 0; i < element.attributes.length; i += 1) {
				const attr = element.attributes.item(i);
				if (!attr) {
					continue;
				}
				const attrTag = xmpTagForName(attr.name);
				if (attrTag) {
					collect(attrTag, attr.value);
				}
			}
			const elementTag = xmpTagForName(element.nodeName);
			if (elementTag) {
				const value = xmpElementValue(element);
				if (value !== undefined) {
					collect(elementTag, value);
				}
			}
		} catch (err) {
			throw toPngCoreError(err, "Failed to parse PNG XMP packet");
		}
	});

	if (values.size === 0) {
		return undefined;
	}
	const fields: [string, TagLike][] = [];
	for (const [tag, found] of values) {
		fields.push([tag, { description: found.join(", ") }]);
	}
	return Object.fromEntries(fields);
}

const SERIAL_PATTERN = /serialnumber/i;

function uniqueId(base: string, used: Set<string>): string {
	let id = base;
	let n = 2;
	while (used.has(id)) {
		id = `${base}.${n}`;
		n += 1;
	}
	used.add(id);
	return id;
}

function slugKeyword(keyword: string): string {
	const slug = keyword
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug.length > 0 ? slug : "text";
}

function pushFields(
	entries: Entry[],
	group: Record<string, TagLike>,
	fields: FieldMap[],
	usedIds: Set<string>,
): void {
	for (const f of fields) {
		const value = tagText(group[f.tag]);
		if (value !== undefined) {
			entries.push({
				id: uniqueId(f.id, usedIds),
				category: f.category,
				key: f.key,
				label: f.label,
				value,
				...(f.risk ? { risk: f.risk } : {}),
			});
		}
	}
}

function pushSerialEntries(
	entries: Entry[],
	exif: Record<string, TagLike>,
	usedIds: Set<string>,
): void {
	for (const [name, tag] of Object.entries(exif)) {
		if (!SERIAL_PATTERN.test(name)) {
			continue;
		}
		const value = tagText(tag);
		if (value === undefined) {
			continue;
		}
		const lens = /^lensserial/i.test(name);
		entries.push({
			id: uniqueId(`device.serial.${name}`, usedIds),
			category: "privacy",
			key: lens ? "device.lensSerial" : "device.serial",
			label: lens ? "Lens serial number" : "Device serial number",
			value,
			risk: { severity: "high", code: "DEVICE_SERIAL" },
		});
	}
}

function pushXmpPresenceEntry(
	entries: Entry[],
	chunk: PngTextRecord,
	usedIds: Set<string>,
): void {
	entries.push({
		id: uniqueId("xmp.png", usedIds),
		category: "privacy",
		key: "xmp",
		label: "XMP metadata (PNG iTXt)",
		value: `present (${utf8Encoder.encode(chunk.value).byteLength} bytes)`,
		risk: { severity: "low", code: "XMP_METADATA" },
	});
}

/**
 * Account for every XMP iTXt carrier individually: each parseable packet emits
 * its mapped fields with unique ids, and a malformed or field-less packet emits
 * a generic presence entry so clean() never removes a carrier the report omitted.
 */
function pushXmpEntries(
	entries: Entry[],
	textChunks: PngTextRecord[],
	tags: ExifReader.ExpandedTags,
	usedIds: Set<string>,
): void {
	const xmpChunks = textChunks.filter(
		(chunk) => chunk.keyword.toLowerCase() === XMP_TEXT_KEYWORD,
	);
	if (xmpChunks.length === 0) {
		// Fallback for XMP ExifReader found without a matching iTXt chunk.
		pushFields(entries, asRecord(tags.xmp), XMP_FIELDS, usedIds);
		return;
	}
	for (const chunk of xmpChunks) {
		const fields = parseXmpChunkFields(chunk.value);
		if (fields) {
			pushFields(entries, fields, XMP_FIELDS, usedIds);
		} else {
			pushXmpPresenceEntry(entries, chunk, usedIds);
		}
	}
}

function pushTextEntries(
	entries: Entry[],
	textChunks: PngTextRecord[],
	usedIds: Set<string>,
): void {
	for (const chunk of textChunks) {
		const lower = chunk.keyword.toLowerCase();
		if (lower === XMP_TEXT_KEYWORD || chunk.value.length === 0) {
			continue;
		}
		const field = PNG_TEXT_FIELDS.get(lower);
		if (field) {
			entries.push({
				id: uniqueId(field.id, usedIds),
				category: field.category,
				key: field.key,
				label: field.label,
				value: chunk.value,
				...(field.risk ? { risk: field.risk } : {}),
			});
			continue;
		}
		const slug = slugKeyword(chunk.keyword);
		entries.push({
			id: uniqueId(`png.text.${slug}`, usedIds),
			category: "privacy",
			key: `png.text.${slug}`,
			label: `PNG text: ${chunk.keyword}`,
			value: chunk.value,
			risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
		});
	}
}

/**
 * Produce all report entries for a PNG: metadata values via ExifReader (GPS,
 * EXIF, XMP) plus every text chunk (tEXt/zTXt/iTXt) and chunk-level disclosures
 * (tIME, iCCP) from the walker. Each carrier keeps its own entry: EXIF, XMP and
 * text chunks may each carry an author, and none of those values is hidden
 * behind another. The structure is passed in so callers that already walked the
 * file (strip, verify) do not parse twice.
 */
export function readEntries(
	bytes: Uint8Array,
	structure: PngStructure,
	tags = loadTags(bytes, structure),
): Entry[] {
	const entries: Entry[] = [];
	const usedIds = new Set<string>();

	// GPS position (ExifReader pre-computes signed decimals with expanded:true).
	const lat = tags.gps?.Latitude;
	const lon = tags.gps?.Longitude;
	if (typeof lat === "number" && typeof lon === "number") {
		const latStr = lat.toFixed(6);
		const lonStr = lon.toFixed(6);
		const id = uniqueId("gps.position", usedIds);
		entries.push({
			id,
			category: "privacy",
			key: "gps.position",
			label: "GPS position",
			value: `${latStr}, ${lonStr}`,
			risk: {
				severity: "high",
				code: "GPS_EXACT_LOCATION",
				params: { latitude: latStr, longitude: lonStr },
			},
		});
	}

	const textChunks = readPngTextChunks(bytes, structure);
	const exif = asRecord(tags.exif);
	pushFields(entries, exif, EXIF_FIELDS, usedIds);
	pushFields(entries, exif, EXIF_TIMESTAMPS, usedIds);
	pushSerialEntries(entries, exif, usedIds);
	pushXmpEntries(entries, textChunks, tags, usedIds);

	// Orientation (rendering): reported whenever present.
	const orientation = exif.Orientation;
	if (orientation && typeof orientation.value === "number") {
		entries.push({
			id: uniqueId("orientation", usedIds),
			category: "rendering",
			key: "orientation",
			label: "Orientation",
			value: tagText(orientation) ?? String(orientation.value),
		});
	}

	pushTextEntries(entries, textChunks, usedIds);

	// tIME chunk: last-modification timestamp. Surfaced from the walker so it is
	// caught even when no text/EXIF metadata is present.
	if (structure.chunks.some((c) => c.type === "tIME")) {
		entries.push({
			id: uniqueId("timestamp.chunk", usedIds),
			category: "privacy",
			key: "timestamp.modified",
			label: "Modification time (tIME)",
			value: "present",
			risk: { severity: "low", code: "TIMESTAMP" },
		});
	}

	// iCCP ICC color profile (rendering): preserved on strip.
	if (structure.chunks.some((c) => c.type === "iCCP")) {
		entries.push({
			id: uniqueId("icc", usedIds),
			category: "rendering",
			key: "icc",
			label: "ICC color profile",
			value: "present",
		});
	}

	return entries;
}

/** Parse the buffer and read entries in one step. */
export function inspectPng(bytes: Uint8Array): {
	entries: Entry[];
	allTags: RawTag[];
	structure: PngStructure;
} {
	const structure = parsePng(bytes);
	const tags = loadTags(bytes, structure);
	const entries = readEntries(bytes, structure, tags);
	return { entries, allTags: buildAllTags(tags), structure };
}
