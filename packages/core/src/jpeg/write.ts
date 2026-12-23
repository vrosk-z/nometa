import { CoreError } from "../errors";
import {
	buildTiff,
	buildXmpPacket,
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
const XMP_SIGNATURE = "http://ns.adobe.com/xap/1.0/\0";

const EDIT_FIELD_KEYS: Array<{
	key: string;
	value: (fields: ImageEditFields) => string | undefined;
}> = [
	{ key: "device.make", value: (f) => f.make },
	{ key: "device.model", value: (f) => f.model },
	{ key: "device.lens", value: (f) => f.lensModel },
	{ key: "device.serial", value: (f) => f.serialNumber },
	{ key: "device.lensSerial", value: (f) => f.lensSerialNumber },
	{ key: "software", value: (f) => f.software },
	{ key: "author.name", value: (f) => f.artist },
	{ key: "author.copyright", value: (f) => f.copyright },
	{ key: "description", value: (f) => f.description },
	{ key: "timestamp.original", value: (f) => f.dateTimeOriginal },
	{ key: "timestamp.digitized", value: (f) => f.dateTimeDigitized },
	{ key: "timestamp.modified", value: (f) => f.dateTime },
];

const XMP_EDIT_FIELD_KEYS: Array<{
	key: string;
	value: (fields: ImageEditFields) => string | undefined;
}> = [
	{ key: "title", value: (f) => f.title },
	{ key: "subject", value: (f) => f.subject },
	{ key: "headline", value: (f) => f.headline },
	{ key: "author.title", value: (f) => f.authorTitle },
	{ key: "location.city", value: (f) => f.city },
	{ key: "location.sublocation", value: (f) => f.sublocation },
	{ key: "location.state", value: (f) => f.state },
	{ key: "location.country", value: (f) => f.country },
	{ key: "location.countryCode", value: (f) => f.countryCode },
	{ key: "credit", value: (f) => f.credit },
	{ key: "source", value: (f) => f.source },
	{ key: "contact", value: (f) => f.contact },
	{ key: "timestamp.created", value: (f) => f.createDate },
];

function largestFieldKey(
	fields: ImageEditFields,
	table: typeof EDIT_FIELD_KEYS,
	fallback: string,
): string {
	let bestKey = fallback;
	let bestSize = -1;
	for (const field of table) {
		const value = field.value(fields);
		if (value === undefined) continue;
		const size = UTF8.encode(value).byteLength;
		if (size > bestSize) {
			bestKey = field.key;
			bestSize = size;
		}
	}
	return bestKey;
}

function oversizedEditKey(fields: ImageEditFields): string {
	return largestFieldKey(fields, EDIT_FIELD_KEYS, "author.name");
}

function buildSegment(marker: number, payload: Uint8Array): Uint8Array {
	if (payload.length > MAX_SEGMENT_PAYLOAD_BYTES) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`JPEG segment payload exceeds limit (${payload.length} > ${MAX_SEGMENT_PAYLOAD_BYTES} bytes).`,
		);
	}
	const segLen = payload.length + 2; // length field includes its own 2 bytes
	const seg = new Uint8Array(4 + payload.length);
	seg[0] = 0xff;
	seg[1] = marker;
	seg[2] = (segLen >> 8) & 0xff;
	seg[3] = segLen & 0xff;
	seg.set(payload, 4);
	return seg;
}

/** Wrap a raw TIFF stream in a JPEG APP1 EXIF segment ("Exif\0\0" + TIFF). */
function buildExifApp1(tiff: Uint8Array): Uint8Array {
	const id = exifIdentifierPrefix();
	const payload = new Uint8Array(id.length + tiff.length);
	payload.set(id, 0);
	payload.set(tiff, id.length);
	return buildSegment(0xe1, payload);
}

function buildXmpApp1(xmp: Uint8Array): Uint8Array {
	const signature = UTF8.encode(XMP_SIGNATURE);
	const payload = new Uint8Array(signature.length + xmp.length);
	payload.set(signature, 0);
	payload.set(xmp, signature.length);
	return buildSegment(0xe1, payload);
}

/**
 * Edit a JPEG: run the lossless strip, then insert EXIF/XMP/comment segments
 * carrying the user's fields plus the preserved orientation. The entropy-coded
 * scan is copied byte-for-byte.
 */
export function writeJpeg(
	bytes: Uint8Array,
	fields: FieldEdit[],
	options: ResolvedCleanOptions,
): StripResult {
	const editFields: ImageEditFields = parseImageFields(fields);
	if (editFields.disclaimer !== undefined) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Field "disclaimer" is not applicable to JPEG.`,
		);
	}
	const orientation = getOrientation(loadTags(bytes));

	const tiff = buildTiff(editFields, orientation);
	const payloadLength = exifIdentifierPrefix().length + tiff.length;
	if (payloadLength > MAX_SEGMENT_PAYLOAD_BYTES) {
		throw new CoreError(
			"INVALID_EDIT_VALUE",
			`Value for "${oversizedEditKey(editFields)}" exceeds the JPEG APP1 segment limit (${payloadLength} > ${MAX_SEGMENT_PAYLOAD_BYTES} bytes).`,
		);
	}
	const insertedSegments: Uint8Array[] = [buildExifApp1(tiff)];

	const xmp = buildXmpPacket(editFields);
	if (xmp) {
		const xmpPayloadLength = UTF8.encode(XMP_SIGNATURE).length + xmp.length;
		if (xmpPayloadLength > MAX_SEGMENT_PAYLOAD_BYTES) {
			throw new CoreError(
				"INVALID_EDIT_VALUE",
				`Value for "${largestFieldKey(editFields, XMP_EDIT_FIELD_KEYS, "title")}" exceeds the JPEG APP1 segment limit (${xmpPayloadLength} > ${MAX_SEGMENT_PAYLOAD_BYTES} bytes).`,
			);
		}
		insertedSegments.push(buildXmpApp1(xmp));
	}
	if (editFields.comment !== undefined) {
		const comment = UTF8.encode(editFields.comment);
		if (comment.length > MAX_SEGMENT_PAYLOAD_BYTES) {
			throw new CoreError(
				"INVALID_EDIT_VALUE",
				`Value for "comment" exceeds the JPEG COM segment limit (${comment.length} > ${MAX_SEGMENT_PAYLOAD_BYTES} bytes).`,
			);
		}
		insertedSegments.push(buildSegment(0xfe, comment));
	}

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

	let insertedLength = 0;
	for (const seg of insertedSegments) insertedLength += seg.length;
	let outLen = insertedLength;
	for (const seg of kept) outLen += seg.end - seg.start;
	outLen += structure.scanEnd - structure.scanStart;

	const out = new Uint8Array(outLen);
	let pos = 0;
	for (let i = 0; i < kept.length; i += 1) {
		if (i === insertAt) {
			for (const seg of insertedSegments) {
				out.set(seg, pos);
				pos += seg.length;
			}
		}
		const seg = kept[i] as Segment;
		out.set(stripped.bytes.subarray(seg.start, seg.end), pos);
		pos += seg.end - seg.start;
	}
	if (insertAt === kept.length) {
		for (const seg of insertedSegments) {
			out.set(seg, pos);
			pos += seg.length;
		}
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
