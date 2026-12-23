import { CoreError } from "../errors";
import {
	buildTiff,
	buildXmpPacket,
	type ImageEditFields,
	imageEditRetained,
	parseImageFields,
} from "../exif-writer";
import type { FieldEdit } from "../format";
import type { Entry, ResolvedCleanOptions, RetainedEntry } from "../report";
import { embedExifAndXmpChunks } from "./chunks";
import { getWebpOrientation, loadTags } from "./read";
import { type StripResult, stripWebp } from "./strip";

/**
 * Edit a WebP: run the lossless strip, then append EXIF and/or XMP chunks and
 * set the matching VP8X feature flags. When the source has no VP8X (simple
 * lossy/lossless files), a VP8X is created with the canvas dimensions parsed
 * from the VP8/VP8L bitstream and inserted right after the RIFF header.
 */
export function writeWebp(
	bytes: Uint8Array,
	fields: FieldEdit[],
	options: ResolvedCleanOptions,
): StripResult {
	const editFields: ImageEditFields = parseImageFields(fields);
	for (const unsupported of ["comment", "disclaimer"] as const) {
		if (editFields[unsupported] !== undefined) {
			throw new CoreError(
				"INVALID_EDIT_VALUE",
				`Field "${unsupported}" is not applicable to WebP.`,
			);
		}
	}
	const orientation = getWebpOrientation(loadTags(bytes));

	// Let strip drop the original EXIF/XMP without writing its own stub; this
	// writer emits combined EXIF/XMP chunks carrying edits plus orientation.
	const stripped = stripWebp(bytes, {
		...options,
		orientationStub: false,
	});

	const tiff = buildTiff(editFields, orientation);
	const xmp = buildXmpPacket(editFields);
	const out = embedExifAndXmpChunks(stripped.bytes, tiff, xmp);

	// Orientation rides inside the written EXIF chunk now; reclassify its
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

	return { bytes: out, removed, retained, warnings: stripped.warnings };
}
