import { DOMParser, onErrorStopParsing } from "@xmldom/xmldom";
import * as ExifReader from "exifreader";
import { CoreError } from "../errors";
import { buildAllTags } from "../exif-all-tags";
import type { Category, Entry, RawTag, Risk } from "../report";
import {
	type Chunk,
	isC2paChunk,
	KEEP_CHUNKS,
	parseWebp,
	type WebpStructure,
} from "./chunks";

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
 * Read all metadata ExifReader can see from the buffer. ExifReader parses WebP
 * EXIF and XMP chunks directly. XMP requires an injected XML parser in Node
 * (no native DOMParser); `@xmldom/xmldom` with `onErrorStopParsing` is the
 * documented mechanism and avoids an infinite loop on malformed XML. A file
 * with no metadata is not an error: MetadataMissingError maps to empty tags.
 */
export function loadTags(bytes: Uint8Array): ExifReader.ExpandedTags {
	try {
		const buffer = bytes.buffer.slice(
			bytes.byteOffset,
			bytes.byteOffset + bytes.byteLength,
		);
		return ExifReader.load(buffer, {
			expanded: true,
			includeUnknown: true,
			domParser: new DOMParser({ onError: onErrorStopParsing }),
		});
	} catch (err) {
		if (err instanceof ExifReader.errors.MetadataMissingError) {
			return {};
		}
		if (err instanceof CoreError) {
			throw err;
		}
		const detail = err instanceof Error ? err.message : String(err);
		throw new CoreError(
			"INVALID_STRUCTURE",
			`Failed to parse WebP metadata: ${detail}`,
		);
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

const SERIAL_PATTERN = /serialnumber/i;

function pushSerialEntries(
	entries: Entry[],
	exif: Record<string, TagLike>,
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
			id: `device.serial.${name}`,
			category: "privacy",
			key: lens ? "device.lensSerial" : "device.serial",
			label: lens ? "Lens serial number" : "Device serial number",
			value,
			risk: { severity: "high", code: "DEVICE_SERIAL" },
		});
	}
}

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
	pushSerialEntries(entries, exif);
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

	// C2PA / JUMBF provenance chunks: disclosed separately from unknown chunks
	// so strip can keep or remove them according to removeC2pa.
	const c2paChunks = structure.chunks.filter((chunk) =>
		isC2paChunk(bytes, chunk),
	);
	if (c2paChunks.length > 0) {
		const total = c2paChunks.reduce((sum, chunk) => sum + chunk.size, 0);
		entries.push({
			id: "c2pa",
			category: "provenance",
			key: "c2pa",
			label: "Content credentials (C2PA)",
			value: `present (${total} bytes)`,
		});
	}

	// Every other non-image/non-keep-list chunk is surfaced so strip never drops
	// an unknown carrier silently. Offset-qualified ids stay unique per chunk.
	for (const chunk of structure.chunks) {
		if (KEEP_CHUNKS.has(chunk.fourcc)) {
			continue;
		}
		if (chunk.fourcc === "EXIF" || chunk.fourcc === "XMP ") {
			continue; // parsed metadata carriers reported by their fields
		}
		if (isC2paChunk(bytes, chunk)) {
			continue; // disclosed once above as provenance
		}
		entries.push({
			id: `chunk.unknown.${chunk.fourcc}.${chunk.start}`,
			category: "unknown",
			key: "chunk.unknown",
			label: `Unknown WebP chunk (${chunk.fourcc})`,
			value: `present (${chunk.size} bytes)`,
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
