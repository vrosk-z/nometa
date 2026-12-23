import { CoreError } from "../errors";
import {
	buildTiff,
	type ImageEditFields,
	imageEditRetained,
	parseImageFields,
} from "../exif-writer";
import type { FieldEdit } from "../format";
import type { Entry, ResolvedCleanOptions, RetainedEntry } from "../report";
import { buildExifChunk, parsePng } from "./chunks";
import { getPngOrientation, loadTags } from "./read";
import { type StripResult, stripPng } from "./strip";

/**
 * Edit a PNG: run the lossless strip, then insert an eXIf chunk (raw TIFF, no
 * "Exif\0\0" prefix: the PNG eXIf spec stores the TIFF stream directly) right
 * after IHDR. IDAT and all rendering chunks are copied byte-for-byte.
 */
export function writePng(
	bytes: Uint8Array,
	fields: FieldEdit[],
	options: ResolvedCleanOptions,
): StripResult {
	const editFields: ImageEditFields = parseImageFields(fields);
	const orientation = getPngOrientation(loadTags(bytes));

	// Let strip drop the original EXIF without writing its own stub: this
	// writer emits one combined eXIf chunk carrying edits plus orientation.
	const stripped = stripPng(bytes, {
		keepTimestamps: options.keepTimestamps,
		orientationStub: false,
	});

	const tiff = buildTiff(editFields, orientation);
	const exifChunk = buildExifChunk(tiff);

	// Insert after IHDR (always the first chunk of a valid PNG).
	const structure = parsePng(stripped.bytes);
	const ihdr = structure.chunks[0];
	if (ihdr?.type !== "IHDR") {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"Cleaned PNG lost its IHDR chunk.",
		);
	}
	const insertPos = ihdr.end;

	const out = new Uint8Array(stripped.bytes.length + exifChunk.length);
	out.set(stripped.bytes.subarray(0, insertPos), 0);
	out.set(exifChunk, insertPos);
	out.set(stripped.bytes.subarray(insertPos), insertPos + exifChunk.length);

	// Orientation rides inside the written eXIf chunk now; reclassify its
	// inventory entry from removed to retained/rendering.
	const retained: RetainedEntry[] = [...stripped.retained];
	const removed: Entry[] = [];
	for (const entry of stripped.removed) {
		if (
			entry.key === "orientation" &&
			orientation !== undefined &&
			orientation !== 1
		) {
			retained.push({ ...entry, retainReason: "rendering" });
		} else {
			removed.push(entry);
		}
	}
	retained.push(...imageEditRetained(editFields));

	return {
		bytes: out,
		removed,
		retained,
		warnings: stripped.warnings,
	};
}
