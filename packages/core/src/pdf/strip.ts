import { PDFName, PDFRef } from "pdf-lib";
import type { Entry, ResolvedCleanOptions, RetainedEntry } from "../report.js";
import {
	getInfoDict,
	INFO_FIELDS,
	loadPdf,
	readPdfEntries,
	scanFeatures,
	TIMESTAMP_INFO_NAMES,
} from "./read.js";

export interface StripResult {
	bytes: Uint8Array;
	removed: Entry[];
	retained: RetainedEntry[];
	warnings: string[];
}

/**
 * Strip PDF metadata without re-rendering: pdf-lib rewrites the object graph on
 * save, but page content and layout are preserved byte-for-byte in their own
 * streams. Two surfaces are cleared:
 *
 *  1. Info dictionary — every standard key is DELETED (setting empty strings
 *     leaves `/Title ()` behind, which exiftool still reports; deletion is the
 *     only way to make the field truly absent). Timestamps are kept only when
 *     keepTimestamps is set.
 *  2. XMP — the catalog `/Metadata` entry is removed AND the orphaned stream
 *     object is deleted from the context; a plain `catalog.delete` alone leaves
 *     the XMP bytes in the serialized output.
 *
 * pdf-lib does not re-inject its own Producer on save (only on load with
 * updateMetadata), so no Producer sentinel is written.
 */
export async function stripPdf(
	bytes: Uint8Array,
	options: ResolvedCleanOptions,
): Promise<StripResult> {
	const doc = await loadPdf(bytes);
	const inventory = readPdfEntries(doc);
	const { signatures, images } = scanFeatures(doc);

	const info = getInfoDict(doc);
	const keptInfoNames = new Set<string>();
	if (info) {
		for (const f of INFO_FIELDS) {
			if (options.keepTimestamps && TIMESTAMP_INFO_NAMES.has(f.infoName)) {
				keptInfoNames.add(f.infoName);
				continue;
			}
			info.delete(PDFName.of(f.infoName));
		}
	}

	// Remove the XMP metadata stream: unlink from the catalog and delete the
	// orphaned object so its bytes are not serialized.
	const metadataKey = PDFName.of("Metadata");
	const metadataRef = doc.catalog.get(metadataKey);
	if (metadataRef instanceof PDFRef) {
		doc.context.delete(metadataRef);
	}
	doc.catalog.delete(metadataKey);

	const out = await doc.save({ useObjectStreams: true });

	const removed: Entry[] = [];
	const retained: RetainedEntry[] = [];
	const warnings: string[] = [];

	// Which inventory entries are preserved by keepTimestamps.
	const keptKeys = new Set<string>();
	if (keptInfoNames.has("CreationDate")) keptKeys.add("timestamp.creation");
	if (keptInfoNames.has("ModDate")) keptKeys.add("timestamp.modification");

	for (const entry of inventory) {
		if (keptKeys.has(entry.key)) {
			retained.push({ ...entry, retainReason: "user-choice" });
		} else if (entry.id === "signature") {
			// The signature object physically stays in the file — the rewrite only
			// invalidates it. Claiming "removed" would be dishonest.
			retained.push({ ...entry, retainReason: "provenance-kept" });
		} else {
			removed.push(entry);
		}
	}

	if (signatures > 0) {
		warnings.push("SIGNATURES_INVALIDATED");
	}
	if (images > 0) {
		warnings.push("EMBEDDED_IMAGES_NOT_PROCESSED");
	}

	return { bytes: out, removed, retained, warnings };
}
