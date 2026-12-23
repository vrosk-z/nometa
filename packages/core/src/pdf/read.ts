import { DOMParser, onErrorStopParsing } from "@xmldom/xmldom";
import {
	decodePDFRawStream,
	PDFArray,
	PDFDict,
	type PDFDocument,
	PDFDocument as PDFDocumentClass,
	PDFHexString,
	PDFName,
	PDFNumber,
	type PDFObject,
	PDFRawStream,
	PDFRef,
	PDFStream,
	PDFString,
} from "pdf-lib";
import { CoreError } from "../errors";
import type { Category, Entry, RawTag, Risk } from "../report";

/**
 * Load a PDF for read-only inspection. `updateMetadata: false` stops pdf-lib
 * from re-injecting its own Producer/ModDate on load; `ignoreEncryption: true`
 * lets us reach the `isEncrypted` flag instead of a bare throw (256-bit AES
 * PDFs surface as a generic parse error, not the library's EncryptedPDFError),
 * so encryption is reported precisely as a CoreError. Any genuine parse failure
 * becomes INVALID_STRUCTURE.
 */
export async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
	let doc: PDFDocument;
	try {
		doc = await PDFDocumentClass.load(bytes, {
			updateMetadata: false,
			ignoreEncryption: true,
		});
	} catch (err) {
		if (looksEncrypted(bytes)) {
			throw new CoreError(
				"ENCRYPTED",
				"PDF is encrypted; refusing to process without a password.",
			);
		}
		throw new CoreError(
			"INVALID_STRUCTURE",
			`PDF could not be parsed: ${(err as Error).message}`,
		);
	}
	if (doc.isEncrypted) {
		throw new CoreError(
			"ENCRYPTED",
			"PDF is encrypted; refusing to process without a password.",
		);
	}
	// A truncated/corrupt file can parse without throwing yet yield no document
	// catalog (pdf-lib leaves it undefined). Treat that as a structural failure
	// rather than letting a later `catalog.has` throw a bare TypeError.
	if (doc.catalog === undefined) {
		throw new CoreError(
			"INVALID_STRUCTURE",
			"PDF has no document catalog; the file is truncated or corrupt.",
		);
	}
	return doc;
}

/** True when the raw bytes carry an `/Encrypt` trailer reference. */
function looksEncrypted(bytes: Uint8Array): boolean {
	return indexOfAscii(bytes, "/Encrypt") !== -1;
}

function indexOfAscii(haystack: Uint8Array, needle: string): number {
	outer: for (let i = 0; i + needle.length <= haystack.length; i += 1) {
		for (let j = 0; j < needle.length; j += 1) {
			if (haystack[i + j] !== needle.charCodeAt(j)) {
				continue outer;
			}
		}
		return i;
	}
	return -1;
}

/** The document's Info dictionary, or undefined if it has none. */
export function getInfoDict(doc: PDFDocument): PDFDict | undefined {
	const info = doc.context.lookup(doc.context.trailerInfo.Info);
	return info instanceof PDFDict ? info : undefined;
}

interface InfoField {
	id: string;
	key: string;
	label: string;
	/** Info dictionary key name, used by strip to delete it. */
	infoName: string;
	category: Category;
	risk?: Risk;
	read: (doc: PDFDocument) => string | undefined;
}

function formatDate(date: Date | undefined): string | undefined {
	return date ? date.toISOString() : undefined;
}

/**
 * The standard Info dictionary fields we surface and clear. `infoName` is the
 * literal PDF key; strip() deletes it, inspect()/verify() read it via the
 * pdf-lib getter. Author is the high-severity identity field; Creator/Producer
 * are software fingerprints; the two dates are timestamps gated by
 * keepTimestamps.
 */
export const INFO_FIELDS: InfoField[] = [
	{
		id: "title",
		key: "title",
		label: "Title",
		infoName: "Title",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
		read: (d) => d.getTitle(),
	},
	{
		id: "author.name",
		key: "author.name",
		label: "Author",
		infoName: "Author",
		category: "privacy",
		risk: { severity: "high", code: "AUTHOR_IDENTITY" },
		read: (d) => d.getAuthor(),
	},
	{
		id: "subject",
		key: "subject",
		label: "Subject",
		infoName: "Subject",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
		read: (d) => d.getSubject(),
	},
	{
		id: "keywords",
		key: "keywords",
		label: "Keywords",
		infoName: "Keywords",
		category: "privacy",
		risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
		read: (d) => d.getKeywords(),
	},
	{
		id: "software.creator",
		key: "software",
		label: "Creator (application)",
		infoName: "Creator",
		category: "privacy",
		risk: { severity: "low", code: "SOFTWARE" },
		read: (d) => d.getCreator(),
	},
	{
		id: "software.producer",
		key: "software",
		label: "Producer",
		infoName: "Producer",
		category: "privacy",
		risk: { severity: "low", code: "SOFTWARE" },
		read: (d) => d.getProducer(),
	},
	{
		id: "timestamp.creation",
		key: "timestamp.creation",
		label: "Creation date",
		infoName: "CreationDate",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
		read: (d) => formatDate(d.getCreationDate()),
	},
	{
		id: "timestamp.modification",
		key: "timestamp.modification",
		label: "Modification date",
		infoName: "ModDate",
		category: "privacy",
		risk: { severity: "low", code: "TIMESTAMP" },
		read: (d) => formatDate(d.getModificationDate()),
	},
];

/** Info key names preserved when keepTimestamps is set. */
export const TIMESTAMP_INFO_NAMES = new Set(["CreationDate", "ModDate"]);

function infoKeyText(name: PDFName): string {
	return name.decodeText();
}

function formatInfoValue(value: PDFObject): string {
	if (value instanceof PDFString || value instanceof PDFHexString) {
		const text = value.decodeText();
		return text.length > 0 ? text : "(empty)";
	}
	const text = value.toString();
	return text.length > 0 ? text : "(empty)";
}

function readStandardInfoValue(
	doc: PDFDocument,
	field: InfoField,
	raw: PDFObject | undefined,
): string | undefined {
	if (raw === undefined) {
		return undefined;
	}
	if (raw instanceof PDFString || raw instanceof PDFHexString) {
		try {
			return field.read(doc);
		} catch {
			// Malformed dates and non-string values still surface their raw text
			// instead of crashing inspection with a raw pdf-lib error.
			return formatInfoValue(raw);
		}
	}
	return formatInfoValue(raw);
}

/**
 * A metadata reference found in the PDF object graph. Keyed `/Metadata` entries
 * carry the owning dictionary and key; reachable unkeyed streams carry the
 * owning container edge; fully orphaned metadata streams carry only the
 * stream reference.
 */
export interface PdfMetadataRef {
	owner?: PDFDict;
	key?: PDFName;
	array?: PDFArray;
	arrayIndex?: number;
	value: PDFObject;
	resolved: PDFObject | undefined;
	location: string;
}

function isMetadataStream(stream: PDFStream): boolean {
	// XMP metadata streams are identified by /Type /Metadata. Bare /Subtype
	// /XML also marks XFA form packets and other XML data streams, so it must
	// not be treated as metadata on its own.
	const type = stream.dict.get(PDFName.of("Type"));
	return type instanceof PDFName && type.decodeText() === "Metadata";
}

function isMetadataStreamObject(
	value: PDFObject | undefined,
): value is PDFStream {
	return value instanceof PDFStream && isMetadataStream(value);
}

function metadataLocationRank(location: string): number {
	if (location === "catalog") {
		return 0;
	}
	const page = /^page (\d+)$/.exec(location);
	if (page?.[1]) {
		return 1000 + Number.parseInt(page[1], 10);
	}
	return 2000;
}

function describeMetadataLocation(
	doc: PDFDocument,
	owner: PDFDict,
	pageNumbers: ReadonlyMap<PDFDict, number>,
): string {
	const page = pageNumbers.get(owner);
	if (page !== undefined) {
		return `page ${page}`;
	}
	if (owner === doc.catalog) {
		return "catalog";
	}
	const type = owner.get(PDFName.of("Type"));
	if (type instanceof PDFName) {
		const name = type.decodeText();
		if (name.length > 0) {
			return `${name} dictionary`;
		}
	}
	return "document dictionary";
}

/**
 * Walk the object graph and collect every `/Metadata` entry, every dictionary
 * or array reference to a metadata stream, and every unkeyed stream object
 * identified by `/Type /Metadata`. All indirect objects are seeded, so an
 * orphaned stream is found and deleted too.
 */
export function collectMetadataRefs(doc: PDFDocument): PdfMetadataRef[] {
	const pageNumbers = new Map<PDFDict, number>();
	for (const [index, page] of doc.getPages().entries()) {
		pageNumbers.set(page.node, index + 1);
	}

	const streamRefs = new Map<PDFStream, PDFRef>();
	for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
		if (object instanceof PDFStream) {
			streamRefs.set(object, ref);
		}
	}

	const refs: PdfMetadataRef[] = [];
	const referencedStreams = new Set<PDFObject>();
	const metadataStreams = new Map<PDFStream, PDFRef | undefined>();
	const pending: PDFObject[] = [];
	const visitedObjects = new Set<PDFObject>();
	const visitedDicts = new Set<PDFDict>();

	const root = doc.context.lookup(doc.context.trailerInfo.Root);
	if (root) {
		pending.push(root);
	}
	const info = getInfoDict(doc);
	if (info) {
		pending.push(info);
	}
	for (const [ref] of doc.context.enumerateIndirectObjects()) {
		pending.push(ref);
	}

	let head = 0;
	while (head < pending.length) {
		const next = pending[head];
		head += 1;
		if (!next) {
			continue;
		}
		let object: PDFObject = next;
		if (object instanceof PDFRef) {
			if (visitedObjects.has(object)) {
				continue;
			}
			visitedObjects.add(object);
			const resolved = doc.context.lookup(object);
			if (!resolved) {
				continue;
			}
			object = resolved;
		}
		if (visitedObjects.has(object)) {
			continue;
		}
		visitedObjects.add(object);

		if (object instanceof PDFArray) {
			const items = object.asArray();
			for (let index = 0; index < items.length; index += 1) {
				const item = items[index];
				if (!item) {
					continue;
				}
				const resolved =
					item instanceof PDFRef ? doc.context.lookup(item) : item;
				if (isMetadataStreamObject(resolved)) {
					refs.push({
						array: object,
						arrayIndex: index,
						value: item,
						resolved,
						location: "unkeyed metadata stream",
					});
					referencedStreams.add(resolved);
				}
				pending.push(item);
			}
			continue;
		}

		let dict: PDFDict;
		if (object instanceof PDFDict) {
			dict = object;
		} else if (object instanceof PDFStream) {
			dict = object.dict;
			if (isMetadataStream(object)) {
				metadataStreams.set(object, streamRefs.get(object));
			}
		} else {
			continue;
		}
		if (visitedDicts.has(dict)) {
			continue;
		}
		visitedDicts.add(dict);

		for (const [key, value] of dict.entries()) {
			const resolved =
				value instanceof PDFRef ? doc.context.lookup(value) : value;
			if (key.asString() === "/Metadata") {
				refs.push({
					owner: dict,
					key,
					value,
					resolved,
					location: describeMetadataLocation(doc, dict, pageNumbers),
				});
				referencedStreams.add(resolved ?? value);
			} else if (isMetadataStreamObject(resolved)) {
				refs.push({
					owner: dict,
					key,
					value,
					resolved,
					location: "unkeyed metadata stream",
				});
				referencedStreams.add(resolved);
			}
			pending.push(value);
		}
	}

	for (const [stream, ref] of metadataStreams) {
		if (referencedStreams.has(stream)) {
			continue;
		}
		refs.push({
			value: ref ?? stream,
			resolved: stream,
			location: "unkeyed metadata stream",
		});
	}

	return refs.sort(
		(a, b) =>
			metadataLocationRank(a.location) - metadataLocationRank(b.location),
	);
}

export interface XmpStreamMetadata {
	location: string;
	byteLength: number;
	creator?: string;
	title?: string;
}

/**
 * Read every XMP `/Metadata` stream reachable in the document, decoding each
 * (possibly Flate-compressed) stream and extracting dc:creator / dc:title.
 * Presence alone is reported even when the packet is unreadable or not a raw
 * stream. A stream referenced from multiple dictionaries is reported once.
 */
export function readXmpStreams(doc: PDFDocument): XmpStreamMetadata[] {
	const streams: XmpStreamMetadata[] = [];
	const seen = new Set<PDFObject>();
	for (const ref of collectMetadataRefs(doc)) {
		const target = ref.resolved ?? ref.value;
		if (seen.has(target)) {
			continue;
		}
		seen.add(target);
		const stream =
			ref.resolved instanceof PDFRawStream ? ref.resolved : undefined;
		if (!stream) {
			streams.push({ location: ref.location, byteLength: 0 });
			continue;
		}
		const decoded = decodePDFRawStream(stream).decode();
		const text = new TextDecoder("utf-8", { fatal: false }).decode(decoded);
		streams.push({
			location: ref.location,
			byteLength: decoded.length,
			creator: extractXmpField(text, "creator"),
			title: extractXmpField(text, "title"),
		});
	}
	return streams;
}

/**
 * Pull a Dublin Core field value out of an XMP packet. Uses the XML parser
 * first (the documented `onErrorStopParsing` guard prevents runaway loops on
 * malformed XML); falls back to a targeted regex when parsing fails.
 */
function extractXmpField(
	xml: string,
	local: "creator" | "title",
): string | undefined {
	try {
		const parsed = new DOMParser({
			onError: onErrorStopParsing,
		}).parseFromString(xml, "application/xml");
		const el = parsed.getElementsByTagName(`dc:${local}`)[0];
		const text = el?.textContent?.trim();
		if (text && text.length > 0) {
			return text;
		}
	} catch {
		// Malformed XML: fall through to the regex path below.
	}
	const match = new RegExp(
		`<dc:${local}>[\\s\\S]*?<rdf:li[^>]*>([\\s\\S]*?)</rdf:li>`,
	).exec(xml);
	const value = match?.[1]?.trim();
	return value && value.length > 0 ? value : undefined;
}

/**
 * Count digital signatures and embedded images in the object graph. Signatures
 * are `/Type /Sig` objects (or an AcroForm with the SignaturesExist SigFlag);
 * images are `/Subtype /Image` XObjects. Stripping metadata invalidates the
 * former and does not touch the latter: both drive strip warnings.
 */
export function scanFeatures(doc: PDFDocument): {
	signatures: number;
	images: number;
} {
	let signatures = 0;
	let images = 0;
	for (const [, obj] of doc.context.enumerateIndirectObjects()) {
		const dict =
			obj instanceof PDFStream
				? obj.dict
				: obj instanceof PDFDict
					? obj
					: undefined;
		if (!dict) {
			continue;
		}
		const type = dict.get(PDFName.of("Type"));
		if (type instanceof PDFName && type.asString() === "/Sig") {
			signatures += 1;
		}
		const subtype = dict.get(PDFName.of("Subtype"));
		if (subtype instanceof PDFName && subtype.asString() === "/Image") {
			images += 1;
		}
	}
	if (signatures === 0) {
		const acro = doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
		const flags = acro?.get(PDFName.of("SigFlags"));
		if (flags instanceof PDFNumber && (flags.asNumber() & 1) !== 0) {
			signatures = 1;
		}
	}
	return { signatures, images };
}

/** Produce all report entries for a loaded PDF: Info dict, XMP, signatures. */
export function readPdfEntries(doc: PDFDocument): Entry[] {
	const entries: Entry[] = [];
	const info = getInfoDict(doc);
	const standardNames = new Set(INFO_FIELDS.map((f) => f.infoName));

	if (info) {
		const rawInfo = new Map<string, PDFObject>();
		for (const [name, value] of info.entries()) {
			const resolved =
				value instanceof PDFRef ? (doc.context.lookup(value) ?? value) : value;
			rawInfo.set(infoKeyText(name), resolved);
		}
		for (const f of INFO_FIELDS) {
			if (!rawInfo.has(f.infoName)) {
				continue;
			}
			const raw = rawInfo.get(f.infoName);
			const value = readStandardInfoValue(doc, f, raw);
			if (value === undefined) {
				continue;
			}
			entries.push({
				id: f.id,
				category: f.category,
				key: f.key,
				label: f.label,
				value: value.length > 0 ? value : "(empty)",
				...(f.risk ? { risk: f.risk } : {}),
			});
		}
		for (const [name, raw] of rawInfo) {
			if (standardNames.has(name)) {
				continue;
			}
			entries.push({
				id: `custom.${name}`,
				category: "privacy",
				key: "custom",
				label: `Custom property (${name})`,
				value: formatInfoValue(raw),
				risk: { severity: "medium", code: "CUSTOM_PROPERTY" },
			});
		}
	}

	const xmpStreams = readXmpStreams(doc);
	for (const [index, xmp] of xmpStreams.entries()) {
		const suffix = index === 0 ? "" : `.${index + 1}`;
		const locationSuffix =
			xmp.location === "catalog" ? "" : ` (${xmp.location})`;
		entries.push({
			id: `xmp.metadata${suffix}`,
			category: "privacy",
			key: "xmp",
			label: `XMP metadata packet${locationSuffix}`,
			value:
				xmp.byteLength > 0 ? `present (${xmp.byteLength} bytes)` : "present",
			risk: { severity: "low", code: "XMP_METADATA" },
		});
		if (xmp.creator) {
			entries.push({
				id: `author.xmp${suffix}`,
				category: "privacy",
				key: "author.name",
				label: `Author (XMP${locationSuffix ? `, ${xmp.location}` : ""})`,
				value: xmp.creator,
				risk: { severity: "high", code: "AUTHOR_IDENTITY" },
			});
		}
		if (xmp.title) {
			entries.push({
				id: `title.xmp${suffix}`,
				category: "privacy",
				key: "title",
				label: `Title (XMP${locationSuffix ? `, ${xmp.location}` : ""})`,
				value: xmp.title,
				risk: { severity: "low", code: "DESCRIPTIVE_METADATA" },
			});
		}
	}

	const { signatures } = scanFeatures(doc);
	if (signatures > 0) {
		entries.push({
			id: "signature",
			category: "provenance",
			key: "signature",
			label: "Digital signature",
			value: `present (${signatures})`,
		});
	}

	return entries;
}

/** Build a complete inventory from the PDF Info dictionary and page tree. */
function buildAllTags(doc: PDFDocument): RawTag[] {
	const allTags: RawTag[] = [];
	const info = getInfoDict(doc);
	if (info) {
		for (const [name, object] of info.entries()) {
			const key = infoKeyText(name);
			const value =
				object instanceof PDFString || object instanceof PDFHexString
					? object.decodeText()
					: object.toString();
			if (value.length > 0) {
				allTags.push({ group: "Info", key, label: key, value });
			}
		}
	}
	allTags.push({
		group: "Structure",
		key: "PageCount",
		label: "Page count",
		value: String(doc.getPageCount()),
	});
	return allTags;
}

/** Load and read entries in one step. */
export async function inspectPdf(
	bytes: Uint8Array,
): Promise<{ entries: Entry[]; allTags: RawTag[] }> {
	const doc = await loadPdf(bytes);
	try {
		return { entries: readPdfEntries(doc), allTags: buildAllTags(doc) };
	} catch (err) {
		if (err instanceof CoreError) {
			throw err;
		}
		throw new CoreError(
			"INVALID_STRUCTURE",
			`PDF metadata could not be read: ${(err as Error).message}`,
		);
	}
}
