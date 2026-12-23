import { CoreError } from "../errors";
import type { Entry, RetainedEntry } from "../report";
import { getOrientation, loadTags, readEntries } from "./read";
import {
	isPlainJfifApp0,
	parseJpeg,
	payloadStartsWith,
	type Segment,
} from "./segments";

export interface StripResult {
	bytes: Uint8Array;
	removed: Entry[];
	retained: RetainedEntry[];
	warnings: string[];
}

export interface StripOptions {
	removeC2pa: boolean;
	keepTimestamps: boolean;
}

/**
 * Build a minimal APP1 EXIF segment carrying only the Orientation tag (0x0112).
 * Hand-built little-endian TIFF: header + one IFD with a single SHORT entry.
 * Keeps photos visually upright after all other EXIF is stripped, without
 * re-introducing any privacy data.
 *
 * Layout after the "Exif\0\0" identifier:
 *   TIFF header (8):  "II" 0x2A00  IFD0-offset=0x00000008
 *   IFD0:             count=1 (2)
 *                     entry: tag=0x0112 type=3(SHORT) count=1 value=orient (12)
 *                     next-IFD offset=0 (4)
 */
function buildOrientationApp1(orientation: number): Uint8Array {
	const identifier = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"
	const tiff = new Uint8Array(8 + 2 + 12 + 4);
	const dv = new DataView(tiff.buffer);
	tiff[0] = 0x49; // 'I'
	tiff[1] = 0x49; // 'I' (little-endian)
	dv.setUint16(2, 0x002a, true); // TIFF magic 42
	dv.setUint32(4, 8, true); // offset to IFD0
	dv.setUint16(8, 1, true); // IFD0 entry count
	dv.setUint16(10, 0x0112, true); // tag: Orientation
	dv.setUint16(12, 3, true); // type: SHORT
	dv.setUint32(14, 1, true); // count
	dv.setUint16(18, orientation, true); // value (SHORT in the 4-byte value slot)
	dv.setUint16(20, 0, true); // pad remaining 2 value bytes
	dv.setUint32(22, 0, true); // next-IFD offset: none

	const payload = new Uint8Array(identifier.length + tiff.length);
	payload.set(identifier, 0);
	payload.set(tiff, identifier.length);

	const segLen = payload.length + 2; // length field includes its own 2 bytes
	const seg = new Uint8Array(4 + payload.length);
	seg[0] = 0xff;
	seg[1] = 0xe1;
	seg[2] = (segLen >> 8) & 0xff;
	seg[3] = segLen & 0xff;
	seg.set(payload, 4);
	return seg;
}

type Disposition = { action: "keep" } | { action: "remove" };

function classifySegment(
	bytes: Uint8Array,
	seg: Segment,
	options: StripOptions,
): Disposition {
	const m = seg.marker;

	// Structural leaders and everything non-APPn/non-COM: keep verbatim.
	if (m === 0xd8) return { action: "keep" }; // SOI
	if (m === 0xe0) {
		// Only the metadata-free standard JFIF header is structural. JFXX
		// thumbnails and non-standard/unknown APP0 payloads carry data and go.
		return isPlainJfifApp0(bytes, seg)
			? { action: "keep" }
			: { action: "remove" };
	}

	if (m === 0xe1) {
		// EXIF and XMP both carry privacy data -> remove. Orientation is
		// re-inserted separately as a minimal stub.
		return { action: "remove" };
	}

	if (m === 0xe2) {
		// ICC and MPF index are rendering/structural; keep. Other APP2 -> remove.
		if (payloadStartsWith(bytes, seg, "ICC_PROFILE\0"))
			return { action: "keep" };
		if (payloadStartsWith(bytes, seg, "MPF\0")) return { action: "keep" };
		return { action: "remove" };
	}

	if (m === 0xeb && payloadStartsWith(bytes, seg, "JP")) {
		// APP11 JUMBF/C2PA provenance: kept unless explicitly removed.
		return options.removeC2pa ? { action: "remove" } : { action: "keep" };
	}

	if (m === 0xed && payloadStartsWith(bytes, seg, "Photoshop 3.0\0")) {
		return { action: "remove" }; // IPTC/Photoshop
	}

	if (m === 0xfe) return { action: "remove" }; // COM comment

	if (m >= 0xe0 && m <= 0xef) return { action: "remove" }; // unknown APPn

	return { action: "keep" }; // DQT, SOFn, DHT, DRI, ...
}

/**
 * Lossless, policy-driven strip. Rebuilds the header from kept segments,
 * inserts an orientation stub when the original orientation is non-default, and
 * copies the scan tail (SOS onward) byte-for-byte. Output is a valid JPEG.
 */
export function stripJpeg(
	bytes: Uint8Array,
	options: StripOptions,
): StripResult {
	const structure = parseJpeg(bytes);
	const tags = loadTags(bytes);
	let inventory: Entry[];
	try {
		inventory = readEntries(bytes, structure, tags);
	} catch (err) {
		if (err instanceof CoreError) {
			throw err;
		}
		const detail = err instanceof Error ? err.message : String(err);
		throw new CoreError(
			"MALFORMED_INPUT",
			`Failed to decode JPEG metadata: ${detail}`,
		);
	}

	const orientation = getOrientation(tags);
	const needsOrientationStub = orientation !== undefined && orientation !== 1;

	const keptSegments = structure.segments.filter(
		(seg) => classifySegment(bytes, seg, options).action === "keep",
	);

	// Canonical position for the orientation stub: after the leading SOI and any
	// APP0 (JFIF), before the first image/structural segment.
	let insertAt = 0;
	while (
		insertAt < keptSegments.length &&
		(keptSegments[insertAt]?.marker === 0xd8 ||
			keptSegments[insertAt]?.marker === 0xe0)
	) {
		insertAt += 1;
	}

	const stub = needsOrientationStub
		? buildOrientationApp1(orientation as number)
		: undefined;

	// Assemble output: kept header segments (+ stub) then the preserved scan
	// region through EOI (or EOF when the input has no EOI). Trailing bytes
	// after EOI are never copied.
	let outLen = stub ? stub.length : 0;
	for (const seg of keptSegments) {
		outLen += seg.end - seg.start;
	}
	outLen += structure.scanEnd - structure.scanStart;

	const out = new Uint8Array(outLen);
	let pos = 0;
	for (let i = 0; i < keptSegments.length; i += 1) {
		if (stub && i === insertAt) {
			out.set(stub, pos);
			pos += stub.length;
		}
		const seg = keptSegments[i] as Segment;
		out.set(bytes.subarray(seg.start, seg.end), pos);
		pos += seg.end - seg.start;
	}
	if (stub && insertAt === keptSegments.length) {
		out.set(stub, pos);
		pos += stub.length;
	}
	out.set(bytes.subarray(structure.scanStart, structure.scanEnd), pos);

	// Build receipt lists from the inventory. Rendering (ICC, orientation) and
	// kept provenance (C2PA) are retained with reasons; everything else removed.
	const removed: Entry[] = [];
	const retained: RetainedEntry[] = [];
	const warnings: string[] = [];

	for (const entry of inventory) {
		if (entry.id.startsWith("trailing.") || entry.id.startsWith("thumbnail.")) {
			// Appended post-EOI data and JFXX/embedded-thumbnail metadata are
			// always dropped by strip, even when their keys look rendering-ish.
			removed.push(entry);
		} else if (entry.key === "icc") {
			retained.push({ ...entry, retainReason: "rendering" });
		} else if (entry.key === "orientation") {
			// The orientation tag only physically survives when a stub is written
			// (orientation !== 1). When orientation === 1 the whole EXIF block is
			// dropped and no stub replaces it, so the tag is gone from the output:
			// report it as removed instead of claiming a retention that isn't there.
			if (needsOrientationStub) {
				retained.push({ ...entry, retainReason: "rendering" });
			} else {
				removed.push(entry);
			}
		} else if (entry.key === "c2pa") {
			if (options.removeC2pa) {
				removed.push(entry);
			} else {
				retained.push({ ...entry, retainReason: "provenance-kept" });
				warnings.push("C2PA_KEPT");
			}
		} else {
			removed.push(entry);
		}
	}

	// Orientation stub: guarantee a retained/rendering entry even if the
	// inventory did not surface an orientation entry for some reason.
	if (needsOrientationStub && !retained.some((e) => e.key === "orientation")) {
		retained.push({
			id: "orientation",
			category: "rendering",
			key: "orientation",
			label: "Orientation",
			value: String(orientation),
			retainReason: "rendering",
		});
	}

	// keepTimestamps: this lossless strip drops the entire EXIF block, so
	// timestamps cannot be preserved in v1. Say so instead of pretending.
	if (
		options.keepTimestamps &&
		removed.some((e) => e.key.startsWith("timestamp."))
	) {
		warnings.push("TIMESTAMPS_NOT_PRESERVED_IN_V1");
	}

	// No-EOI JPEGs are tolerated (many real files omit the marker), but a stream
	// cut mid-scan is indistinguishable from one that merely lacks the trailer.
	// Surface the truncation risk instead of silently returning a short image.
	if (!structure.hasEoi) {
		warnings.push("JPEG_NO_EOI");
	}

	return { bytes: out, removed, retained, warnings };
}
