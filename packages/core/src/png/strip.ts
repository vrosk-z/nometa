import { CoreError } from "../errors";
import { buildTiff } from "../exif-writer";
import type { Entry, RetainedEntry } from "../report";
import {
	buildExifChunk,
	isCriticalChunk,
	type PngChunk,
	parsePng,
} from "./chunks";
import { getPngOrientation, loadTags, readEntries } from "./read";

export interface StripResult {
	bytes: Uint8Array;
	removed: Entry[];
	retained: RetainedEntry[];
	warnings: string[];
}

export interface StripOptions {
	keepTimestamps: boolean;
	/**
	 * Write a minimal eXIf orientation stub when the source orientation is
	 * non-default. edit() disables this because it writes its own combined
	 * EXIF chunk carrying the edit fields plus orientation.
	 */
	orientationStub: boolean;
}

/**
 * Ancillary (lowercase-first-letter) chunks that are kept for rendering or
 * structure. Everything else ancillary is dropped. All critical chunks (IHDR,
 * PLTE, IDAT, IEND, ...) are kept unconditionally by {@link isCriticalChunk}.
 *
 * tRNS is here deliberately: dropping it would change transparency, a visible
 * edit: never treat it as metadata.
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
	"sPLT", // suggested palette (rendering)
	// PNG 3rd-edition HDR / color-volume signaling: rendering, never privacy.
	"cICP", // coding-independent code points
	"mDCv", // mastering display color volume
	"cLLi", // content light level info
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
 * valid PNG. tRNS, rendering chunks (iCCP, gAMA, cICP, ...) and non-default
 * orientation (via a minimal eXIf stub) always survive.
 */
export function stripPng(
	bytes: Uint8Array,
	options: StripOptions,
): StripResult {
	const structure = parsePng(bytes);
	const tags = loadTags(bytes, structure);
	const inventory = readEntries(bytes, structure, tags);
	const orientation = getPngOrientation(tags);
	const needsOrientationStub =
		options.orientationStub && orientation !== undefined && orientation !== 1;
	const stub = needsOrientationStub
		? buildExifChunk(buildTiff({}, orientation))
		: undefined;

	const kept: PngChunk[] = [];
	for (const chunk of structure.chunks) {
		if (isKeepChunk(chunk.type)) {
			kept.push(chunk);
		}
		// Ancillary chunks not on the keep-list are simply omitted from the copy;
		// this catches every text/EXIF/time carrier, including "Raw profile type
		// exif" stored as a tEXt chunk.
	}
	if (stub && kept[0]?.type !== "IHDR") {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"PNG does not begin with its IHDR chunk before the orientation stub.",
		);
	}

	// Assemble output: 8-byte signature + kept chunks verbatim, with the
	// orientation stub inserted right after IHDR (before any image data).
	let outLen = 8 + (stub ? stub.length : 0);
	for (const chunk of kept) {
		outLen += chunk.end - chunk.start;
	}
	const out = new Uint8Array(outLen);
	out.set(bytes.subarray(0, 8), 0);
	let pos = 8;
	for (let i = 0; i < kept.length; i += 1) {
		const chunk = kept[i] as PngChunk;
		out.set(bytes.subarray(chunk.start, chunk.end), pos);
		pos += chunk.end - chunk.start;
		if (stub && i === 0) {
			out.set(stub, pos);
			pos += stub.length;
		}
	}

	// Build receipt lists from the inventory. Rendering metadata (ICC) that
	// physically survives is retained; non-default orientation is retained only
	// when the stub was actually written. Every privacy entry is removed.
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
