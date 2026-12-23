import { CoreError } from "../errors";

/**
 * A single JPEG marker segment, expressed as a half-open byte range
 * `[start, end)` into the source buffer. Segments tile the header region
 * contiguously (each segment's `start` equals the previous one's `end`), so
 * concatenating any subset reproduces those exact bytes with no gaps.
 *
 * `start` points at the first `0xFF` of the marker's fill run, not necessarily
 * at the marker code byte. `dataStart..dataEnd` is the payload after the 2-byte
 * length field (empty for standalone markers like SOI).
 */
export interface Segment {
	/** Marker code byte, e.g. 0xE1 for APP1, 0xFE for COM. */
	marker: number;
	/** Human/debug name, e.g. "APP1", "COM", "DQT", "SOF0", "SOI". */
	name: string;
	start: number;
	end: number;
	hasLength: boolean;
	dataStart: number;
	dataEnd: number;
}

/**
 * Parsed JPEG structure. `segments` covers SOI through the last header segment
 * before SOS. `scanStart..scanEnd` is the preserved scan region (SOS marker,
 * its header, entropy-coded scan data, inter-scan segments, and the terminating
 * EOI when present). `trailingStart..bytes.length` is anything appended after
 * that EOI; it is parsed separately so clean can remove it and report it.
 */
export interface JpegStructure {
	segments: Segment[];
	scanStart: number;
	scanEnd: number;
	/** True when a real EOI terminates the scan region. */
	hasEoi: boolean;
	/** Byte offset immediately after the terminating EOI, or EOF without one. */
	trailingStart: number;
	/** Marker-like segments found after EOI (absolute offsets). */
	trailingSegments: Segment[];
	/** Unparseable trailing bytes after any trailing segments, if present. */
	trailingResidue: { start: number; end: number } | null;
}

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const TEM = 0x01;

function markerName(code: number): string {
	if (code >= 0xe0 && code <= 0xef) {
		return `APP${code - 0xe0}`;
	}
	if (code >= 0xd0 && code <= 0xd7) {
		return `RST${code - 0xd0}`;
	}
	if (code >= 0xc0 && code <= 0xcf) {
		// C4 = DHT, C8 = JPG, CC = DAC; the rest are SOFn.
		if (code === 0xc4) return "DHT";
		if (code === 0xc8) return "JPG";
		if (code === 0xcc) return "DAC";
		return `SOF${code - 0xc0}`;
	}
	switch (code) {
		case SOI:
			return "SOI";
		case EOI:
			return "EOI";
		case SOS:
			return "SOS";
		case 0xdb:
			return "DQT";
		case 0xdc:
			return "DNL";
		case 0xdd:
			return "DRI";
		case 0xde:
			return "DHP";
		case 0xdf:
			return "EXP";
		case 0xfe:
			return "COM";
		case TEM:
			return "TEM";
		default:
			return `MARKER_${code.toString(16).toUpperCase().padStart(2, "0")}`;
	}
}

/** Markers that carry no length field and no payload. */
function isStandalone(code: number): boolean {
	return code === TEM || (code >= 0xd0 && code <= 0xd7);
}

const EOI_CODE = 0xd9;
const SOI_CODE = 0xd8;
const SOS_CODE = 0xda;

/**
 * Skip a length-bearing marker segment after its code byte was consumed.
 * `pos` points at the 2-byte length field. Returns the end offset, or null on
 * truncation/invalid length.
 */
function skipMarkerSegment(bytes: Uint8Array, pos: number): number | null {
	if (pos + 2 > bytes.length) {
		return null;
	}
	const segLen = ((bytes[pos] as number) << 8) | (bytes[pos + 1] as number);
	if (segLen < 2) {
		return null;
	}
	const end = pos + segLen;
	return end > bytes.length ? null : end;
}

/**
 * Walk marker-aware from the first SOS and return the offset just after the
 * first real EOI, or null when none is present. Entropy data skips FF00
 * stuffing and RST markers; length-bearing markers (including further SOS
 * scans and DHT/DQT between scans) have their payload skipped, so FF D9 bytes
 * inside a segment payload are never mistaken for EOI.
 */
export function findScanEoiEnd(bytes: Uint8Array, from: number): number | null {
	let pos = from;
	let inScan = false;
	while (pos < bytes.length) {
		let code: number;
		if (inScan) {
			const ff = bytes.indexOf(0xff, pos);
			if (ff === -1) {
				return null;
			}
			let p = ff;
			while (p < bytes.length && bytes[p] === 0xff) {
				p += 1;
			}
			if (p >= bytes.length) {
				return null;
			}
			code = bytes[p] as number;
			pos = p + 1;
			if (code === 0x00 || (code >= 0xd0 && code <= 0xd7)) {
				continue;
			}
		} else {
			if (bytes[pos] !== 0xff) {
				return null;
			}
			let p = pos;
			while (p < bytes.length && bytes[p] === 0xff) {
				p += 1;
			}
			if (p >= bytes.length) {
				return null;
			}
			code = bytes[p] as number;
			pos = p + 1;
			if (code === 0x00 || isStandalone(code)) {
				continue;
			}
		}

		if (code === EOI_CODE) {
			return pos;
		}
		if (isStandalone(code)) {
			continue;
		}
		const next = skipMarkerSegment(bytes, pos);
		if (next === null) {
			return null;
		}
		pos = next;
		inScan = code === SOS_CODE;
	}
	return null;
}

/** Marker-name helper shared with trailing parsing. */
function pushSegment(
	segments: Segment[],
	runStart: number,
	codeIndex: number,
	code: number,
	hasLength: boolean,
	end: number,
): void {
	segments.push({
		marker: code,
		name: markerName(code),
		start: runStart,
		end,
		hasLength,
		dataStart: hasLength ? codeIndex + 3 : end,
		dataEnd: end,
	});
}

/**
 * Parse marker-like segments appended after the image's EOI. Invalid or
 * non-marker bytes simply become the trailing residue; this never throws.
 */
function parseTrailing(
	bytes: Uint8Array,
	start: number,
): {
	segments: Segment[];
	residue: { start: number; end: number } | null;
} {
	const len = bytes.length;
	const segments: Segment[] = [];
	let p = start;
	while (p < len) {
		if (bytes[p] !== 0xff) {
			break;
		}
		const runStart = p;
		let q = runStart;
		while (q < len && bytes[q] === 0xff) {
			q += 1;
		}
		if (q >= len) {
			break;
		}
		const code = bytes[q] as number;
		if (code === 0x00) {
			break;
		}
		if (code === SOI_CODE || code === EOI_CODE || isStandalone(code)) {
			const end = q + 1;
			pushSegment(segments, runStart, q, code, false, end);
			p = end;
			continue;
		}
		const end = skipMarkerSegment(bytes, q + 1);
		if (end === null) {
			break;
		}
		pushSegment(segments, runStart, q, code, true, end);
		p = end;
		if (code === SOS_CODE) {
			// Entropy-coded data follows a trailing SOS; stop segment walking.
			break;
		}
	}
	return {
		segments,
		residue: p < len ? { start: p, end: len } : null,
	};
}

/**
 * True for a metadata-free standard JFIF APP0 segment: exactly the 14-byte
 * `JFIF\0` header with no embedded thumbnail or extra payload.
 */
export function isPlainJfifApp0(
	bytes: Uint8Array,
	seg: { dataStart: number; dataEnd: number },
): boolean {
	const payloadLength = seg.dataEnd - seg.dataStart;
	if (payloadLength !== 14) {
		return false;
	}
	if (!payloadStartsWith(bytes, seg, "JFIF\0")) {
		return false;
	}
	return bytes[seg.dataStart + 12] === 0 && bytes[seg.dataStart + 13] === 0;
}

/**
 * Walk the JPEG marker stream byte-exactly. Never touches scan data. Any
 * structural defect throws a {@link CoreError} with a machine code rather than
 * a raw RangeError.
 */
export function parseJpeg(bytes: Uint8Array): JpegStructure {
	const len = bytes.length;
	if (len < 2 || bytes[0] !== 0xff || bytes[1] !== SOI) {
		throw new CoreError("NO_SOI", "Not a JPEG: missing SOI marker (FF D8).");
	}

	const segments: Segment[] = [
		{
			marker: SOI,
			name: "SOI",
			start: 0,
			end: 2,
			hasLength: false,
			dataStart: 2,
			dataEnd: 2,
		},
	];

	let p = 2;
	while (p < len) {
		const runStart = p;
		if (bytes[runStart] !== 0xff) {
			throw new CoreError(
				"MALFORMED_INPUT",
				`Expected a marker (0xFF) at offset ${runStart}, found 0x${(bytes[runStart] ?? 0).toString(16)}.`,
			);
		}
		// Skip fill bytes: a marker is an 0xFF run followed by the code byte.
		let q = runStart;
		while (q < len && bytes[q] === 0xff) {
			q += 1;
		}
		if (q >= len) {
			throw new CoreError(
				"UNEXPECTED_EOF",
				"File ended inside a marker's fill bytes.",
			);
		}
		const code = bytes[q] as number;

		if (code === SOS || code === EOI) {
			if (code === EOI) {
				const eoiEnd = q + 1;
				const trailing = parseTrailing(bytes, eoiEnd);
				return {
					segments,
					scanStart: runStart,
					scanEnd: eoiEnd,
					hasEoi: true,
					trailingStart: eoiEnd,
					trailingSegments: trailing.segments,
					trailingResidue: trailing.residue,
				};
			}
			const eoiEnd = findScanEoiEnd(bytes, runStart);
			const scanEnd = eoiEnd ?? len;
			const trailing = parseTrailing(bytes, scanEnd);
			return {
				segments,
				scanStart: runStart,
				scanEnd,
				hasEoi: eoiEnd !== null,
				trailingStart: scanEnd,
				trailingSegments: eoiEnd === null ? [] : trailing.segments,
				trailingResidue: eoiEnd === null ? null : trailing.residue,
			};
		}

		if (isStandalone(code)) {
			const end = q + 1;
			segments.push({
				marker: code,
				name: markerName(code),
				start: runStart,
				end,
				hasLength: false,
				dataStart: end,
				dataEnd: end,
			});
			p = end;
			continue;
		}

		// Length-bearing segment: 2-byte big-endian length follows the code and
		// includes those 2 bytes.
		if (q + 2 >= len) {
			throw new CoreError(
				"TRUNCATED_SEGMENT",
				`Segment ${markerName(code)} at offset ${runStart} has no room for a length field.`,
			);
		}
		const segLen = ((bytes[q + 1] as number) << 8) | (bytes[q + 2] as number);
		if (segLen < 2) {
			throw new CoreError(
				"INVALID_SEGMENT_LENGTH",
				`Segment ${markerName(code)} at offset ${runStart} declares length ${segLen} (< 2).`,
			);
		}
		const segEnd = q + 1 + segLen;
		if (segEnd > len) {
			throw new CoreError(
				"TRUNCATED_SEGMENT",
				`Segment ${markerName(code)} at offset ${runStart} extends to ${segEnd}, past EOF (${len}).`,
			);
		}
		segments.push({
			marker: code,
			name: markerName(code),
			start: runStart,
			end: segEnd,
			hasLength: true,
			dataStart: q + 3,
			dataEnd: segEnd,
		});
		p = segEnd;
	}

	throw new CoreError(
		"UNEXPECTED_EOF",
		"Reached end of file without an SOS or EOI marker.",
	);
}

/** ASCII prefix test on a segment's payload (used to classify APPn flavors). */
export function payloadStartsWith(
	bytes: Uint8Array,
	payload: { dataStart: number; dataEnd: number },
	signature: string,
): boolean {
	if (payload.dataEnd - payload.dataStart < signature.length) {
		return false;
	}
	for (let i = 0; i < signature.length; i += 1) {
		if (bytes[payload.dataStart + i] !== signature.charCodeAt(i)) {
			return false;
		}
	}
	return true;
}
