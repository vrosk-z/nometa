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

/** Wrap a raw TIFF stream in a JPEG APP1 EXIF segment ("Exif\0\0" + TIFF). */
function buildExifApp1(tiff: Uint8Array): Uint8Array {
	const id = exifIdentifierPrefix();
	const payload = new Uint8Array(id.length + tiff.length);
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

	// Base clean: drops all EXIF/XMP/etc. and (maybe) writes an orientation stub.
	const stripped = stripJpeg(bytes, options);

	const tiff = buildTiff(editFields, orientation);
	const app1 = buildExifApp1(tiff);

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
	// orientation retain if present — the written APP1 supersedes the stub, but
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
