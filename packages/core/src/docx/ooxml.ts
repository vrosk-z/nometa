import {
	DOMParser,
	onErrorStopParsing,
	XMLSerializer,
	type Document as XmlDocument,
	type Element as XmlElement,
} from "@xmldom/xmldom";
import { strFromU8, strToU8, type Unzipped, unzipSync } from "fflate";
import { CoreError } from "../errors";

/**
 * Shared OOXML/OPC plumbing for the DOCX module: the unzip guard, namespace and
 * part-path constants, and small XML helpers built on @xmldom/xmldom. Every part
 * is edited through the DOM (never blind regex) so namespaced attributes and the
 * XML prolog survive a parse/serialize round-trip intact.
 */

/** OOXML namespace URIs. */
export const NS = {
	/** WordprocessingML main. */
	w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
	/** Word 2012 extensions (people.xml, w15:author). */
	w15: "http://schemas.microsoft.com/office/word/2012/wordml",
	/** OPC core properties. */
	cp: "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
	/** Dublin Core elements. */
	dc: "http://purl.org/dc/elements/1.1/",
	/** Dublin Core terms. */
	dcterms: "http://purl.org/dc/terms/",
	/** Extended (app) properties. */
	ext: "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties",
	/** Custom document properties. */
	custom:
		"http://schemas.openxmlformats.org/officeDocument/2006/custom-properties",
	/** OPC content types. */
	ct: "http://schemas.openxmlformats.org/package/2006/content-types",
	/** OPC relationships. */
	rels: "http://schemas.openxmlformats.org/package/2006/relationships",
	/** XML Schema instance (dcterms date xsi:type). */
	xsi: "http://www.w3.org/2001/XMLSchema-instance",
} as const;

/** Canonical part paths inside the package. */
export const PART = {
	contentTypes: "[Content_Types].xml",
	rootRels: "_rels/.rels",
	document: "word/document.xml",
	documentRels: "word/_rels/document.xml.rels",
	core: "docProps/core.xml",
	app: "docProps/app.xml",
	custom: "docProps/custom.xml",
	comments: "word/comments.xml",
	commentsExtended: "word/commentsExtended.xml",
	people: "word/people.xml",
	settings: "word/settings.xml",
} as const;

/** Refuse archives larger than this once decompressed (defends against bombs). */
const MAX_TOTAL_UNCOMPRESSED = 500 * 1024 * 1024;
/** Refuse archives with an implausible number of members. */
const MAX_ENTRY_COUNT = 5_000;

/** ZIP local-file-header magic `PK\x03\x04`. */
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;

/** True for `word/header*.xml` or `word/footer*.xml` parts. */
export function isHeaderFooterPart(name: string): boolean {
	return /^word\/(header|footer)\d*\.xml$/.test(name);
}

/**
 * True for a WordprocessingML XML part under `word/` (document, headers and
 * footers, footnotes, endnotes, comments, glossary, settings, styles, ...).
 * Relationship parts (`word/_rels/*.rels`) are not XML content parts.
 */
export function isWordprocessingPart(name: string): boolean {
	return (
		name.startsWith("word/") &&
		name.endsWith(".xml") &&
		!name.startsWith("word/_rels/")
	);
}

/** Extract a message from an arbitrary thrown value. */
function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** True when the buffer starts with the ZIP local-file-header magic. */
export function hasZipMagic(bytes: Uint8Array): boolean {
	if (bytes.length < ZIP_MAGIC.length) {
		return false;
	}
	for (let i = 0; i < ZIP_MAGIC.length; i += 1) {
		if (bytes[i] !== ZIP_MAGIC[i]) {
			return false;
		}
	}
	return true;
}

/**
 * Unzip the whole package with a size/count guard applied from the central
 * directory *before* each member is inflated. Throws CoreError("ZIP_BOMB") when
 * a cap is exceeded, CoreError("INVALID_STRUCTURE") when the mandatory
 * `word/document.xml` part is missing, and CoreError("MALFORMED_INPUT") when
 * the ZIP container or a member's deflate stream is corrupt.
 */
export function readPackage(bytes: Uint8Array): Unzipped {
	let total = 0;
	let count = 0;
	let files: Unzipped;
	try {
		files = unzipSync(bytes, {
			filter: (info) => {
				count += 1;
				total += info.originalSize;
				if (count > MAX_ENTRY_COUNT) {
					throw new CoreError(
						"ZIP_BOMB",
						`Archive has too many entries (> ${MAX_ENTRY_COUNT}).`,
					);
				}
				if (total > MAX_TOTAL_UNCOMPRESSED) {
					throw new CoreError(
						"ZIP_BOMB",
						`Archive uncompressed size exceeds ${MAX_TOTAL_UNCOMPRESSED} bytes.`,
					);
				}
				return true;
			},
		});
	} catch (err) {
		if (err instanceof CoreError) {
			throw err;
		}
		throw new CoreError(
			"MALFORMED_INPUT",
			`Malformed or corrupt ZIP package: ${errorMessage(err)}`,
		);
	}
	if (!(PART.document in files)) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"OOXML package has no word/document.xml part.",
		);
	}
	return files;
}

/**
 * True when `[Content_Types].xml` declares a WordprocessingML part (e.g. the
 * main document or template). Lets detection recognize a Wordprocessing package
 * even when its `word/document.xml` member is missing, so the caller reports
 * INVALID_STRUCTURE instead of UNSUPPORTED_FORMAT.
 */
export function contentTypesIdentifyWordprocessing(part: Uint8Array): boolean {
	const doc = parseXml(part, PART.contentTypes);
	const prefix =
		"application/vnd.openxmlformats-officedocument.wordprocessingml.";
	for (const el of allElements(doc)) {
		if (el.namespaceURI !== NS.ct) {
			continue;
		}
		if (el.localName !== "Override" && el.localName !== "Default") {
			continue;
		}
		if ((el.getAttribute("ContentType") ?? "").startsWith(prefix)) {
			return true;
		}
	}
	return false;
}

/**
 * Parse a part's bytes into a DOM document, stopping on the first hard error.
 * Parser failures are wrapped in CoreError("INVALID_STRUCTURE") so a malformed
 * part is reported as a bad input rather than an internal 500.
 */
export function parseXml(part: Uint8Array, partName?: string): XmlDocument {
	try {
		return new DOMParser({ onError: onErrorStopParsing }).parseFromString(
			strFromU8(part),
			"text/xml",
		);
	} catch (err) {
		if (err instanceof CoreError) {
			throw err;
		}
		const where = partName ? ` in ${partName}` : "";
		throw new CoreError(
			"INVALID_STRUCTURE",
			`Malformed XML${where}: ${errorMessage(err)}`,
		);
	}
}

/** Serialize a DOM document back to part bytes (prolog preserved). */
export function serializeXml(doc: XmlDocument): Uint8Array<ArrayBuffer> {
	return strToU8(new XMLSerializer().serializeToString(doc));
}

/** Materialize a namespaced-tag live list into a stable array. */
export function byTagNS(
	root: XmlDocument | XmlElement,
	ns: string,
	local: string,
): XmlElement[] {
	const live = root.getElementsByTagNameNS(ns, local);
	const out: XmlElement[] = [];
	for (let i = 0; i < live.length; i += 1) {
		const el = live.item(i);
		if (el) {
			out.push(el);
		}
	}
	return out;
}

/** Materialize every element under `root` into a stable array. */
export function allElements(root: XmlDocument | XmlElement): XmlElement[] {
	const live = root.getElementsByTagName("*");
	const out: XmlElement[] = [];
	for (let i = 0; i < live.length; i += 1) {
		const el = live.item(i);
		if (el) {
			out.push(el);
		}
	}
	return out;
}

/** Trimmed text content, or "" when absent. */
export function textOf(el: XmlElement): string {
	return (el.textContent ?? "").trim();
}

/** Detach an element from its parent, if it has one. */
export function detach(el: XmlElement): void {
	el.parentNode?.removeChild(el);
}
