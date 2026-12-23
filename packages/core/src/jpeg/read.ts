import { DOMParser, onErrorStopParsing } from "@xmldom/xmldom";
import * as ExifReader from "exifreader";
import { buildAllTags } from "../exif-all-tags";
import type { Category, Entry, RawTag, Risk } from "../report";
import { type JpegStructure, parseJpeg, payloadStartsWith } from "./segments";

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
		throw err;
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

function pushFields(
	entries: Entry[],
	group: Record<string, TagLike>,
	fields: FieldMap[],
): void {
	for (const f of fields) {
		const value = tagText(group[f.tag]);
		if (value !== undefined) {
			entries.push({
				id: f.id,
				category: f.category,
				key: f.key,
				label: f.label,
				value,
				...(f.risk ? { risk: f.risk } : {}),
			});
		}
	}
}

/** Recognized APPn payload signatures. A segment matching one is "known". */
const KNOWN_APP_SIGNATURES = new Map<number, string[]>([
	[0xe0, ["JFIF\0", "JFXX\0"]],
	[
		0xe1,
		[
			"Exif\0",
			"http://ns.adobe.com/xap/1.0/\0",
			"http://ns.adobe.com/xmp/extension/\0",
		],
	],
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

/**
 * Produce all report entries for a JPEG: metadata values via ExifReader plus
 * segment-level disclosures (C2PA, comments, unknown APPn) from the walker.
 * The structure is passed in so callers that already walked the file (clean,
 * verify) do not parse twice.
 */
export function readEntries(
	bytes: Uint8Array,
	structure: JpegStructure,
	tags = loadTags(bytes),
): Entry[] {
	const entries: Entry[] = [];

	// GPS position (ExifReader pre-computes signed decimals with expanded:true).
	const lat = tags.gps?.Latitude;
	const lon = tags.gps?.Longitude;
	if (typeof lat === "number" && typeof lon === "number") {
		const latStr = lat.toFixed(6);
		const lonStr = lon.toFixed(6);
		entries.push({
			id: "gps.position",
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
	pushFields(entries, exif, EXIF_FIELDS);
	pushFields(entries, exif, EXIF_TIMESTAMPS);

	// Device serial numbers: not a fixed ExifReader field, scan by name.
	for (const [name, tag] of Object.entries(exif)) {
		if (SERIAL_PATTERN.test(name)) {
			const value = tagText(tag);
			if (value !== undefined) {
				entries.push({
					id: `device.serial.${name}`,
					category: "privacy",
					key: "device.serial",
					label: "Device serial number",
					value,
					risk: { severity: "high", code: "DEVICE_SERIAL" },
				});
			}
		}
	}

	pushFields(entries, asRecord(tags.xmp), XMP_FIELDS);
	pushFields(entries, asRecord(tags.iptc), IPTC_FIELDS);

	// Embedded thumbnail: can be an uncropped/older version of the image.
	const thumb = tags.Thumbnail;
	if (thumb?.image) {
		const byteLength = thumb.image.byteLength;
		entries.push({
			id: "thumbnail.embedded",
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
			id: "orientation",
			category: "rendering",
			key: "orientation",
			label: "Orientation",
			value: tagText(orientation) ?? String(orientation.value),
		});
	}

	// ICC color profile (rendering): preserved on clean.
	if (tags.icc && Object.keys(tags.icc).length > 0) {
		const profileName =
			tagText(asRecord(tags.icc)["Profile Description"]) ?? "present";
		entries.push({
			id: "icc",
			category: "rendering",
			key: "icc",
			label: "ICC color profile",
			value: profileName,
		});
	}

	// Segment-level disclosures from the byte walker.
	const c2paSegments = structure.segments.filter(
		(s) => s.marker === 0xeb && payloadStartsWith(bytes, s, "JP"),
	);
	if (c2paSegments.length > 0) {
		const total = c2paSegments.reduce((sum, s) => sum + (s.end - s.start), 0);
		entries.push({
			id: "c2pa",
			category: "provenance",
			key: "c2pa",
			label: "Content credentials (C2PA)",
			value: `present (${total} bytes)`,
		});
	}

	for (const seg of structure.segments) {
		if (seg.marker === 0xfe) {
			// COM comment: free text, may carry identifying notes.
			const text = new TextDecoder("utf-8", { fatal: false }).decode(
				bytes.subarray(seg.dataStart, seg.dataEnd),
			);
			entries.push({
				id: `comment.${seg.start}`,
				category: "privacy",
				key: "comment",
				label: "Comment",
				value: text,
				risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
			});
			continue;
		}
		const isApp = seg.marker >= 0xe0 && seg.marker <= 0xef;
		if (!isApp) {
			continue;
		}
		if (seg.marker === 0xeb && payloadStartsWith(bytes, seg, "JP")) {
			continue; // C2PA, disclosed above.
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

	return entries;
}

/** Parse the buffer and read entries in one step. */
export function inspectJpeg(bytes: Uint8Array): {
	entries: Entry[];
	allTags: RawTag[];
	structure: JpegStructure;
} {
	const structure = parseJpeg(bytes);
	const tags = loadTags(bytes);
	const entries = readEntries(bytes, structure, tags);
	return { entries, allTags: buildAllTags(tags), structure };
}
