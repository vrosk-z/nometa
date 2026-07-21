import { CoreError } from "../errors";
import {
	buildTiff,
	type ImageEditFields,
	imageEditRetained,
	parseImageFields,
} from "../exif-writer";
import type { FieldEdit } from "../format";
import type { ResolvedCleanOptions, RetainedEntry } from "../report";
import { type Chunk, parseWebp } from "./chunks";
import { getWebpOrientation, loadTags } from "./read";
import { type StripResult, stripWebp } from "./strip";

const VP8X_FLAG_EXIF = 0x08;

/** Build a RIFF chunk: FourCC + 4-byte LE size + payload + pad-to-even byte. */
function buildChunk(fourcc: string, payload: Uint8Array): Uint8Array {
	const padded = payload.length + (payload.length % 2);
	const chunk = new Uint8Array(8 + padded);
	for (let i = 0; i < 4; i += 1) chunk[i] = fourcc.charCodeAt(i);
	new DataView(chunk.buffer).setUint32(4, payload.length, true);
	chunk.set(payload, 8);
	return chunk; // trailing pad byte (if any) is already zero
}

/** Read the canvas dimensions (width, height) from a VP8 or VP8L bitstream. */
function canvasSize(
	bytes: Uint8Array,
	chunk: Chunk,
): { width: number; height: number } {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (chunk.fourcc === "VP8 ") {
		// Lossy: 3-byte frame tag, 3-byte start code (0x9d 0x01 0x2a), then two
		// 16-bit LE fields whose low 14 bits are width and height.
		const base = chunk.payloadStart + 6;
		const width = dv.getUint16(base, true) & 0x3fff;
		const height = dv.getUint16(base + 2, true) & 0x3fff;
		return { width, height };
	}
	if (chunk.fourcc === "VP8L") {
		// Lossless: 1-byte signature (0x2f) then a 32-bit LE field packing
		// (width-1):14, (height-1):14, alpha:1, version:3.
		const bits = dv.getUint32(chunk.payloadStart + 1, true);
		const width = (bits & 0x3fff) + 1;
		const height = ((bits >> 14) & 0x3fff) + 1;
		return { width, height };
	}
	throw new CoreError(
		"INVALID_STRUCTURE",
		`Cannot derive canvas size from a ${chunk.fourcc} chunk.`,
	);
}

/** Build a 10-byte VP8X payload with the given flags and canvas dimensions. */
function buildVp8xPayload(
	flags: number,
	width: number,
	height: number,
): Uint8Array {
	const payload = new Uint8Array(10);
	payload[0] = flags;
	// bytes 1-3 reserved (0). Canvas dims are stored minus one, 24-bit LE.
	const w = width - 1;
	const h = height - 1;
	payload[4] = w & 0xff;
	payload[5] = (w >> 8) & 0xff;
	payload[6] = (w >> 16) & 0xff;
	payload[7] = h & 0xff;
	payload[8] = (h >> 8) & 0xff;
	payload[9] = (h >> 16) & 0xff;
	return payload;
}

/**
 * Edit a WebP: run the lossless strip, then append an EXIF chunk (raw TIFF
 * payload) and set the VP8X EXIF feature flag. When the source has no VP8X
 * (simple lossy/lossless files), a VP8X is created with the canvas dimensions
 * parsed from the VP8/VP8L bitstream and inserted right after the RIFF header.
 */
export function writeWebp(
	bytes: Uint8Array,
	fields: FieldEdit[],
	options: ResolvedCleanOptions,
): StripResult {
	const editFields: ImageEditFields = parseImageFields(fields);
	const orientation = getWebpOrientation(loadTags(bytes));

	const stripped = stripWebp(bytes, options);

	const tiff = buildTiff(editFields, orientation);
	const exifChunk = buildChunk("EXIF", tiff);

	const structure = parseWebp(stripped.bytes);
	const vp8x = structure.chunks.find((c) => c.fourcc === "VP8X");

	let out: Uint8Array;
	if (vp8x) {
		// Set the EXIF flag on the existing VP8X, then append the EXIF chunk.
		out = new Uint8Array(stripped.bytes.length + exifChunk.length);
		out.set(stripped.bytes, 0);
		out.set(exifChunk, stripped.bytes.length);
		const flagsOffset = vp8x.payloadStart;
		out[flagsOffset] = (out[flagsOffset] as number) | VP8X_FLAG_EXIF;
	} else {
		// No VP8X: create one from the primary bitstream's canvas size, insert it
		// right after the 12-byte RIFF header, then append the EXIF chunk.
		const primary = structure.chunks.find(
			(c) => c.fourcc === "VP8 " || c.fourcc === "VP8L",
		);
		if (!primary) {
			throw new CoreError(
				"INVALID_STRUCTURE",
				"WebP has neither a VP8 nor VP8L image chunk.",
			);
		}
		const { width, height } = canvasSize(stripped.bytes, primary);
		const vp8xChunk = buildChunk(
			"VP8X",
			buildVp8xPayload(VP8X_FLAG_EXIF, width, height),
		);

		out = new Uint8Array(
			stripped.bytes.length + vp8xChunk.length + exifChunk.length,
		);
		out.set(stripped.bytes.subarray(0, 12), 0); // RIFF/WEBP header
		let pos = 12;
		out.set(vp8xChunk, pos);
		pos += vp8xChunk.length;
		out.set(stripped.bytes.subarray(12), pos); // remaining original chunks
		pos += stripped.bytes.length - 12;
		out.set(exifChunk, pos);
	}

	// Fixup: RIFF size field (bytes 4-7, LE) = fileLength - 8.
	new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(
		4,
		out.length - 8,
		true,
	);

	// Orientation rides inside the written EXIF chunk now; re-add a clean
	// rendering entry (strip reported it removed because it drops EXIF wholesale).
	const retained: RetainedEntry[] = [...stripped.retained];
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
	const removed = stripped.removed.filter((e) => {
		if (
			orientation !== undefined &&
			orientation !== 1 &&
			e.key === "orientation"
		) {
			return false; // now preserved, not removed
		}
		return true;
	});
	retained.push(...imageEditRetained(editFields));

	return { bytes: out, removed, retained, warnings: stripped.warnings };
}
