import { buildTiff } from "../exif-writer";
import type { Entry, RetainedEntry } from "../report";
import {
	type Chunk,
	embedExifChunk,
	parseWebp,
	type WebpStructure,
} from "./chunks";
import { getWebpOrientation, loadTags, readEntries } from "./read";

export interface StripResult {
	bytes: Uint8Array;
	removed: Entry[];
	retained: RetainedEntry[];
	warnings: string[];
}

export interface StripOptions {
	removeC2pa: boolean;
	keepTimestamps: boolean;
	/**
	 * Write a minimal EXIF chunk carrying only orientation when the source
	 * orientation is non-default. edit() disables this because it writes its
	 * own combined EXIF chunk carrying the edit fields plus orientation.
	 */
	orientationStub: boolean;
}

/**
 * Chunks kept verbatim by the allow-list. Everything not listed here is dropped.
 * VP8 /VP8L/VP8X/ANIM/ANMF/ALPH are image/structural payloads; ICCP is a
 * rendering colour profile we retain by policy. EXIF and XMP carry privacy
 * metadata and are dropped; a minimal EXIF orientation stub is appended when
 * the source orientation is non-default.
 */
const KEEP_CHUNKS = new Set([
	"VP8 ",
	"VP8L",
	"VP8X",
	"ANIM",
	"ANMF",
	"ALPH",
	"ICCP",
]);

// VP8X flags byte (payload byte 0), field order MSB->LSB: Rsv(2) I L E X A R.
// Verified against the official WebP RIFF container spec (VP8X "Flags"):
//   ICC = 0x20, Alpha = 0x10, EXIF = 0x08, XMP = 0x04, Animation = 0x02.
// After dropping the EXIF and XMP chunks their feature bits must be cleared or a
// decoder will look for chunks that no longer exist. The ICC bit stays as-is
// because the ICCP chunk is retained; the EXIF bit is re-set by embedExifChunk
// when an orientation stub is written.
const VP8X_FLAG_EXIF = 0x08;
const VP8X_FLAG_XMP = 0x04;

/**
 * Lossless, policy-driven strip. Rebuilds the file from the allow-listed chunks,
 * then applies the mandatory RIFF fixups: recompute the RIFF size field and
 * clear the VP8X EXIF/XMP feature-flag bits. Non-default orientation is kept via
 * a minimal EXIF chunk (raw TIFF) plus the VP8X EXIF flag. Output is a valid
 * WebP.
 */
export function stripWebp(
	bytes: Uint8Array,
	options: StripOptions,
): StripResult {
	const structure: WebpStructure = parseWebp(bytes);
	const tags = loadTags(bytes);
	const inventory = readEntries(bytes, structure, tags);
	const orientation = getWebpOrientation(tags);
	const needsOrientationStub =
		options.orientationStub && orientation !== undefined && orientation !== 1;

	const kept: Chunk[] = [];
	for (const chunk of structure.chunks) {
		if (KEEP_CHUNKS.has(chunk.fourcc)) {
			kept.push(chunk);
		}
	}

	// Assemble output: 12-byte RIFF/WEBP header (copied, size fixed below) then
	// each kept chunk's bytes verbatim (payload + any pad byte).
	let bodyLen = 0;
	for (const chunk of kept) {
		bodyLen += chunk.end - chunk.start;
	}
	const outLen = 12 + bodyLen;
	let out: Uint8Array = new Uint8Array(outLen);
	out.set(bytes.subarray(0, 12), 0);

	let pos = 12;
	let vp8xOutStart: number | undefined;
	for (const chunk of kept) {
		if (chunk.fourcc === "VP8X") {
			vp8xOutStart = pos;
		}
		out.set(bytes.subarray(chunk.start, chunk.end), pos);
		pos += chunk.end - chunk.start;
	}

	// Fixup 1: RIFF size field (bytes 4-7, little-endian) = fileLength - 8.
	const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
	dv.setUint32(4, outLen - 8, true);

	// Fixup 2: clear the VP8X EXIF and XMP feature-flag bits. The flags byte is
	// the first byte of the VP8X payload (8 bytes past the chunk's FourCC start).
	if (vp8xOutStart !== undefined) {
		const flagsOffset = vp8xOutStart + 8;
		const flags = out[flagsOffset] as number;
		out[flagsOffset] = flags & ~(VP8X_FLAG_EXIF | VP8X_FLAG_XMP);
	}

	if (needsOrientationStub) {
		out = embedExifChunk(out, buildTiff({}, orientation));
	}

	// Build receipt lists from the inventory. ICC (rendering) is retained;
	// non-default orientation is retained only when its stub was actually
	// written. Every privacy entry is removed.
	const removed: Entry[] = [];
	const retained: RetainedEntry[] = [];
	const warnings: string[] = [];

	for (const entry of inventory) {
		if (entry.key === "icc") {
			retained.push({ ...entry, retainReason: "rendering" });
		} else if (entry.key === "orientation") {
			if (needsOrientationStub) {
				retained.push({ ...entry, retainReason: "rendering" });
			} else {
				removed.push(entry);
			}
		} else {
			removed.push(entry);
		}
	}

	// keepTimestamps: this strip drops the entire EXIF chunk, so timestamps
	// cannot be preserved in v1. Say so instead of pretending.
	if (
		options.keepTimestamps &&
		removed.some((e) => e.key.startsWith("timestamp."))
	) {
		warnings.push("TIMESTAMPS_NOT_PRESERVED_IN_V1");
	}

	return { bytes: out, removed, retained, warnings };
}
