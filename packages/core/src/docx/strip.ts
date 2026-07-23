import type { Document as XmlDocument } from "@xmldom/xmldom";
import { type Unzipped, zipSync } from "fflate";
import type { Entry, ResolvedCleanOptions, RetainedEntry } from "../report";
import {
	allElements,
	byTagNS,
	detach,
	NS,
	PART,
	parseXml,
	readPackage,
	serializeXml,
} from "./ooxml";
import { readEntries } from "./read";

export interface StripResult {
	bytes: Uint8Array;
	removed: Entry[];
	retained: RetainedEntry[];
	warnings: string[];
}

/** Fixed timestamp for every repacked entry: never leak the current wall clock.
 * ZIP dates must fall in 1980-2099, so the earliest legal instant is used. */
const FIXED_MTIME = new Date("1980-01-01T00:00:00Z");

/** Body parts that carry tracked-change author attributes. */
function isBodyPart(name: string): boolean {
	return name === PART.document || /^word\/(header|footer)\d*\.xml$/.test(name);
}

function isMediaPart(name: string): boolean {
	return name.startsWith("word/media/");
}

/** Blank the text of every matching element in a part; returns true if edited. */
function blankCoreFields(doc: XmlDocument, ns: string, local: string): boolean {
	let edited = false;
	for (const el of byTagNS(doc, ns, local)) {
		if ((el.textContent ?? "").length > 0) {
			el.textContent = "";
			edited = true;
		}
	}
	return edited;
}

/** Remove an OPC Content_Types <Override> for a given absolute part path. */
function removeContentTypeOverride(files: Unzipped, partPath: string): void {
	const ct = files[PART.contentTypes];
	if (!ct) {
		return;
	}
	const doc = parseXml(ct);
	const wanted = `/${partPath}`;
	let edited = false;
	for (const ov of byTagNS(doc, NS.ct, "Override")) {
		if (ov.getAttribute("PartName") === wanted) {
			detach(ov);
			edited = true;
		}
	}
	if (edited) {
		files[PART.contentTypes] = serializeXml(doc);
	}
}

/** Remove any <Relationship> whose Target ends with `targetLeaf` from a rels part. */
function removeRelationship(
	files: Unzipped,
	relsPart: string,
	targetLeaf: string,
): void {
	const rels = files[relsPart];
	if (!rels) {
		return;
	}
	const doc = parseXml(rels);
	let edited = false;
	for (const rel of byTagNS(doc, NS.rels, "Relationship")) {
		const target = rel.getAttribute("Target") ?? "";
		if (target === targetLeaf || target.endsWith(`/${targetLeaf}`)) {
			detach(rel);
			edited = true;
		}
	}
	if (edited) {
		files[relsPart] = serializeXml(doc);
	}
}

/** Fully drop a part plus its Content_Types override and document relationship. */
function deletePart(files: Unzipped, partPath: string, relLeaf: string): void {
	delete files[partPath];
	removeContentTypeOverride(files, partPath);
	removeRelationship(files, PART.rootRels, relLeaf);
	removeRelationship(files, PART.documentRels, relLeaf);
}

/** Empty w:author and drop w:date on any revision element in a body part. */
function scrubBodyAuthors(doc: XmlDocument): boolean {
	let edited = false;
	for (const el of allElements(doc)) {
		if (el.getAttributeNS(NS.w, "author") !== null) {
			el.setAttributeNS(NS.w, "w:author", "");
			el.removeAttributeNS(NS.w, "date");
			edited = true;
		}
	}
	return edited;
}

/** Accept tracked changes: drop deletions, unwrap insertions, drop prop-changes. */
function acceptTrackedChanges(doc: XmlDocument): void {
	// Deletions and moved-from ranges: remove the whole subtree.
	for (const local of ["del", "moveFrom"]) {
		for (const el of byTagNS(doc, NS.w, local)) {
			detach(el);
		}
	}
	// Insertions and moved-to ranges: unwrap, promoting children in place.
	for (const local of ["ins", "moveTo"]) {
		for (const el of byTagNS(doc, NS.w, local)) {
			const parent = el.parentNode;
			if (!parent) {
				continue;
			}
			while (el.firstChild) {
				parent.insertBefore(el.firstChild, el);
			}
			parent.removeChild(el);
		}
	}
	// Property-change records: accepting means keeping the current property set,
	// so the change record itself is removed.
	for (const local of ["pPrChange", "rPrChange", "tblPrChange"]) {
		for (const el of byTagNS(doc, NS.w, local)) {
			detach(el);
		}
	}
}

/** Remove comment reference markers from a document body part. */
function removeCommentRefs(doc: XmlDocument): void {
	for (const local of [
		"commentRangeStart",
		"commentRangeEnd",
		"commentReference",
	]) {
		for (const el of byTagNS(doc, NS.w, local)) {
			detach(el);
		}
	}
}

/** Strip identity metadata (always) and optionally comments / tracked changes. */
export function stripDocx(
	bytes: Uint8Array,
	options: ResolvedCleanOptions,
): StripResult {
	const files = readPackage(bytes);
	const inventory = readEntries(files);
	const warnings: string[] = [];

	// --- IDENTITY strip (always on) -----------------------------------------

	// docProps/core.xml
	const core = files[PART.core];
	if (core) {
		const doc = parseXml(core);
		blankCoreFields(doc, NS.dc, "creator");
		blankCoreFields(doc, NS.cp, "lastModifiedBy");
		blankCoreFields(doc, NS.cp, "revision");
		// Descriptive props (title/subject/keywords/description) are free-text the
		// author typed and can carry names, matter descriptions, or other identity
		// leaks; the receipt below reports them as removed, so they must actually
		// be blanked here rather than left for the writer's edit path to catch.
		blankCoreFields(doc, NS.dc, "title");
		blankCoreFields(doc, NS.dc, "subject");
		blankCoreFields(doc, NS.cp, "keywords");
		blankCoreFields(doc, NS.dc, "description");
		if (!options.keepTimestamps) {
			blankCoreFields(doc, NS.dcterms, "created");
			blankCoreFields(doc, NS.dcterms, "modified");
			blankCoreFields(doc, NS.cp, "lastPrinted");
		}
		files[PART.core] = serializeXml(doc);
	}

	// docProps/app.xml
	const app = files[PART.app];
	if (app) {
		const doc = parseXml(app);
		blankCoreFields(doc, NS.ext, "Company");
		blankCoreFields(doc, NS.ext, "Manager");
		blankCoreFields(doc, NS.ext, "TotalTime");
		// Software fingerprints: the inventory reports these as privacy entries and
		// the receipt claims their removal, so they must actually be blanked.
		blankCoreFields(doc, NS.ext, "Application");
		blankCoreFields(doc, NS.ext, "AppVersion");
		blankCoreFields(doc, NS.ext, "Template");
		files[PART.app] = serializeXml(doc);
	}

	// docProps/custom.xml -> delete entirely
	if (files[PART.custom]) {
		deletePart(files, PART.custom, "custom.xml");
	}

	// word/people.xml -> delete entirely
	if (files[PART.people]) {
		deletePart(files, PART.people, "people.xml");
	}

	// word/settings.xml -> strip rsid fingerprints
	const settings = files[PART.settings];
	if (settings) {
		const doc = parseXml(settings);
		for (const el of allElements(doc)) {
			if (el.namespaceURI !== NS.w) {
				continue;
			}
			// Drop the whole <w:rsids> block and any stray rsid* elements.
			if (
				el.localName === "rsids" ||
				el.localName === "rsid" ||
				el.localName === "rsidRoot"
			) {
				detach(el);
			}
		}
		files[PART.settings] = serializeXml(doc);
	}

	// word/comments.xml -> blank comment authors (content kept unless removeComments)
	const comments = files[PART.comments];
	if (comments) {
		const doc = parseXml(comments);
		for (const c of byTagNS(doc, NS.w, "comment")) {
			if (c.getAttributeNS(NS.w, "author") !== null) {
				c.setAttributeNS(NS.w, "w:author", "");
			}
			c.removeAttributeNS(NS.w, "date");
			// w:initials also carries identity.
			if (c.getAttributeNS(NS.w, "initials") !== null) {
				c.setAttributeNS(NS.w, "w:initials", "");
			}
		}
		files[PART.comments] = serializeXml(doc);
	}

	// Body parts: blank tracked-change authors in document + headers/footers.
	for (const [name, part] of Object.entries(files)) {
		if (!isBodyPart(name)) {
			continue;
		}
		const doc = parseXml(part);
		scrubBodyAuthors(doc);
		files[name] = serializeXml(doc);
	}

	// --- CONTENT ops (consent-gated) ----------------------------------------

	if (options.removeComments) {
		delete files[PART.comments];
		delete files[PART.commentsExtended];
		removeContentTypeOverride(files, PART.comments);
		removeContentTypeOverride(files, PART.commentsExtended);
		removeRelationship(files, PART.documentRels, "comments.xml");
		removeRelationship(files, PART.documentRels, "commentsExtended.xml");
		const documentPart = files[PART.document];
		if (documentPart) {
			const doc = parseXml(documentPart);
			removeCommentRefs(doc);
			files[PART.document] = serializeXml(doc);
		}
	} else if (files[PART.comments]) {
		warnings.push("COMMENTS_PRESENT");
	}

	if (options.acceptTrackedChanges) {
		for (const [name, part] of Object.entries(files)) {
			if (!isBodyPart(name)) {
				continue;
			}
			const doc = parseXml(part);
			acceptTrackedChanges(doc);
			files[name] = serializeXml(doc);
		}
	} else if (inventory.some((e) => e.key === "trackedChange.author")) {
		warnings.push("TRACKED_CHANGES_PRESENT");
	}

	// Embedded images: reported, not cleaned in v1.
	if (Object.keys(files).some(isMediaPart)) {
		warnings.push("EMBEDDED_IMAGES_NOT_CLEANED");
	}

	// --- Repack --------------------------------------------------------------

	const zippable: Record<string, [Uint8Array, { mtime: Date; level: 6 }]> = {};
	for (const [name, part] of Object.entries(files)) {
		zippable[name] = [part, { mtime: FIXED_MTIME, level: 6 }];
	}
	const out = zipSync(zippable);

	// --- Receipts ------------------------------------------------------------

	const removed: Entry[] = [];
	const retained: RetainedEntry[] = [];
	for (const entry of inventory) {
		// Timestamps kept by user choice.
		if (
			options.keepTimestamps &&
			(entry.key === "created" || entry.key === "modified")
		) {
			retained.push({ ...entry, retainReason: "user-choice" });
			continue;
		}
		// Comment content kept (authors already blanked) unless removeComments.
		if (!options.removeComments && entry.key === "comment.text") {
			retained.push({ ...entry, retainReason: "user-choice" });
			continue;
		}
		// Embedded-image metadata is NOT cleaned in v1: report it as retained so
		// the receipt never claims a removal that did not happen (the
		// EMBEDDED_IMAGES_NOT_CLEANED warning explains why). "unsupported", not
		// "user-choice" — the user never chose this.
		if (entry.key === "media.exif") {
			retained.push({ ...entry, retainReason: "unsupported" });
			continue;
		}
		removed.push(entry);
	}

	return { bytes: out, removed, retained, warnings };
}
