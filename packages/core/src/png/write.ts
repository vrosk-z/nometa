import { CoreError } from "../errors";
import {
	buildTiff,
	type ImageEditFields,
	imageEditRetained,
	parseImageFields,
} from "../exif-writer";
import type { FieldEdit } from "../format";
import type { ResolvedCleanOptions, RetainedEntry } from "../report";
import { parsePng } from "./chunks";
import { getPngOrientation, loadTags } from "./read";
import { type StripResult, stripPng } from "./strip";

/** PNG CRC-32 (IEEE 802.3), computed over chunk type + data. */
const CRC_TABLE: Uint32Array = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n += 1) {
		let c = n;
		for (let k = 0; k < 8; k += 1) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const b of bytes) {
		crc = (CRC_TABLE[(crc ^ b) & 0xff] as number) ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/** Build a complete eXIf chunk (length + "eXIf" + raw TIFF + CRC-32). */
function buildExifChunk(tiff: Uint8Array): Uint8Array {
	const type = Uint8Array.from([0x65, 0x58, 0x49, 0x66]); // "eXIf"
	const typeAndData = new Uint8Array(type.length + tiff.length);
	typeAndData.set(type, 0);
	typeAndData.set(tiff, type.length);

	const chunk = new Uint8Array(4 + typeAndData.length + 4);
	const dv = new DataView(chunk.buffer);
	dv.setUint32(0, tiff.length, false); // length excludes type and CRC
	chunk.set(typeAndData, 4);
	dv.setUint32(4 + typeAndData.length, crc32(typeAndData), false);
	return chunk;
}

/**
 * Edit a PNG: run the lossless strip, then insert an eXIf chunk (raw TIFF, no
 * "Exif\0\0" prefix — the PNG eXIf spec stores the TIFF stream directly) right
 * after IHDR. IDAT and all rendering chunks are copied byte-for-byte.
 */
export function writePng(
	bytes: Uint8Array,
	fields: FieldEdit[],
	options: ResolvedCleanOptions,
): StripResult {
	const editFields: ImageEditFields = parseImageFields(fields);
	const orientation = getPngOrientation(loadTags(bytes));

	const stripped = stripPng(bytes, { keepTimestamps: options.keepTimestamps });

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

	const retained: RetainedEntry[] = [
		...stripped.retained,
		...imageEditRetained(editFields),
	];

	return {
		bytes: out,
		removed: stripped.removed,
		retained,
		warnings: stripped.warnings,
	};
}
