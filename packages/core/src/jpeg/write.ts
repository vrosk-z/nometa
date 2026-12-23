import { CoreError } from "../errors";
import {
	buildTiff,
	exifIdentifierPrefix,
	type ImageEditFields,
	imageEditRetained,
	parseImageFields,
} from "../exif-writer";
import type { FieldEdit } from "../format";
import type { ResolvedCleanOptions, RetainedEntry } from "../report";
import { getOrientation, loadTags } from "./read";
import { parseJpeg, type Segment } from "./segments";
import { type StripResult, stripJpeg } from "./strip";

/** JPEG marker length field max is 0xFFFF; payload excludes the 2-byte length. */
const MAX_SEGMENT_PAYLOAD_BYTES = 0xffff - 2;
const UTF8 = new TextEncoder();

const EDIT_FIELD_KEYS: Array<{
	key: string;
	value: (fields: ImageEditFields) => string | undefined;
}> = [
	{ key: "author.name", value: (f) => f.artist },
	{ key: "author.copyright", value: (f) => f.copyright },
	{ key: "description", value: (f) => f.description },
	{ key: "timestamp.original", value: (f) => f.dateTimeOriginal },
	{ key: "timestamp.modified", value: (f) => f.dateTime },
];

/** Name the largest edited string field when an APP1 payload overflows. */
function oversizedEditKey(fields: ImageEditFields): string {
	let bestKey = "author.name";
	let bestSize = -1;
	for (const field of EDIT_FIELD_KEYS) {
		const value = field.value(fields);
		if (value === undefined) {
			continue;
		}
		const size = UTF8.encode(value).byteLength;
		if (size > bestSize) {
			bestKey = field.key;
			bestSize = size;
		}
	}
	return bestKey;
}

/** Wrap a raw TIFF stream in a JPEG APP1 EXIF segment ("Exif\0\0" + TIFF). */
function buildExifApp1(tiff: Uint8Array): Uint8Array {
	const id = exifIdentifierPrefix();
	const payloadLength = id.length + tiff.length;
	if (payloadLength > MAX_SEGMENT_PAYLOAD_BYTES) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`EXIF payload exceeds the JPEG APP1 limit (${payloadLength} > ${MAX_SEGMENT_PAYLOAD_BYTES} bytes).`,
		);
	}
	const payload = new Uint8Array(payloadLength);
	payload.set(id, 0);
	payload.set(tiff, id.length);

	const segLen = payload.length + 2; // length field includes its own 2 bytes
	const seg = new Uint8Array(4 + payload.length);
	seg[0] = 0xff;
	seg[1] = 0xe1;
	seg[2] = (segLen >> 8) & 0xff;
	seg[3] = segLen & 0xff;
	seg.set(payload, 4);
	return seg;
}

/**
 * Edit a JPEG: run the lossless strip, then replace the orientation-only APP1
 * stub with a full APP1 EXIF block carrying the user's fields plus the
 * preserved orientation. The entropy-coded scan is copied byte-for-byte.
 */
export function writeJpeg(
	bytes: Uint8Array,
	fields: FieldEdit[],
	options: ResolvedCleanOptions,
): StripResult {
	const editFields: ImageEditFields = parseImageFields(fields);
	const orientation = getOrientation(loadTags(bytes));

	const tiff = buildTiff(editFields, orientation);
	const payloadLength = exifIdentifierPrefix().length + tiff.length;
	if (payloadLength > MAX_SEGMENT_PAYLOAD_BYTES) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Value for "${oversizedEditKey(editFields)}" exceeds the JPEG APP1 segment limit (${payloadLength} > ${MAX_SEGMENT_PAYLOAD_BYTES} bytes).`,
		);
	}
	const app1 = buildExifApp1(tiff);

	// Base clean: drops all EXIF/XMP/etc. and (maybe) writes an orientation stub.
	const stripped = stripJpeg(bytes, options);

	// Re-walk the cleaned bytes and drop any APP1 the strip inserted (the stub);
	// our full APP1 folds orientation in, so keeping the stub would duplicate it.
	const structure = parseJpeg(stripped.bytes);
	const kept = structure.segments.filter((s) => s.marker !== 0xe1);

	// Canonical insert point: after SOI and any APP0 (JFIF).
	let insertAt = 0;
	while (
		insertAt < kept.length &&
		(kept[insertAt]?.marker === 0xd8 || kept[insertAt]?.marker === 0xe0)
	) {
		insertAt += 1;
	}

	let outLen = app1.length;
	for (const seg of kept) outLen += seg.end - seg.start;
	outLen += structure.scanEnd - structure.scanStart;

	const out = new Uint8Array(outLen);
	let pos = 0;
	for (let i = 0; i < kept.length; i += 1) {
		if (i === insertAt) {
			out.set(app1, pos);
			pos += app1.length;
		}
		const seg = kept[i] as Segment;
		out.set(stripped.bytes.subarray(seg.start, seg.end), pos);
		pos += seg.end - seg.start;
	}
	if (insertAt === kept.length) {
		out.set(app1, pos);
		pos += app1.length;
	}
	out.set(stripped.bytes.subarray(structure.scanStart, structure.scanEnd), pos);

	// Receipt: keep the strip's removed list and its rendering retains (ICC,
	// orientation), append the user-edit retains. Drop the strip's synthetic
	// orientation retain if present: the written APP1 supersedes the stub, but
	// orientation is still preserved, so re-add a single clean rendering entry.
	const retained: RetainedEntry[] = stripped.retained.filter(
		(e) => e.key !== "orientation",
	);
	if (orientation !== undefined && orientation !== 1) {
		retained.push({
			id: "orientation",
			category: "rendering",
			key: "orientation",
			label: "Orientation",
			value: String(orientation),
			retainReason: "rendering",
		});
	}
	retained.push(...imageEditRetained(editFields));

	return {
		bytes: out,
		removed: stripped.removed,
		retained,
		warnings: stripped.warnings,
	};
}
