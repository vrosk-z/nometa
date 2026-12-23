import { CoreError } from "../errors";
import { startsWithBytes } from "../format";

/**
 * One PNG chunk as a half-open byte range `[start, end)` into the source buffer.
 * `start` points at the 4-byte length field; `dataStart..dataEnd` is the chunk
 * payload (between the 4-byte type and the 4-byte CRC); `end` is just past the
 * CRC. Chunks tile the file contiguously after the 8-byte signature, so
 * concatenating any subset reproduces those exact bytes: CRCs included, which
 * is why a keep-list copy never needs to recompute them.
 */
export interface PngChunk {
	/** 4-char ASCII type, e.g. "IHDR", "tEXt", "eXIf". */
	type: string;
	start: number;
	end: number;
	dataStart: number;
	dataEnd: number;
	length: number;
}

export interface PngStructure {
	chunks: PngChunk[];
}

/** 8-byte PNG signature: \x89 P N G \r \n \x1a \n. */
export const PNG_SIGNATURE = [
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
] as const;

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

export function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const b of bytes) {
		crc = (CRC_TABLE[(crc ^ b) & 0xff] as number) ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/** Build a complete PNG chunk: length + 4-byte type + data + CRC-32. */
export function buildChunk(type: string, data: Uint8Array): Uint8Array {
	if (type.length !== 4) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			`PNG chunk type must be 4 bytes, got "${type}".`,
		);
	}
	const typeBytes = Uint8Array.from([
		type.charCodeAt(0),
		type.charCodeAt(1),
		type.charCodeAt(2),
		type.charCodeAt(3),
	]);
	const typeAndData = new Uint8Array(4 + data.length);
	typeAndData.set(typeBytes, 0);
	typeAndData.set(data, 4);

	const chunk = new Uint8Array(4 + typeAndData.length + 4);
	new DataView(chunk.buffer).setUint32(0, data.length, false);
	chunk.set(typeAndData, 4);
	new DataView(chunk.buffer).setUint32(
		4 + typeAndData.length,
		crc32(typeAndData),
		false,
	);
	return chunk;
}

/** Build a complete eXIf chunk wrapping a raw TIFF stream (no "Exif\0\0"). */
export function buildExifChunk(tiff: Uint8Array): Uint8Array {
	return buildChunk("eXIf", tiff);
}

/** True when a chunk type is critical (first letter uppercase => bit 5 clear). */
export function isCriticalChunk(type: string): boolean {
	const first = type.charCodeAt(0);
	return (first & 0x20) === 0;
}

/**
 * Walk the PNG chunk stream byte-exactly. Any structural defect throws a typed
 * {@link CoreError} rather than leaking a RangeError: chunk bounds, CRC-32 of
 * type+data, a final empty IEND chunk, and no trailing bytes after IEND. Never
 * inspects chunk content beyond framing: that is ExifReader's and the entry
 * reader's job.
 */
export function parsePng(bytes: Uint8Array): PngStructure {
	if (!startsWithBytes(bytes, PNG_SIGNATURE)) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"Not a PNG: missing the 8-byte signature.",
		);
	}

	const len = bytes.length;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const chunks: PngChunk[] = [];
	let sawIend = false;

	let p = 8;
	while (p < len) {
		if (p + 8 > len) {
			throw new CoreError(
				"TRUNCATED_SEGMENT",
				`Chunk header at offset ${p} runs past EOF (${len}).`,
			);
		}
		const length = view.getUint32(p, false);
		const type = String.fromCharCode(
			bytes[p + 4] as number,
			bytes[p + 5] as number,
			bytes[p + 6] as number,
			bytes[p + 7] as number,
		);
		const dataStart = p + 8;
		const dataEnd = dataStart + length;
		const end = dataEnd + 4; // + CRC
		if (end > len) {
			throw new CoreError(
				"TRUNCATED_SEGMENT",
				`Chunk ${type} at offset ${p} declares ${length} data bytes, extending to ${end}, past EOF (${len}).`,
			);
		}
		const storedCrc = view.getUint32(dataEnd, false);
		const expectedCrc = crc32(bytes.subarray(p + 4, dataEnd));
		if (storedCrc !== expectedCrc) {
			throw new CoreError(
				"INVALID_STRUCTURE",
				`Chunk ${type} at offset ${p} has CRC 0x${storedCrc.toString(16).padStart(8, "0")}, expected 0x${expectedCrc.toString(16).padStart(8, "0")}.`,
			);
		}
		if (type === "IEND" && length !== 0) {
			throw new CoreError(
				"INVALID_STRUCTURE",
				`IEND chunk at offset ${p} must be empty, got ${length} bytes.`,
			);
		}
		chunks.push({ type, start: p, end, dataStart, dataEnd, length });
		p = end;
		if (type === "IEND") {
			sawIend = true;
			break;
		}
	}

	if (chunks.length === 0 || chunks[0]?.type !== "IHDR") {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"PNG does not begin with an IHDR chunk.",
		);
	}
	if (!sawIend) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"PNG is missing its final IEND chunk.",
		);
	}
	if (p !== len) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			`PNG has ${len - p} trailing byte(s) after IEND at offset ${p}.`,
		);
	}

	return { chunks };
}
