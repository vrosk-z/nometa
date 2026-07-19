import { CoreError } from "../errors.js";
import { hasAsciiAt } from "../format.js";

/**
 * A single RIFF chunk, expressed as byte offsets into the source buffer.
 * `start` points at the 4-byte FourCC; `payloadStart..payloadEnd` is the
 * declared payload (`size` bytes, excluding any pad byte); `end` points just
 * past the chunk including the pad-to-even byte, i.e. at the next chunk's
 * FourCC. Concatenating `[start, end)` for a subset of chunks reproduces those
 * bytes verbatim (padding included).
 */
export interface Chunk {
	/** FourCC tag, e.g. "VP8 ", "VP8L", "VP8X", "EXIF", "XMP " (trailing space). */
	fourcc: string;
	start: number;
	end: number;
	payloadStart: number;
	payloadEnd: number;
	/** Declared payload length (the 4-byte LE size field); excludes padding. */
	size: number;
}

/**
 * Parsed WebP/RIFF structure. `riffSize` is the declared value of the RIFF
 * size field (bytes 4-7, little-endian); by spec it equals `fileLength - 8`.
 * `chunks` covers every chunk after the 12-byte RIFF/WEBP header, in order.
 */
export interface WebpStructure {
	chunks: Chunk[];
	riffSize: number;
}

const RIFF_HEADER_SIZE = 12;
const CHUNK_HEADER_SIZE = 8;

/** Read a 4-byte ASCII FourCC at `offset` (trailing spaces preserved). */
function readFourcc(bytes: Uint8Array, offset: number): string {
	return String.fromCharCode(
		bytes[offset] as number,
		bytes[offset + 1] as number,
		bytes[offset + 2] as number,
		bytes[offset + 3] as number,
	);
}

/**
 * Walk the RIFF chunk stream byte-exactly. Any structural defect throws a
 * {@link CoreError} with a machine code rather than a raw RangeError. This
 * never mutates the input.
 *
 * Validation:
 *  - "RIFF" magic at 0 and "WEBP" magic at 8, else INVALID_STRUCTURE.
 *  - The declared RIFF size field must equal `fileLength - 8`; a mismatch
 *    (padding, truncation, or a corrupted size field) throws INVALID_STRUCTURE.
 *  - A chunk header or payload that runs past EOF throws TRUNCATED_SEGMENT.
 */
export function parseWebp(bytes: Uint8Array): WebpStructure {
	const len = bytes.length;
	if (len < RIFF_HEADER_SIZE) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			`Not a WebP: file is ${len} bytes, shorter than the 12-byte RIFF header.`,
		);
	}
	if (!hasAsciiAt(bytes, 0, "RIFF")) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"Not a WebP: missing 'RIFF' magic at offset 0.",
		);
	}
	if (!hasAsciiAt(bytes, 8, "WEBP")) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"Not a WebP: missing 'WEBP' magic at offset 8.",
		);
	}

	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const riffSize = dv.getUint32(4, true);
	if (riffSize !== len - 8) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			`RIFF size field is ${riffSize}, but the file body is ${len - 8} bytes.`,
		);
	}

	const chunks: Chunk[] = [];
	let p = RIFF_HEADER_SIZE;
	while (p < len) {
		if (p + CHUNK_HEADER_SIZE > len) {
			throw new CoreError(
				"TRUNCATED_SEGMENT",
				`Chunk header at offset ${p} runs past EOF (${len}).`,
			);
		}
		const fourcc = readFourcc(bytes, p);
		const size = dv.getUint32(p + 4, true);
		const payloadStart = p + CHUNK_HEADER_SIZE;
		const payloadEnd = payloadStart + size;
		if (payloadEnd > len) {
			throw new CoreError(
				"TRUNCATED_SEGMENT",
				`Chunk '${fourcc}' at offset ${p} declares ${size} bytes, extending to ${payloadEnd} past EOF (${len}).`,
			);
		}
		// Chunks are padded to an even size; the pad byte is not part of `size`.
		const padded = size + (size % 2);
		const end = Math.min(payloadStart + padded, len);
		chunks.push({ fourcc, start: p, end, payloadStart, payloadEnd, size });
		p = end;
	}

	return { chunks, riffSize };
}
