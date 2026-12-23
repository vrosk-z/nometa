import {
	DOMParser,
	type Document,
	type Element,
	type Node,
	onErrorStopParsing,
} from "@xmldom/xmldom";
import * as ExifReader from "exifreader";
import { CoreError } from "../errors";
import { buildAllTags } from "../exif-all-tags";
import type { Category, Entry, RawTag, Risk } from "../report";
import {
	isPlainJfifApp0,
	type JpegStructure,
	parseJpeg,
	payloadStartsWith,
	type Segment,
} from "./segments";

/**
 * Minimal shape of an ExifReader tag we read from. The library's own types are
 * a large tagged union; we only ever need a display string, so we narrow to
 * this and read `description` (human-friendly) with `value` as fallback.
 */
interface TagLike {
	description?: string;
	value?: unknown;
	id?: number;
}

/**
 * Coerce an ExifReader group object into a name->tag record. ExifReader's group
 * interfaces are closed (no index signature), but at runtime they are plain
 * objects keyed by tag name; this single narrowing keeps the rest type-safe.
 */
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

/**
 * Read all metadata ExifReader can see from the buffer. XMP requires an
 * injected XML parser in Node/worker environments (no native DOMParser);
 * `@xmldom/xmldom` with `onErrorStopParsing` is the documented mechanism and
 * avoids an infinite loop on malformed XML.
 */
export function loadTags(bytes: Uint8Array): ExifReader.ExpandedTags {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	try {
		return ExifReader.loadView(view, {
			expanded: true,
			includeUnknown: true,
			domParser: new DOMParser({ onError: onErrorStopParsing }),
		});
	} catch (err) {
		// A file with no metadata at all is not an error for our purposes: the
		// segment walk still reports unknown/COM/C2PA segments.
		if (err instanceof ExifReader.errors.MetadataMissingError) {
			return {};
		}
		if (err instanceof CoreError) {
			throw err;
		}
		const detail = err instanceof Error ? err.message : String(err);
		throw new CoreError(
			"MALFORMED_INPUT",
			`Failed to decode JPEG metadata: ${detail}`,
		);
	}
}

/** Numeric EXIF orientation (1-8) if present, else undefined. */
export function getOrientation(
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
		id: "author.name",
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

const IPTC_FIELDS: FieldMap[] = [
	{
		tag: "By-line",
		id: "author.iptc",
		key: "author.name",
		label: "By-line",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "By-line Title",
		id: "author.iptc.title",
		key: "author.title",
		label: "By-line title",
		category: "privacy",
		risk: { severity: "medium", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "Writer/Editor",
		id: "author.iptc.editor",
		key: "author.name",
		label: "Writer/editor",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "Copyright Notice",
		id: "author.iptc.copyright",
		key: "author.copyright",
		label: "Copyright notice",
		category: "privacy",
		risk: { severity: "medium", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "Caption/Abstract",
		id: "description.iptc",
		key: "description",
		label: "Caption",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Headline",
		id: "headline.iptc",
		key: "headline",
		label: "Headline",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Object Name",
		id: "title.iptc",
		key: "title",
		label: "Object name",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Keywords",
		id: "keywords.iptc",
		key: "keywords",
		label: "Keywords",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "City",
		id: "location.city",
		key: "location.city",
		label: "City",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Sub-location",
		id: "location.sublocation",
		key: "location.sublocation",
		label: "Sub-location",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Province/State",
		id: "location.state",
		key: "location.state",
		label: "Province/state",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Country/Primary Location Name",
		id: "location.country",
		key: "location.country",
		label: "Country",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Country/Primary Location Code",
		id: "location.countryCode",
		key: "location.countryCode",
		label: "Country code",
		category: "privacy",
		risk: { severity: "medium", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Credit",
		id: "credit.iptc",
		key: "credit",
		label: "Credit",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Source",
		id: "source.iptc",
		key: "source",
		label: "Source",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Contact",
		id: "contact.iptc",
		key: "contact",
		label: "Contact",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "Originating Program",
		id: "software.iptc",
		key: "software",
		label: "Originating program",
		category: "privacy",
		risk: { severity: "low", code: "SOFTWARE" },
	},
	{
		tag: "Date Created",
		id: "timestamp.iptc.created",
		key: "timestamp.created",
		label: "Date created (IPTC)",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	{
		tag: "Digital Creation Date",
		id: "timestamp.iptc.digital",
		key: "timestamp.created",
		label: "Digital creation date (IPTC)",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
];

const SERIAL_PATTERN = /serialnumber/i;

function uniqueId(base: string, used: Set<string>): string {
	let id = base;
	let suffix = 2;
	while (used.has(id)) {
		id = `${base}.${suffix}`;
		suffix += 1;
	}
	used.add(id);
	return id;
}

function pushFields(
	entries: Entry[],
	group: Record<string, TagLike>,
	fields: FieldMap[],
	usedIds: Set<string>,
	prefix = "",
): void {
	for (const f of fields) {
		const value = tagText(group[f.tag]);
		if (value !== undefined) {
			entries.push({
				id: uniqueId(`${prefix}${f.id}`, usedIds),
				category: f.category,
				key: f.key,
				label: f.label,
				value,
				...(f.risk ? { risk: f.risk } : {}),
			});
		}
	}
}

// --- XMP packet enumeration --------------------------------------------------

const XMP_STANDARD_SIGNATURE = "http://ns.adobe.com/xap/1.0/\0";
const XMP_EXTENSION_SIGNATURE = "http://ns.adobe.com/xmp/extension/\0";
/** Extended XMP header after the signature: GUID(32) + length(4) + offset(4). */
const XMP_EXTENSION_HEADER_BYTES = 40;

const XMP_LOCAL_TAGS = new Map<string, string>(
	XMP_FIELDS.map((field) => [field.tag.toLowerCase(), field.tag]),
);

function xmlLocalName(qualifiedName: string): string {
	const colon = qualifiedName.indexOf(":");
	return colon === -1 ? qualifiedName : qualifiedName.slice(colon + 1);
}

/** Map a namespace-qualified XML name to a canonical XMP field tag. */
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

/** Parse mapped XMP fields from one packet; undefined when unusable/empty. */
function parseXmpPacketFields(
	xml: string,
): Record<string, TagLike> | undefined {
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

function decodePayload(bytes: Uint8Array, start: number, end: number): string {
	return new TextDecoder("utf-8", { fatal: false })
		.decode(bytes.subarray(start, end))
		.replace(/\0+$/g, "");
}

function pushXmpPresenceEntry(
	entries: Entry[],
	label: string,
	idBase: string,
	byteLength: number,
	usedIds: Set<string>,
	prefix = "",
): void {
	entries.push({
		id: uniqueId(`${prefix}${idBase}`, usedIds),
		category: "privacy",
		key: "xmp",
		label,
		value: `present (${byteLength} bytes)`,
		risk: { severity: "low", code: "XMP_METADATA" },
	});
}

/**
 * Report one XMP APP1 carrier. Standard packets are parsed into mapped fields;
 * extended packets skip their GUID/length/offset header and are parsed when
 * they contain a complete XML packet, otherwise disclosed generically.
 */
function pushXmpSegmentEntries(
	entries: Entry[],
	bytes: Uint8Array,
	seg: Segment,
	usedIds: Set<string>,
	prefix = "",
): boolean {
	const isStandard = payloadStartsWith(bytes, seg, XMP_STANDARD_SIGNATURE);
	const isExtension = payloadStartsWith(bytes, seg, XMP_EXTENSION_SIGNATURE);
	if (!isStandard && !isExtension) {
		return false;
	}
	const signature = isStandard
		? XMP_STANDARD_SIGNATURE
		: XMP_EXTENSION_SIGNATURE;
	let payloadStart = seg.dataStart + signature.length;
	if (isExtension) {
		payloadStart += XMP_EXTENSION_HEADER_BYTES;
	}
	let fields: Record<string, TagLike> | undefined;
	if (payloadStart < seg.dataEnd) {
		fields = parseXmpPacketFields(
			decodePayload(bytes, payloadStart, seg.dataEnd),
		);
	}
	if (fields) {
		pushFields(entries, fields, XMP_FIELDS, usedIds, prefix);
	} else {
		pushXmpPresenceEntry(
			entries,
			isExtension ? "XMP extension metadata (APP1)" : "XMP metadata (APP1)",
			isExtension ? "xmp.extension" : "xmp",
			seg.dataEnd - seg.dataStart,
			usedIds,
			prefix,
		);
	}
	return true;
}

// --- EXIF / metadata field extraction ---------------------------------------

function pushExifMetadata(
	entries: Entry[],
	tags: ExifReader.ExpandedTags,
	usedIds: Set<string>,
	prefix = "",
): void {
	// GPS position (ExifReader pre-computes signed decimals with expanded:true).
	const lat = tags.gps?.Latitude;
	const lon = tags.gps?.Longitude;
	if (typeof lat === "number" && typeof lon === "number") {
		const latStr = lat.toFixed(6);
		const lonStr = lon.toFixed(6);
		entries.push({
			id: uniqueId(`${prefix}gps.position`, usedIds),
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

	const exif = asRecord(tags.exif);
	pushFields(entries, exif, EXIF_FIELDS, usedIds, prefix);
	pushFields(entries, exif, EXIF_TIMESTAMPS, usedIds, prefix);

	// Device serial numbers: not a fixed ExifReader field, scan by name.
	for (const [name, tag] of Object.entries(exif)) {
		if (!SERIAL_PATTERN.test(name)) {
			continue;
		}
		const value = tagText(tag);
		if (value !== undefined) {
			const lens = /^lensserial/i.test(name);
			entries.push({
				id: uniqueId(`${prefix}device.serial.${name}`, usedIds),
				category: "privacy",
				key: lens ? "device.lensSerial" : "device.serial",
				label: lens ? "Lens serial number" : "Device serial number",
				value,
				risk: { severity: "high", code: "DEVICE_SERIAL" },
			});
		}
	}

	// Embedded thumbnail: can be an uncropped/older version of the image.
	const thumb = tags.Thumbnail;
	if (thumb?.image) {
		const byteLength = thumb.image.byteLength;
		entries.push({
			id: uniqueId(`${prefix}thumbnail.embedded`, usedIds),
			category: "privacy",
			key: "thumbnail.embedded",
			label: "Embedded thumbnail",
			value: `${byteLength} bytes`,
			risk: {
				severity: "medium",
				code: "EMBEDDED_THUMBNAIL",
				params: { byteLength: String(byteLength) },
			},
		});
	}

	// Orientation (rendering): reported whenever present.
	const orientation = exif.Orientation;
	if (orientation && typeof orientation.value === "number") {
		entries.push({
			id: uniqueId(`${prefix}orientation`, usedIds),
			category: "rendering",
			key: "orientation",
			label: "Orientation",
			value: tagText(orientation) ?? String(orientation.value),
		});
	}
}

/** Recognized APPn payload signatures. A segment matching one is "known". */
const KNOWN_APP_SIGNATURES = new Map<number, string[]>([
	[0xe0, ["JFIF\0"]],
	[0xe1, ["Exif\0", XMP_STANDARD_SIGNATURE, XMP_EXTENSION_SIGNATURE]],
	[0xe2, ["ICC_PROFILE\0", "MPF\0", "FPXR\0"]],
	[0xed, ["Photoshop 3.0\0"]],
	[0xee, ["Adobe"]],
]);

function isKnownAppSegment(
	bytes: Uint8Array,
	marker: number,
	seg: { dataStart: number; dataEnd: number },
): boolean {
	const list = KNOWN_APP_SIGNATURES.get(marker);
	if (!list) {
		return false;
	}
	return list.some((sig) => payloadStartsWith(bytes, seg, sig));
}

function pushCommentEntry(
	entries: Entry[],
	bytes: Uint8Array,
	seg: Segment,
	usedIds: Set<string>,
	prefix = "",
): void {
	const text = new TextDecoder("utf-8", { fatal: false }).decode(
		bytes.subarray(seg.dataStart, seg.dataEnd),
	);
	entries.push({
		id: uniqueId(`${prefix}comment.${seg.start}`, usedIds),
		category: "privacy",
		key: "comment",
		label: "Comment",
		value: text,
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	});
}

/**
 * Report any APP0 segment that strip removes. Plain JFIF headers are
 * structural and skipped; JFXX thumbnails (and any embedded JPEG metadata) and
 * non-standard/unknown APP0 payloads are privacy entries.
 */
function pushApp0Entry(
	entries: Entry[],
	bytes: Uint8Array,
	seg: Segment,
	usedIds: Set<string>,
	prefix = "",
): void {
	if (isPlainJfifApp0(bytes, seg)) {
		return;
	}
	if (payloadStartsWith(bytes, seg, "JFXX\0")) {
		const byteLength = seg.dataEnd - seg.dataStart;
		entries.push({
			id: uniqueId(`${prefix}thumbnail.embedded`, usedIds),
			category: "privacy",
			key: "thumbnail.embedded",
			label: "JFXX thumbnail (APP0)",
			value: `${byteLength} bytes`,
			risk: {
				severity: "medium",
				code: "EMBEDDED_THUMBNAIL",
				params: { byteLength: String(byteLength) },
			},
		});
		// Extension 0x10 is an embedded JPEG thumbnail; surface its metadata.
		const ext = bytes[seg.dataStart + 5];
		const thumbStart = seg.dataStart + 6;
		if (
			ext === 0x10 &&
			thumbStart + 2 <= seg.dataEnd &&
			bytes[thumbStart] === 0xff &&
			bytes[thumbStart + 1] === 0xd8
		) {
			try {
				const thumbTags = loadTags(bytes.subarray(thumbStart, seg.dataEnd));
				pushExifMetadata(entries, thumbTags, usedIds, `${prefix}thumbnail.`);
			} catch {
				// Malformed embedded thumbnail: the generic JFXX entry above still
				// discloses and strip removes the entire segment.
			}
		}
		return;
	}
	const payloadLength = seg.dataEnd - seg.dataStart;
	const preview = new TextDecoder("utf-8", { fatal: false })
		.decode(bytes.subarray(seg.dataStart, seg.dataEnd))
		.replace(/\0/g, "")
		.slice(0, 120);
	const isJfif = payloadStartsWith(bytes, seg, "JFIF\0");
	entries.push({
		id: uniqueId(`${prefix}segment.app0.${seg.start}`, usedIds),
		category: "privacy",
		key: "segment.unknown",
		label: isJfif ? "Non-standard APP0 segment" : "Unknown APP0 segment",
		value:
			preview.length > 0
				? `${seg.name} (${seg.end - seg.start} bytes): ${preview}`
				: `${seg.name} (${payloadLength} bytes)`,
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	});
}

function wrapSegmentAsJpeg(bytes: Uint8Array, seg: Segment): Uint8Array {
	const payload = bytes.subarray(seg.start, seg.end);
	const out = new Uint8Array(2 + payload.length + 2);
	out[0] = 0xff;
	out[1] = 0xd8;
	out.set(payload, 2);
	out[out.length - 2] = 0xff;
	out[out.length - 1] = 0xd9;
	return out;
}

/**
 * Report carriers appended after the first EOI: a generic trailing-data entry
 * always records the region (so verify catches any leftover), plus per-segment
 * detail for recognizable COM/APP0/EXIF/XMP carriers.
 */
function pushTrailingEntries(
	entries: Entry[],
	bytes: Uint8Array,
	structure: JpegStructure,
	usedIds: Set<string>,
): void {
	const trailingStart = structure.trailingStart;
	if (trailingStart >= bytes.length) {
		return;
	}
	const prefix = "trailing.";
	entries.push({
		id: uniqueId(`${prefix}data`, usedIds),
		category: "privacy",
		key: "trailing.data",
		label: "Trailing data after EOI",
		value: `${bytes.length - trailingStart} bytes`,
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	});

	for (const seg of structure.trailingSegments) {
		if (seg.marker === 0xfe) {
			pushCommentEntry(entries, bytes, seg, usedIds, prefix);
			continue;
		}
		if (seg.marker === 0xe0) {
			pushApp0Entry(entries, bytes, seg, usedIds, prefix);
			continue;
		}
		if (seg.marker === 0xe1) {
			if (payloadStartsWith(bytes, seg, "Exif\0")) {
				try {
					const mini = wrapSegmentAsJpeg(bytes, seg);
					pushExifMetadata(entries, loadTags(mini), usedIds, prefix);
				} catch {
					// Generic trailing.data already records the carrier.
				}
				continue;
			}
			if (pushXmpSegmentEntries(entries, bytes, seg, usedIds, prefix)) {
				continue;
			}
		}
		if (seg.marker >= 0xe0 && seg.marker <= 0xef) {
			entries.push({
				id: uniqueId(`${prefix}segment.unknown.${seg.start}`, usedIds),
				category: "privacy",
				key: "segment.unknown",
				label: "Unknown trailing segment",
				value: `${seg.name} (${seg.end - seg.start} bytes)`,
				risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
			});
		}
	}
}

function pushHeaderXmpEntries(
	entries: Entry[],
	bytes: Uint8Array,
	structure: JpegStructure,
	tags: ExifReader.ExpandedTags,
	usedIds: Set<string>,
): void {
	const xmpSegments = structure.segments.filter(
		(seg) =>
			seg.marker === 0xe1 &&
			(payloadStartsWith(bytes, seg, XMP_STANDARD_SIGNATURE) ||
				payloadStartsWith(bytes, seg, XMP_EXTENSION_SIGNATURE)),
	);
	if (xmpSegments.length === 0) {
		pushFields(entries, asRecord(tags.xmp), XMP_FIELDS, usedIds);
		return;
	}
	for (const seg of xmpSegments) {
		pushXmpSegmentEntries(entries, bytes, seg, usedIds);
	}
}

/**
 * Produce all report entries for a JPEG: metadata values via ExifReader plus
 * every raw carrier enumerated from the byte walker (all XMP APP1 packets,
 * APP0/JFXX, C2PA, comments, unknown APPn, and bytes appended after EOI).
 * The structure is passed in so callers that already walked the file (clean,
 * verify) do not parse twice.
 */
export function readEntries(
	bytes: Uint8Array,
	structure: JpegStructure,
	tags = loadTags(bytes),
): Entry[] {
	const entries: Entry[] = [];
	const usedIds = new Set<string>();

	pushExifMetadata(entries, tags, usedIds);
	pushHeaderXmpEntries(entries, bytes, structure, tags, usedIds);
	pushFields(entries, asRecord(tags.iptc), IPTC_FIELDS, usedIds);

	// ICC color profile (rendering): preserved on clean.
	if (tags.icc && Object.keys(tags.icc).length > 0) {
		const profileName =
			tagText(asRecord(tags.icc)["Profile Description"]) ?? "present";
		entries.push({
			id: uniqueId("icc", usedIds),
			category: "rendering",
			key: "icc",
			label: "ICC color profile",
			value: profileName,
		});
	}

	// Segment-level disclosures from the header byte walker.
	const c2paSegments = structure.segments.filter(
		(s) => s.marker === 0xeb && payloadStartsWith(bytes, s, "JP"),
	);
	if (c2paSegments.length > 0) {
		const total = c2paSegments.reduce((sum, s) => sum + (s.end - s.start), 0);
		entries.push({
			id: uniqueId("c2pa", usedIds),
			category: "provenance",
			key: "c2pa",
			label: "Content credentials (C2PA)",
			value: `present (${total} bytes)`,
		});
	}

	for (const seg of structure.segments) {
		if (seg.marker === 0xfe) {
			pushCommentEntry(entries, bytes, seg, usedIds);
			continue;
		}
		const isApp = seg.marker >= 0xe0 && seg.marker <= 0xef;
		if (!isApp) {
			continue;
		}
		if (seg.marker === 0xe0) {
			pushApp0Entry(entries, bytes, seg, usedIds);
			continue;
		}
		if (seg.marker === 0xeb && payloadStartsWith(bytes, seg, "JP")) {
			continue; // C2PA, disclosed above.
		}
		if (
			seg.marker === 0xe1 &&
			(payloadStartsWith(bytes, seg, XMP_STANDARD_SIGNATURE) ||
				payloadStartsWith(bytes, seg, XMP_EXTENSION_SIGNATURE))
		) {
			continue; // XMP carriers, disclosed field-by-field above.
		}
		if (isKnownAppSegment(bytes, seg.marker, seg)) {
			continue;
		}
		entries.push({
			id: `segment.unknown.${seg.start}`,
			category: "unknown",
			key: "segment.unknown",
			label: "Unknown segment",
			value: `${seg.name} (${seg.end - seg.start} bytes)`,
		});
	}

	pushTrailingEntries(entries, bytes, structure, usedIds);

	return entries;
}

/** Parse the buffer and read entries in one step. */
export function inspectJpeg(bytes: Uint8Array): {
	entries: Entry[];
	allTags: RawTag[];
	structure: JpegStructure;
} {
	try {
		const structure = parseJpeg(bytes);
		const tags = loadTags(bytes);
		const entries = readEntries(bytes, structure, tags);
		return { entries, allTags: buildAllTags(tags), structure };
	} catch (err) {
		if (err instanceof CoreError) {
			throw err;
		}
		const detail = err instanceof Error ? err.message : String(err);
		throw new CoreError("MALFORMED_INPUT", `Failed to decode JPEG: ${detail}`);
	}
}
