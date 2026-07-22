import { DOMParser, onErrorStopParsing } from "@xmldom/xmldom";
import * as ExifReader from "exifreader";
import { buildAllTags } from "../exif-all-tags";
import type { Category, Entry, RawTag, Risk } from "../report";
import { type Chunk, parseWebp, type WebpStructure } from "./chunks";

/**
 * Minimal shape of an ExifReader tag we read from. The library's own types are
 * a large tagged union; we only ever need a display string, so we narrow to
 * this and read `description` (human-friendly) with `value` as fallback.
 */
interface TagLike {
	description?: string;
	value?: unknown;
}

/**
 * Coerce an ExifReader group object into a name->tag record. ExifReader's group
 * interfaces are closed (no index signature), but at runtime they are plain
 * objects keyed by tag name; this single narrowing keeps the rest type-safe.
 */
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
 * Read all metadata ExifReader can see from the buffer. ExifReader parses WebP
 * EXIF and XMP chunks directly. XMP requires an injected XML parser in Node
 * (no native DOMParser); `@xmldom/xmldom` with `onErrorStopParsing` is the
 * documented mechanism and avoids an infinite loop on malformed XML. A file
 * with no metadata is not an error: MetadataMissingError maps to empty tags.
 */
export function loadTags(bytes: Uint8Array): ExifReader.ExpandedTags {
	const buffer = bytes.buffer.slice(
		bytes.byteOffset,
		bytes.byteOffset + bytes.byteLength,
	);
	try {
		return ExifReader.load(buffer, {
			expanded: true,
			includeUnknown: true,
			domParser: new DOMParser({ onError: onErrorStopParsing }),
		});
	} catch (err) {
		if (err instanceof ExifReader.errors.MetadataMissingError) {
			return {};
		}
		throw err;
	}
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
];

/** Numeric EXIF orientation (1-8) from a WebP EXIF chunk, if present. */
export function getWebpOrientation(
	tags: ExifReader.ExpandedTags,
): number | undefined {
	const value = asRecord(tags.exif).Orientation?.value;
	return typeof value === "number" ? value : undefined;
}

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

/**
 * Produce all report entries for a WebP: metadata values via ExifReader (EXIF
 * GPS/author, XMP author) plus chunk-level disclosures (ICCP rendering profile)
 * from the walker. The structure is passed in so callers that already walked
 * the file (strip, verify) do not parse twice.
 */
export function readEntries(
	bytes: Uint8Array,
	structure: WebpStructure,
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
	pushFields(entries, asRecord(tags.xmp), XMP_FIELDS);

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

	// ICCP chunk (rendering): color-management profile, preserved on strip.
	// Reported from the chunk walker so it surfaces even when ExifReader does not
	// expose an `icc` group for WebP.
	const iccChunk = structure.chunks.find((c) => c.fourcc === "ICCP");
	if (iccChunk) {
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

	return entries;
}

/** Parse the buffer and read entries in one step. */
export function inspectWebp(bytes: Uint8Array): {
	entries: Entry[];
	allTags: RawTag[];
	structure: WebpStructure;
} {
	const structure = parseWebp(bytes);
	const tags = loadTags(bytes);
	const entries = readEntries(bytes, structure, tags);
	return { entries, allTags: buildAllTags(tags), structure };
}

export type { Chunk };
