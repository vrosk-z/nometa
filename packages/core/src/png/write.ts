import { CoreError } from "../errors";
import {
	buildTiff,
	buildXmpPacket,
	type ImageEditFields,
	imageEditRetained,
	parseImageFields,
} from "../exif-writer";
import type { FieldEdit } from "../format";
import type { Entry, ResolvedCleanOptions, RetainedEntry } from "../report";
import { buildChunk, buildExifChunk, parsePng } from "./chunks";
import { getPngOrientation, loadTags } from "./read";
import { type StripResult, stripPng } from "./strip";

const UTF8 = new TextEncoder();

function buildITxtChunk(keyword: string, value: string): Uint8Array {
	const keywordBytes = Uint8Array.from(
		keyword,
		(ch) => ch.charCodeAt(0) & 0xff,
	);
	const text = UTF8.encode(value);
	// keyword NUL, compression flag 0, method 0, empty language NUL, empty
	// translated keyword NUL, UTF-8 text.
	const data = new Uint8Array(keywordBytes.length + 5 + text.length);
	data.set(keywordBytes, 0);
	data.set(text, keywordBytes.length + 5);
	return buildChunk("iTXt", data);
}

/**
 * Edit a PNG: run the lossless strip, then insert eXIf/XMP/text chunks right
 * after IHDR. IDAT and all rendering chunks are copied byte-for-byte.
 */
export function writePng(
	bytes: Uint8Array,
	fields: FieldEdit[],
	options: ResolvedCleanOptions,
): StripResult {
	const editFields: ImageEditFields = parseImageFields(fields);
	const orientation = getPngOrientation(loadTags(bytes));

	// Let strip drop the original EXIF without writing its own stub: this
	// writer emits one combined eXIf chunk carrying edits plus orientation.
	const stripped = stripPng(bytes, {
		keepTimestamps: options.keepTimestamps,
		orientationStub: false,
	});

	const tiff = buildTiff(editFields, orientation);
	const inserted: Uint8Array[] = [buildExifChunk(tiff)];
	const xmp = buildXmpPacket(editFields);
	if (xmp) {
		inserted.push(
			buildITxtChunk("XML:com.adobe.xmp", new TextDecoder().decode(xmp)),
		);
	}
	if (editFields.comment !== undefined) {
		inserted.push(buildITxtChunk("Comment", editFields.comment));
	}
	if (editFields.disclaimer !== undefined) {
		inserted.push(buildITxtChunk("Disclaimer", editFields.disclaimer));
	}
	const insertedLength = inserted.reduce((sum, chunk) => sum + chunk.length, 0);

	// Insert after IHDR (always the first chunk of a valid PNG).
	const structure = parsePng(stripped.bytes);
	const ihdr = structure.chunks[0];
	if (ihdr?.type !== "IHDR") {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"Cleaned PNG lost its IHDR chunk.",
		);
	}
	const insertPos = ihdr.end;

	const out = new Uint8Array(stripped.bytes.length + insertedLength);
	out.set(stripped.bytes.subarray(0, insertPos), 0);
	let pos = insertPos;
	for (const chunk of inserted) {
		out.set(chunk, pos);
		pos += chunk.length;
	}
	out.set(stripped.bytes.subarray(insertPos), pos);

	// Orientation rides inside the written eXIf chunk now; reclassify its
	// inventory entry from removed to retained/rendering.
	const retained: RetainedEntry[] = [...stripped.retained];
	const removed: Entry[] = [];
	for (const entry of stripped.removed) {
		if (
			entry.key === "orientation" &&
			orientation !== undefined &&
			orientation !== 1
		) {
			retained.push({ ...entry, retainReason: "rendering" });
		} else {
			removed.push(entry);
		}
	}
	retained.push(...imageEditRetained(editFields));

	return {
		bytes: out,
		removed,
		retained,
		warnings: stripped.warnings,
	};
}
