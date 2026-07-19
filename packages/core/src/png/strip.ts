import type { Entry, RetainedEntry } from "../report.js";
import { isCriticalChunk, type PngChunk, parsePng } from "./chunks.js";
import { readEntries } from "./read.js";

export interface StripResult {
	bytes: Uint8Array;
	removed: Entry[];
	retained: RetainedEntry[];
	warnings: string[];
}

export interface StripOptions {
	keepTimestamps: boolean;
}

/**
 * Ancillary (lowercase-first-letter) chunks that are kept for rendering or
 * structure. Everything else ancillary is dropped. All critical chunks (IHDR,
 * PLTE, IDAT, IEND, ...) are kept unconditionally by {@link isKeepChunk}.
 *
 * tRNS is here deliberately: dropping it would change transparency, a visible
 * edit — never treat it as metadata.
 */
const KEEP_ANCILLARY = new Set([
	"tRNS", // transparency (visible)
	"iCCP", // ICC color profile (rendering)
	"pHYs", // pixel dimensions (rendering)
	"bKGD", // background color (rendering)
	"sBIT", // significant bits (rendering)
	"gAMA", // gamma (rendering)
	"cHRM", // chromaticities (rendering)
	"sRGB", // standard RGB intent (rendering)
	// APNG animation chunks are ancillary by casing but are image CONTENT:
	// dropping them silently turns an animated PNG into its first frame.
	"acTL", // animation control
	"fcTL", // frame control
	"fdAT", // frame data
]);

function isKeepChunk(type: string): boolean {
	if (isCriticalChunk(type)) {
		return true;
	}
	return KEEP_ANCILLARY.has(type);
}

/**
 * Lossless, policy-driven strip. Copies kept chunks byte-for-byte (CRCs stay
 * valid, no recompute) and drops metadata-bearing ancillary chunks. Output is a
 * valid PNG. tRNS and rendering chunks (iCCP, gAMA, ...) always survive.
 */
export function stripPng(
	bytes: Uint8Array,
	options: StripOptions,
): StripResult {
	const structure = parsePng(bytes);
	const inventory = readEntries(bytes, structure);

	const kept: PngChunk[] = [];
	for (const chunk of structure.chunks) {
		if (isKeepChunk(chunk.type)) {
			kept.push(chunk);
		}
		// Ancillary chunks not on the keep-list are simply omitted from the copy;
		// this catches every text/EXIF/time carrier, including "Raw profile type
		// exif" stored as a tEXt chunk.
	}

	// Assemble output: 8-byte signature + kept chunks verbatim.
	let outLen = 8;
	for (const chunk of kept) {
		outLen += chunk.end - chunk.start;
	}
	const out = new Uint8Array(outLen);
	out.set(bytes.subarray(0, 8), 0);
	let pos = 8;
	for (const chunk of kept) {
		out.set(bytes.subarray(chunk.start, chunk.end), pos);
		pos += chunk.end - chunk.start;
	}

	// Build receipt lists from the inventory. Rendering metadata (ICC) that
	// physically survives is retained; every privacy entry is removed.
	const removed: Entry[] = [];
	const retained: RetainedEntry[] = [];
	const warnings: string[] = [];

	for (const entry of inventory) {
		if (entry.key === "icc") {
			retained.push({ ...entry, retainReason: "rendering" });
		} else {
			removed.push(entry);
		}
	}

	// keepTimestamps: this strip drops tIME and all EXIF/text timestamps
	// wholesale, so timestamps cannot be preserved in v1. Say so.
	if (
		options.keepTimestamps &&
		removed.some((e) => e.key.startsWith("timestamp."))
	) {
		warnings.push("TIMESTAMPS_NOT_PRESERVED_IN_V1");
	}

	return { bytes: out, removed, retained, warnings };
}
