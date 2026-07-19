import { CoreError } from "../errors.js";
import { startsWithBytes } from "../format.js";

/**
 * One PNG chunk as a half-open byte range `[start, end)` into the source buffer.
 * `start` points at the 4-byte length field; `dataStart..dataEnd` is the chunk
 * payload (between the 4-byte type and the 4-byte CRC); `end` is just past the
 * CRC. Chunks tile the file contiguously after the 8-byte signature, so
 * concatenating any subset reproduces those exact bytes — CRCs included, which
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

/** True when a chunk type is critical (first letter uppercase => bit 5 clear). */
export function isCriticalChunk(type: string): boolean {
	const first = type.charCodeAt(0);
	return (first & 0x20) === 0;
}

/**
 * Walk the PNG chunk stream byte-exactly. Any structural defect throws a typed
 * {@link CoreError} rather than leaking a RangeError. Never inspects chunk
 * content — that is ExifReader's and the entry reader's job.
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
		chunks.push({ type, start: p, end, dataStart, dataEnd, length });
		p = end;
		if (type === "IEND") {
			break;
		}
	}

	if (chunks.length === 0 || chunks[0]?.type !== "IHDR") {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"PNG does not begin with an IHDR chunk.",
		);
	}

	return { chunks };
}
