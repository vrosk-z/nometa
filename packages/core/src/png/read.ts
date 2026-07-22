import { DOMParser, onErrorStopParsing } from "@xmldom/xmldom";
import * as ExifReader from "exifreader";
import { buildAllTags } from "../exif-all-tags";
import type { Category, Entry, RawTag, Risk } from "../report";
import { type PngStructure, parsePng } from "./chunks";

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

function tagText(tag: TagLike | undefined): string | undefined {
	if (!tag) {
		return undefined;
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
		const joined = v.join(", ");
		return joined.length > 0 ? joined : undefined;
	}
	return undefined;
}

/**
 * Read all metadata ExifReader can see from the buffer. For PNG this covers the
 * eXIf chunk, iTXt XMP, and the pngText group (tEXt/zTXt keywords). XMP requires
 * an injected XML parser in Node/worker environments (no native DOMParser);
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
		// chunk walk still surfaces text/eXIf/tIME chunks directly.
		if (err instanceof ExifReader.errors.MetadataMissingError) {
			return {};
		}
		throw err;
	}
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
];

/**
 * PNG text-chunk keywords that carry identifying metadata, mapped to report
 * entries. ExifReader exposes tEXt/zTXt/iTXt keywords under the `pngText`
 * group. "Raw profile type exif" is ImageMagick's classic EXIF-in-text hack and
 * is surfaced here as a privacy disclosure regardless of its (hex) payload.
 */
const PNG_TEXT_FIELDS: FieldMap[] = [
	{
		tag: "Author",
		id: "author.png",
		key: "author.name",
		label: "Author",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "Artist",
		id: "author.png.artist",
		key: "author.name",
		label: "Author",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "Copyright",
		id: "author.png.copyright",
		key: "author.copyright",
		label: "Copyright",
		category: "privacy",
		risk: { severity: "medium", code: "AUTHOR_IDENTITY" },
	},
	{
		tag: "Software",
		id: "software.png",
		key: "software",
		label: "Software",
		category: "privacy",
		risk: { severity: "low", code: "SOFTWARE" },
	},
	{
		tag: "Comment",
		id: "comment.png",
		key: "comment",
		label: "Comment",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Creation Time",
		id: "timestamp.png",
		key: "timestamp.created",
		label: "Creation time",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
	},
	{
		tag: "Description",
		id: "description.png",
		key: "description",
		label: "Image description",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
	},
	{
		tag: "Raw profile type exif",
		id: "rawprofile.exif",
		key: "rawprofile.exif",
		label: "Embedded EXIF (raw profile)",
		category: "privacy",
		risk: { severity: "high", code: "RAW_PROFILE_EXIF" },
	},
];

function pushFields(
	entries: Entry[],
	group: Record<string, TagLike>,
	fields: FieldMap[],
	seen: Set<string>,
): void {
	for (const f of fields) {
		if (seen.has(f.key)) {
			continue;
		}
		const value = tagText(group[f.tag]);
		if (value !== undefined) {
			seen.add(f.key);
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

/**
 * Produce all report entries for a PNG: metadata values via ExifReader (GPS,
 * EXIF, XMP, text-chunk keywords) plus chunk-level disclosures (tIME, iCCP) from
 * the walker. The structure is passed in so callers that already walked the file
 * (strip, verify) do not parse twice.
 */
export function readEntries(
	bytes: Uint8Array,
	structure: PngStructure,
	tags = loadTags(bytes),
): Entry[] {
	const entries: Entry[] = [];
	// One entry per logical key: EXIF, XMP and text chunks can each carry an
	// author; we surface the first and skip duplicates so the report is clean.
	const seen = new Set<string>();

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
	pushFields(entries, exif, EXIF_FIELDS, seen);
	pushFields(entries, exif, EXIF_TIMESTAMPS, seen);
	pushFields(entries, asRecord(tags.xmp), XMP_FIELDS, seen);
	pushFields(entries, asRecord(tags.pngText), PNG_TEXT_FIELDS, seen);

	// tIME chunk: last-modification timestamp. Surfaced from the walker so it is
	// caught even when no text/EXIF metadata is present.
	if (structure.chunks.some((c) => c.type === "tIME")) {
		entries.push({
			id: "timestamp.chunk",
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
			id: "icc",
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
	const tags = loadTags(bytes);
	const entries = readEntries(bytes, structure, tags);
	return { entries, allTags: buildAllTags(tags), structure };
}
