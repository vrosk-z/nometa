import { type PDFArray, PDFRef } from "pdf-lib";
import { CoreError } from "../errors";
import type { Entry, ResolvedCleanOptions, RetainedEntry } from "../report";
import {
	collectAnnotationFormMetadata,
	collectMetadataRefs,
	getInfoDict,
	loadPdf,
	pruneUnreachableObjects,
	readPdfEntries,
	savePdf,
	scanFeatures,
	TIMESTAMP_INFO_NAMES,
} from "./read";

export interface StripResult {
	bytes: Uint8Array;
	removed: Entry[];
	retained: RetainedEntry[];
	warnings: string[];
}

/**
 * Strip PDF metadata without re-rendering: pdf-lib rewrites the object graph on
 * save, but page content and layout are preserved byte-for-byte in their own
 * streams. Surfaces cleared:
 *
 *  1. Info dictionary: every key is DELETED, not blanked (setting empty strings
 *     leaves `/Title ()` behind, which exiftool still reports; deletion is the
 *     only way to make the field truly absent). CreationDate/ModDate are kept
 *     only when keepTimestamps is set.
 *  2. XMP: every `/Metadata` entry and every `/Type /Metadata` stream anywhere
 *     in the object graph is unlinked, and each referenced stream object is
 *     deleted from the context; a plain dictionary delete alone leaves the XMP
 *     bytes in the serialized output.
 *  3. Annotations and form fields: author, comment, subject, date, name, and
 *     tooltip fields are removed while geometry and form structure stay.
 *  4. Unreachable indirect objects are garbage-collected before save, so
 *     orphaned Info values and streams cannot survive as raw bytes.
 *
 * pdf-lib does not re-inject its own Producer on save (only on load with
 * updateMetadata), so no Producer sentinel is written.
 */
export async function stripPdf(
	bytes: Uint8Array,
	options: ResolvedCleanOptions,
): Promise<StripResult> {
	const doc = await loadPdf(bytes);
	let inventory: Entry[];
	let signatures: number;
	let images: number;
	let metadataRefs: ReturnType<typeof collectMetadataRefs>;
	let annotationFormFields: ReturnType<typeof collectAnnotationFormMetadata>;
	try {
		inventory = readPdfEntries(doc);
		const features = scanFeatures(doc);
		signatures = features.signatures;
		images = features.images;
		metadataRefs = collectMetadataRefs(doc);
		annotationFormFields = collectAnnotationFormMetadata(doc);
	} catch (err) {
		if (err instanceof CoreError) {
			throw err;
		}
		throw new CoreError(
			"INVALID_STRUCTURE",
			`PDF metadata could not be read: ${(err as Error).message}`,
		);
	}

	const info = getInfoDict(doc);
	const keptInfoNames = new Set<string>();
	if (info) {
		for (const [name] of info.entries()) {
			const key = name.decodeText();
			if (options.keepTimestamps && TIMESTAMP_INFO_NAMES.has(key)) {
				keptInfoNames.add(key);
				continue;
			}
			info.delete(name);
		}
	}

	// Unlink every XMP /Metadata reference in the object graph and delete the
	// stream objects so their bytes are not serialized. Unkeyed streams are
	// removed by deleting their indirect object; references from non-Metadata
	// keys or arrays are unlinked to leave no dangling stream reference.
	const arrayRemovals = new Map<PDFArray, Set<number>>();
	for (const metadata of metadataRefs) {
		if (metadata.owner && metadata.key) {
			metadata.owner.delete(metadata.key);
		}
		if (metadata.array && metadata.arrayIndex !== undefined) {
			let indices = arrayRemovals.get(metadata.array);
			if (!indices) {
				indices = new Set();
				arrayRemovals.set(metadata.array, indices);
			}
			indices.add(metadata.arrayIndex);
		}
		if (metadata.value instanceof PDFRef) {
			doc.context.delete(metadata.value);
		}
	}
	for (const [array, indices] of arrayRemovals) {
		const descending = [...indices].sort((a, b) => b - a);
		for (const index of descending) {
			array.remove(index);
		}
	}

	for (const field of annotationFormFields) {
		field.dict.delete(field.key);
	}

	pruneUnreachableObjects(doc);
	const out = await savePdf(doc);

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
			// The signature object physically stays in the file: the rewrite only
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
