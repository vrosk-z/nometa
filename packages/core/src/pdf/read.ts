import { DOMParser, onErrorStopParsing } from "@xmldom/xmldom";
import {
	decodePDFRawStream,
	PDFDict,
	type PDFDocument,
	PDFDocument as PDFDocumentClass,
	PDFHexString,
	PDFName,
	PDFNumber,
	PDFRawStream,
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

interface XmpMetadata {
	byteLength: number;
	creator?: string;
	title?: string;
}

/**
 * Read the catalog `/Metadata` XMP packet, if present. Decodes the (possibly
 * Flate-compressed) stream and extracts dc:creator / dc:title. Presence alone is
 * reported even when the packet is unreadable.
 */
export function readXmp(doc: PDFDocument): XmpMetadata | undefined {
	const key = PDFName.of("Metadata");
	if (!doc.catalog.has(key)) {
		return undefined;
	}
	const stream = doc.catalog.lookupMaybe(key, PDFStream);
	if (!(stream instanceof PDFRawStream)) {
		return { byteLength: 0 };
	}
	const decoded = decodePDFRawStream(stream).decode();
	const text = new TextDecoder("utf-8", { fatal: false }).decode(decoded);
	return {
		byteLength: decoded.length,
		creator: extractXmpField(text, "creator"),
		title: extractXmpField(text, "title"),
	};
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
 * former and does not touch the latter — both drive strip warnings.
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

	for (const f of INFO_FIELDS) {
		const value = f.read(doc);
		if (value !== undefined && value.length > 0) {
			entries.push({
				id: f.id,
				category: f.category,
				key: f.key,
				label: f.label,
				value,
				...(f.risk ? { risk: f.risk } : {}),
			});
		}
	}

	const xmp = readXmp(doc);
	if (xmp) {
		entries.push({
			id: "xmp.metadata",
			category: "privacy",
			key: "xmp",
			label: "XMP metadata packet",
			value:
				xmp.byteLength > 0 ? `present (${xmp.byteLength} bytes)` : "present",
			risk: { severity: "low", code: "XMP_METADATA" },
		});
		if (xmp.creator) {
			entries.push({
				id: "author.xmp",
				category: "privacy",
				key: "author.name",
				label: "Author (XMP)",
				value: xmp.creator,
				risk: { severity: "high", code: "AUTHOR_IDENTITY" },
			});
		}
		if (xmp.title) {
			entries.push({
				id: "title.xmp",
				category: "privacy",
				key: "title",
				label: "Title (XMP)",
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
			const key = name.asString().replace(/^\//, "");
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
	return { entries: readPdfEntries(doc), allTags: buildAllTags(doc) };
}
