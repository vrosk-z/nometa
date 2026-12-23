import type { Document as XmlDocument } from "@xmldom/xmldom";
import { type Unzipped, zipSync } from "fflate";
import type { Entry, ResolvedCleanOptions, RetainedEntry } from "../report";
import {
	allElements,
	byTagNS,
	detach,
	isWordprocessingPart,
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
	const doc = parseXml(ct, PART.contentTypes);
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
	const doc = parseXml(rels, relsPart);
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

/**
 * Empty w:author (and w:initials on comments) and drop w:date from every
 * element carrying author identity; returns true if anything changed.
 */
function scrubAuthorAttributes(doc: XmlDocument): boolean {
	let edited = false;
	for (const el of allElements(doc)) {
		if (el.getAttributeNS(NS.w, "author") !== null) {
			el.setAttributeNS(NS.w, "w:author", "");
			edited = true;
		}
		if (el.getAttributeNS(NS.w, "date") !== null) {
			el.removeAttributeNS(NS.w, "date");
			edited = true;
		}
		if (el.getAttributeNS(NS.w, "initials") !== null) {
			el.setAttributeNS(NS.w, "w:initials", "");
			edited = true;
		}
	}
	return edited;
}

/**
 * Remove every `w:rsid*` attribute (w:rsidR, w:rsidRPr, w:rsidP, w:rsidDel,
 * w:rsidTr, ...) from every element; returns true if anything changed.
 */
function scrubRsidAttributes(doc: XmlDocument): boolean {
	let edited = false;
	for (const el of allElements(doc)) {
		const attrs = el.attributes;
		const rsidLocals: string[] = [];
		for (let i = 0; i < attrs.length; i += 1) {
			const attr = attrs.item(i);
			const local = attr?.localName;
			if (local?.startsWith("rsid") && attr?.namespaceURI === NS.w) {
				rsidLocals.push(local);
			}
		}
		for (const local of rsidLocals) {
			el.removeAttributeNS(NS.w, local);
			edited = true;
		}
	}
	return edited;
}

/** Drop <w:rsids>/<w:rsid>/<w:rsidRoot> elements from settings.xml. */
function scrubSettingsRsidElements(doc: XmlDocument): boolean {
	let edited = false;
	for (const el of allElements(doc)) {
		if (el.namespaceURI !== NS.w) {
			continue;
		}
		if (
			el.localName === "rsids" ||
			el.localName === "rsid" ||
			el.localName === "rsidRoot"
		) {
			detach(el);
			edited = true;
		}
	}
	return edited;
}

/** Accept tracked changes: drop deletions, unwrap insertions, drop prop-changes. */
function acceptTrackedChanges(doc: XmlDocument): boolean {
	let edited = false;
	// Deletions and moved-from ranges: remove the whole subtree.
	for (const local of ["del", "moveFrom"]) {
		for (const el of byTagNS(doc, NS.w, local)) {
			detach(el);
			edited = true;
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
			edited = true;
		}
	}
	// Property-change records: accepting means keeping the current property set,
	// so the change record itself is removed.
	for (const local of ["pPrChange", "rPrChange", "tblPrChange"]) {
		for (const el of byTagNS(doc, NS.w, local)) {
			detach(el);
			edited = true;
		}
	}
	return edited;
}

/** Remove comment reference markers from a WordprocessingML part. */
function removeCommentRefs(doc: XmlDocument): boolean {
	let edited = false;
	for (const local of [
		"commentRangeStart",
		"commentRangeEnd",
		"commentReference",
	]) {
		for (const el of byTagNS(doc, NS.w, local)) {
			detach(el);
			edited = true;
		}
	}
	return edited;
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
		const doc = parseXml(core, PART.core);
		blankCoreFields(doc, NS.dc, "creator");
		blankCoreFields(doc, NS.cp, "lastModifiedBy");
		blankCoreFields(doc, NS.cp, "revision");
		// Descriptive props (title/subject/keywords/description/category/
		// contentStatus) are free-text the author typed and can carry names,
		// matter descriptions, or other identity leaks; the receipt below reports
		// them as removed, so they must actually be blanked here rather than left
		// for the writer's edit path to catch.
		blankCoreFields(doc, NS.dc, "title");
		blankCoreFields(doc, NS.dc, "subject");
		blankCoreFields(doc, NS.cp, "keywords");
		blankCoreFields(doc, NS.dc, "description");
		blankCoreFields(doc, NS.cp, "category");
		blankCoreFields(doc, NS.cp, "contentStatus");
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
		const doc = parseXml(app, PART.app);
		blankCoreFields(doc, NS.ext, "Company");
		blankCoreFields(doc, NS.ext, "Manager");
		blankCoreFields(doc, NS.ext, "TotalTime");
		// Software fingerprints: the inventory reports these as privacy entries and
		// the receipt claims their removal, so they must actually be blanked.
		blankCoreFields(doc, NS.ext, "Application");
		blankCoreFields(doc, NS.ext, "AppVersion");
		blankCoreFields(doc, NS.ext, "Template");
		blankCoreFields(doc, NS.ext, "HyperlinkBase");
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

	// Every WordprocessingML part: blank author identities, drop rsid attributes
	// and settings rsid elements. Keeps content, comments and revisions intact.
	for (const [name, part] of Object.entries(files)) {
		if (!isWordprocessingPart(name)) {
			continue;
		}
		const doc = parseXml(part, name);
		let edited = scrubAuthorAttributes(doc);
		if (scrubRsidAttributes(doc)) {
			edited = true;
		}
		if (name === PART.settings && scrubSettingsRsidElements(doc)) {
			edited = true;
		}
		if (edited) {
			files[name] = serializeXml(doc);
		}
	}

	// --- CONTENT ops (consent-gated) ----------------------------------------

	if (options.removeComments) {
		delete files[PART.comments];
		delete files[PART.commentsExtended];
		removeContentTypeOverride(files, PART.comments);
		removeContentTypeOverride(files, PART.commentsExtended);
		removeRelationship(files, PART.documentRels, "comments.xml");
		removeRelationship(files, PART.documentRels, "commentsExtended.xml");
		for (const [name, part] of Object.entries(files)) {
			if (!isWordprocessingPart(name)) {
				continue;
			}
			const doc = parseXml(part, name);
			if (removeCommentRefs(doc)) {
				files[name] = serializeXml(doc);
			}
		}
	} else if (files[PART.comments]) {
		warnings.push("COMMENTS_PRESENT");
	}

	if (options.acceptTrackedChanges) {
		for (const [name, part] of Object.entries(files)) {
			if (!isWordprocessingPart(name)) {
				continue;
			}
			const doc = parseXml(part, name);
			if (acceptTrackedChanges(doc)) {
				files[name] = serializeXml(doc);
			}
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
		// "user-choice": the user never chose this.
		if (entry.key === "media.exif") {
			retained.push({ ...entry, retainReason: "unsupported" });
			continue;
		}
		removed.push(entry);
	}

	return { bytes: out, removed, retained, warnings };
}
