import { CoreError } from "../errors";
import { hasAsciiAt } from "../format";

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

/** VP8X flags byte: EXIF flag bit (payload byte 0, bit 3). */
export const VP8X_FLAG_EXIF = 0x08;
/** VP8X flags byte: XMP flag bit (payload byte 0, bit 2). */
export const VP8X_FLAG_XMP = 0x04;

/**
 * Chunks kept verbatim by the allow-list. Everything not listed here is
 * dropped by strip unless it is a C2PA provenance chunk that the caller chose
 * to keep. VP8 /VP8L/VP8X/ANIM/ANMF/ALPH are image/structural payloads; ICCP is
 * a rendering colour profile retained by policy. EXIF and XMP are metadata
 * carriers rebuilt/dropped by policy.
 */
export const KEEP_CHUNKS = new Set([
	"VP8 ",
	"VP8L",
	"VP8X",
	"ANIM",
	"ANMF",
	"ALPH",
	"ICCP",
]);

function hasJumbfMarker(
	bytes: Uint8Array,
	offset: number,
	end: number,
): boolean {
	if (offset + 4 > end) {
		return false;
	}
	return hasAsciiAt(bytes, offset, "jumb") || hasAsciiAt(bytes, offset, "JUMB");
}

/**
 * True for WebP provenance chunks: the explicit C2PA/JUMBF FourCC conventions
 * ("C2PA", "JUMB") or a payload beginning with a JUMBF superbox marker. The
 * JUMBF marker may sit at payload offset 0 or after a 4-byte box length.
 */
export function isC2paChunk(bytes: Uint8Array, chunk: Chunk): boolean {
	const fourcc = chunk.fourcc.toUpperCase();
	if (fourcc === "C2PA" || fourcc === "JUMB") {
		return true;
	}
	return (
		hasJumbfMarker(bytes, chunk.payloadStart, chunk.payloadEnd) ||
		hasJumbfMarker(bytes, chunk.payloadStart + 4, chunk.payloadEnd)
	);
}

/** Build a RIFF chunk: FourCC + 4-byte LE size + payload + pad-to-even byte. */
export function buildChunk(fourcc: string, payload: Uint8Array): Uint8Array {
	if (fourcc.length !== 4) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			`WebP chunk FourCC must be 4 bytes, got "${fourcc}".`,
		);
	}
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
	const payloadLength = chunk.payloadEnd - chunk.payloadStart;
	if (chunk.fourcc === "VP8 ") {
		if (payloadLength < 10) {
			throw new CoreError(
				"INVALID_STRUCTURE",
				`VP8 chunk payload is ${payloadLength} bytes, too short for its frame header.`,
			);
		}
		// Lossy: 3-byte frame tag, 3-byte start code (0x9d 0x01 0x2a), then two
		// 16-bit LE fields whose low 14 bits are width and height.
		const base = chunk.payloadStart + 6;
		const width = dv.getUint16(base, true) & 0x3fff;
		const height = dv.getUint16(base + 2, true) & 0x3fff;
		return { width, height };
	}
	if (chunk.fourcc === "VP8L") {
		if (payloadLength < 5) {
			throw new CoreError(
				"INVALID_STRUCTURE",
				`VP8L chunk payload is ${payloadLength} bytes, too short for its header.`,
			);
		}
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
 * Append EXIF and/or XMP chunks to a valid stripped WebP and set the matching
 * VP8X feature flags. If the file has no VP8X (simple lossy/lossless), a VP8X
 * is created from the primary bitstream's canvas size and inserted right after
 * the 12-byte RIFF header. Fixes the RIFF size field for the new length.
 */
export function embedExifAndXmpChunks(
	bytes: Uint8Array,
	tiff: Uint8Array | undefined,
	xmp: Uint8Array | undefined,
): Uint8Array {
	const appended: Uint8Array[] = [];
	let flags = 0;
	if (tiff) {
		appended.push(buildChunk("EXIF", tiff));
		flags |= VP8X_FLAG_EXIF;
	}
	if (xmp) {
		appended.push(buildChunk("XMP ", xmp));
		flags |= VP8X_FLAG_XMP;
	}
	if (appended.length === 0) {
		return bytes;
	}
	const appendLength = appended.reduce((sum, c) => sum + c.length, 0);
	const structure = parseWebp(bytes);
	const vp8x = structure.chunks.find((c) => c.fourcc === "VP8X");

	let out: Uint8Array;
	if (vp8x) {
		out = new Uint8Array(bytes.length + appendLength);
		out.set(bytes, 0);
		let pos = bytes.length;
		for (const chunk of appended) {
			out.set(chunk, pos);
			pos += chunk.length;
		}
		out[vp8x.payloadStart] = (out[vp8x.payloadStart] as number) | flags;
	} else {
		const primary = structure.chunks.find(
			(c) => c.fourcc === "VP8 " || c.fourcc === "VP8L",
		);
		if (!primary) {
			throw new CoreError(
				"INVALID_STRUCTURE",
				"WebP has neither a VP8 nor VP8L image chunk.",
			);
		}
		const { width, height } = canvasSize(bytes, primary);
		const vp8xChunk = buildChunk(
			"VP8X",
			buildVp8xPayload(flags, width, height),
		);
		out = new Uint8Array(bytes.length + vp8xChunk.length + appendLength);
		out.set(bytes.subarray(0, 12), 0); // RIFF/WEBP header
		let pos = 12;
		out.set(vp8xChunk, pos);
		pos += vp8xChunk.length;
		out.set(bytes.subarray(12), pos); // remaining original chunks
		pos += bytes.length - 12;
		for (const chunk of appended) {
			out.set(chunk, pos);
			pos += chunk.length;
		}
	}

	new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(
		4,
		out.length - 8,
		true,
	);
	return out;
}

export function embedExifChunk(
	bytes: Uint8Array,
	tiff: Uint8Array,
): Uint8Array {
	return embedExifAndXmpChunks(bytes, tiff, undefined);
}
