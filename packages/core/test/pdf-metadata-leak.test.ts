import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
	decodePDFRawStream,
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFHexString,
	PDFName,
	PDFNumber,
	type PDFObject,
	PDFRawStream,
	PDFString,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { CoreError } from "../src/errors.js";
import { clean, edit, inspect } from "../src/index.js";
import { pdfModule } from "../src/pdf/index.js";
import {
	CleanOptionsSchema,
	type ResolvedCleanOptions,
} from "../src/report.js";

function findBinary(name: string, candidates: string[]): string | undefined {
	for (const candidate of candidates) {
		if (existsSync(candidate)) {
			return candidate;
		}
	}
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		if (!dir) continue;
		const full = join(dir, name);
		if (existsSync(full)) {
			return full;
		}
	}
	return undefined;
}

const PDFINFO = findBinary("pdfinfo", ["/usr/bin/pdfinfo"]);
const GHOSTSCRIPT = findBinary("gs", ["/usr/bin/gs"]);

const SENTINELS = {
	title: "SENTINEL_PDF_TITLE",
	author: "SENTINEL_PDF_AUTHOR",
	subject: "SENTINEL_PDF_SUBJECT",
	company: "SENTINEL_PDF_COMPANY",
	client: "SENTINEL_PDF_CLIENT",
	note: "SENTINEL_PDF_CUSTOM_NOTE",
	pageAuthor: "SENTINEL_PAGE_XMP_AUTHOR",
	pageTitle: "SENTINEL_PAGE_XMP_TITLE",
	pageDescription: "SENTINEL_PAGE_XMP_DESCRIPTION",
	catalogAuthor: "SENTINEL_CATALOG_XMP_AUTHOR",
	catalogTitle: "SENTINEL_CATALOG_XMP_TITLE",
	extraAuthor: "SENTINEL_EXTRA_XMP_AUTHOR",
	extraTitle: "SENTINEL_EXTRA_XMP_TITLE",
	unkeyedAuthor: "SENTINEL_UNKEYED_XMP_AUTHOR",
	unkeyedTitle: "SENTINEL_UNKEYED_XMP_TITLE",
	attachedAuthor: "SENTINEL_ATTACHED_XMP_AUTHOR",
	attachedTitle: "SENTINEL_ATTACHED_XMP_TITLE",
	xmlData: "SENTINEL_XFA_DATA_XML",
	indirectAuthor: "SENTINEL_INDIRECT_AUTHOR",
	orphanStream: "SENTINEL_ORPHAN_STREAM",
	annotAuthor: "SENTINEL_ANNOT_AUTHOR",
	annotContents: "SENTINEL_ANNOT_CONTENTS",
	annotSubject: "SENTINEL_ANNOT_SUBJECT",
	annotDate: "SENTINEL_ANNOT_DATE",
	annotName: "SENTINEL_ANNOT_NAME",
	fieldName: "SENTINEL_FIELD_NAME_KEEP",
	fieldTooltip: "SENTINEL_FIELD_TOOLTIP",
	fieldMapping: "SENTINEL_FIELD_MAPPING",
	widgetContents: "SENTINEL_WIDGET_CONTENTS",
	widgetRichContents: "SENTINEL_WIDGET_RICH_CONTENTS",
	widgetSubject: "SENTINEL_WIDGET_SUBJECT",
	widgetDate: "SENTINEL_WIDGET_DATE",
	widgetCreated: "SENTINEL_WIDGET_CREATED",
	widgetName: "SENTINEL_WIDGET_NAME",
};

const encoder = new TextEncoder();

function resolveOptions(
	partial: Partial<ResolvedCleanOptions> = {},
): ResolvedCleanOptions {
	return CleanOptionsSchema.parse(partial);
}

function xmpPacket(fields: {
	creator: string;
	title: string;
	description: string;
}): Uint8Array {
	const xml = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
   xmlns:dc="http://purl.org/dc/elements/1.1/"
   xmlns:xmp="http://ns.adobe.com/xap/1.0/">
   <dc:creator><rdf:Seq><rdf:li>${fields.creator}</rdf:li></rdf:Seq></dc:creator>
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${fields.title}</rdf:li></rdf:Alt></dc:title>
   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${fields.description}</rdf:li></rdf:Alt></dc:description>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
	return encoder.encode(xml);
}

function metadataStream(doc: PDFDocument, packet: Uint8Array) {
	return doc.context.register(
		doc.context.stream(packet, {
			Type: PDFName.of("Metadata"),
			Subtype: PDFName.of("XML"),
		}),
	);
}

function infoDict(doc: PDFDocument): PDFDict {
	const info = doc.context.lookup(doc.context.trailerInfo.Info);
	if (!(info instanceof PDFDict)) {
		throw new Error("expected an Info dictionary");
	}
	return info;
}

function clearDefaultInfo(doc: PDFDocument): void {
	const info = infoDict(doc);
	for (const key of info.keys()) {
		info.delete(key);
	}
}

async function buildCustomInfoPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	doc.addPage();
	clearDefaultInfo(doc);
	const info = infoDict(doc);
	info.set(PDFName.of("Title"), PDFHexString.fromText(SENTINELS.title));
	info.set(PDFName.of("Author"), PDFHexString.fromText(SENTINELS.author));
	info.set(PDFName.of("Subject"), PDFHexString.fromText(SENTINELS.subject));
	info.set(PDFName.of("Company"), PDFHexString.fromText(SENTINELS.company));
	info.set(PDFName.of("Client"), PDFHexString.fromText(SENTINELS.client));
	info.set(PDFName.of("CustomNote"), PDFHexString.fromText(SENTINELS.note));
	info.set(PDFName.of("ReviewCount"), PDFNumber.of(7));
	info.set(
		PDFName.of("CreationDate"),
		PDFString.fromDate(new Date("2020-01-02T03:04:05Z")),
	);
	info.set(
		PDFName.of("ModDate"),
		PDFString.fromDate(new Date("2021-06-07T08:09:10Z")),
	);
	return doc.save({ useObjectStreams: false });
}

async function buildPageXmpPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	clearDefaultInfo(doc);
	const page = doc.addPage();
	page.node.set(
		PDFName.of("Metadata"),
		metadataStream(
			doc,
			xmpPacket({
				creator: SENTINELS.pageAuthor,
				title: SENTINELS.pageTitle,
				description: SENTINELS.pageDescription,
			}),
		),
	);
	return doc.save({ useObjectStreams: false });
}

async function buildMultiXmpPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	clearDefaultInfo(doc);
	const page = doc.addPage();
	doc.catalog.set(
		PDFName.of("Metadata"),
		metadataStream(
			doc,
			xmpPacket({
				creator: SENTINELS.catalogAuthor,
				title: SENTINELS.catalogTitle,
				description: SENTINELS.catalogTitle,
			}),
		),
	);
	page.node.set(
		PDFName.of("Metadata"),
		metadataStream(
			doc,
			xmpPacket({
				creator: SENTINELS.pageAuthor,
				title: SENTINELS.pageTitle,
				description: SENTINELS.pageDescription,
			}),
		),
	);
	const extra = doc.context.obj({
		Metadata: metadataStream(
			doc,
			xmpPacket({
				creator: SENTINELS.extraAuthor,
				title: SENTINELS.extraTitle,
				description: SENTINELS.extraTitle,
			}),
		),
	});
	doc.catalog.set(PDFName.of("PieceInfo"), extra);
	return doc.save({ useObjectStreams: false });
}

async function buildCombinedPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	clearDefaultInfo(doc);
	const page = doc.addPage();
	const info = infoDict(doc);
	info.set(PDFName.of("Title"), PDFHexString.fromText(SENTINELS.title));
	info.set(PDFName.of("Author"), PDFHexString.fromText(SENTINELS.author));
	info.set(PDFName.of("Company"), PDFHexString.fromText(SENTINELS.company));
	info.set(
		PDFName.of("CreationDate"),
		PDFString.fromDate(new Date("2020-01-02T03:04:05Z")),
	);
	info.set(
		PDFName.of("ModDate"),
		PDFString.fromDate(new Date("2021-06-15T16:17:18Z")),
	);
	page.node.set(
		PDFName.of("Metadata"),
		metadataStream(
			doc,
			xmpPacket({
				creator: SENTINELS.pageAuthor,
				title: SENTINELS.pageTitle,
				description: SENTINELS.pageDescription,
			}),
		),
	);
	return doc.save({ useObjectStreams: false });
}

async function buildUnkeyedXmpPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	clearDefaultInfo(doc);
	doc.addPage();
	// Registered in the context, but not referenced by any /Metadata key.
	doc.context.register(
		doc.context.stream(
			xmpPacket({
				creator: SENTINELS.unkeyedAuthor,
				title: SENTINELS.unkeyedTitle,
				description: SENTINELS.unkeyedTitle,
			}),
			{ Type: PDFName.of("Metadata"), Subtype: PDFName.of("XML") },
		),
	);
	// Reachable metadata stream attached under a non-Metadata dictionary key.
	doc.catalog.set(
		PDFName.of("CustomAuxStream"),
		metadataStream(
			doc,
			xmpPacket({
				creator: SENTINELS.attachedAuthor,
				title: SENTINELS.attachedTitle,
				description: SENTINELS.attachedTitle,
			}),
		),
	);
	return doc.save({ useObjectStreams: false });
}

async function buildXmlDataStreamPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	clearDefaultInfo(doc);
	doc.addPage();
	const xfaRef = doc.context.register(
		doc.context.stream(
			encoder.encode(
				`<xfa:data><value>${SENTINELS.xmlData}</value></xfa:data>`,
			),
			{ Subtype: PDFName.of("XML") },
		),
	);
	const acroForm = doc.context.obj({ Fields: [], XFA: xfaRef });
	doc.catalog.set(PDFName.of("AcroForm"), acroForm);
	return doc.save({ useObjectStreams: false });
}

async function buildMalformedDatePdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	clearDefaultInfo(doc);
	doc.addPage();
	const info = infoDict(doc);
	info.set(PDFName.of("Author"), PDFHexString.fromText(SENTINELS.author));
	info.set(PDFName.of("CreationDate"), PDFString.of("NOT_A_DATE"));
	info.set(PDFName.of("ModDate"), PDFString.of("ALSO_NOT_A_DATE"));
	return doc.save({ useObjectStreams: false });
}

async function buildIndirectAndOrphanPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	clearDefaultInfo(doc);
	doc.addPage();
	const info = infoDict(doc);
	info.set(
		PDFName.of("Author"),
		doc.context.register(PDFString.of(SENTINELS.indirectAuthor)),
	);
	doc.context.register(
		doc.context.stream(
			encoder.encode(`orphan stream payload ${SENTINELS.orphanStream}`),
			{},
		),
	);
	return doc.save({ useObjectStreams: false });
}

async function buildAnnotationFormPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	clearDefaultInfo(doc);
	const page = doc.addPage();
	const annotRef = doc.context.register(
		doc.context.obj({
			Type: PDFName.of("Annot"),
			Subtype: PDFName.of("Text"),
			Rect: [72, 600, 96, 624],
			T: PDFHexString.fromText(SENTINELS.annotAuthor),
			Contents: PDFHexString.fromText(SENTINELS.annotContents),
			Subj: PDFHexString.fromText(SENTINELS.annotSubject),
			M: PDFString.of(SENTINELS.annotDate),
			NM: PDFHexString.fromText(SENTINELS.annotName),
		}),
	);
	page.node.set(PDFName.of("Annots"), doc.context.obj([annotRef]));
	const fieldRef = doc.context.register(
		doc.context.obj({
			Type: PDFName.of("Annot"),
			Subtype: PDFName.of("Widget"),
			FT: PDFName.of("Tx"),
			T: PDFHexString.fromText(SENTINELS.fieldName),
			TU: PDFHexString.fromText(SENTINELS.fieldTooltip),
			TM: PDFHexString.fromText(SENTINELS.fieldMapping),
			Contents: PDFHexString.fromText(SENTINELS.widgetContents),
			RC: PDFHexString.fromText(SENTINELS.widgetRichContents),
			Subj: PDFHexString.fromText(SENTINELS.widgetSubject),
			M: PDFString.of(SENTINELS.widgetDate),
			CreationDate: PDFString.of(SENTINELS.widgetCreated),
			NM: PDFHexString.fromText(SENTINELS.widgetName),
			Rect: [72, 500, 200, 520],
			P: page.ref,
		}),
	);
	page.node.set(PDFName.of("Annots"), doc.context.obj([annotRef, fieldRef]));
	doc.catalog.set(
		PDFName.of("AcroForm"),
		doc.context.obj({ Fields: [fieldRef] }),
	);
	return doc.save({ useObjectStreams: false });
}

async function buildCorruptXmpStreamPdf(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	clearDefaultInfo(doc);
	doc.addPage();
	const stream = doc.context.stream(encoder.encode("not-flate-data"), {
		Type: PDFName.of("Metadata"),
		Subtype: PDFName.of("XML"),
		Filter: PDFName.of("FlateDecode"),
	});
	doc.catalog.set(PDFName.of("Metadata"), doc.context.register(stream));
	return doc.save({ useObjectStreams: false });
}

function bufferContains(haystack: Uint8Array, needle: string): boolean {
	if (needle.length === 0) return true;
	outer: for (let i = 0; i + needle.length <= haystack.length; i += 1) {
		for (let j = 0; j < needle.length; j += 1) {
			if (haystack[i + j] !== needle.charCodeAt(j)) continue outer;
		}
		return true;
	}
	return false;
}

function utf16BeHex(text: string): string {
	let hex = "FEFF";
	for (const ch of text) {
		hex += ch.charCodeAt(0).toString(16).padStart(4, "0");
	}
	return hex.toUpperCase();
}

function pdfContainsSentinel(bytes: Uint8Array, text: string): boolean {
	if (bufferContains(bytes, text)) return true;
	const raw = new TextDecoder("latin1").decode(bytes).toUpperCase();
	return raw.includes(utf16BeHex(text));
}

async function pdfGraphContains(
	bytes: Uint8Array,
	text: string,
): Promise<boolean> {
	if (pdfContainsSentinel(bytes, text)) {
		return true;
	}
	const doc = await PDFDocument.load(bytes, {
		updateMetadata: false,
		ignoreEncryption: true,
	});
	const pending: PDFObject[] = [];
	for (const [, object] of doc.context.enumerateIndirectObjects()) {
		pending.push(object);
	}
	const seen = new Set<PDFObject>();
	while (pending.length > 0) {
		const object = pending.pop();
		if (!object || seen.has(object)) {
			continue;
		}
		seen.add(object);
		if (object instanceof PDFString || object instanceof PDFHexString) {
			if (object.decodeText().includes(text)) {
				return true;
			}
		} else if (object instanceof PDFName) {
			if (object.decodeText().includes(text)) {
				return true;
			}
		} else if (object instanceof PDFArray) {
			for (const item of object.asArray()) {
				pending.push(item);
			}
		} else if (object instanceof PDFDict) {
			for (const [, value] of object.entries()) {
				pending.push(value);
			}
		} else if (object instanceof PDFRawStream) {
			for (const [, value] of object.dict.entries()) {
				pending.push(value);
			}
			try {
				const decoded = decodePDFRawStream(object).decode();
				if (new TextDecoder("latin1").decode(decoded).includes(text)) {
					return true;
				}
			} catch {
				// Some test streams may use filters this helper cannot decode.
			}
		} else if (object.toString().includes(text)) {
			return true;
		}
	}
	return false;
}

describe("pdf custom Info keys", () => {
	it("reports every Info key, including custom keys with stable ids and labels", async () => {
		const { entries } = await pdfModule.inspect(await buildCustomInfoPdf());
		const ids = entries.map((e) => e.id);
		expect(new Set(ids).size).toBe(ids.length);

		const byId = new Map(entries.map((e) => [e.id, e]));
		expect(byId.get("title")?.value).toBe(SENTINELS.title);
		expect(byId.get("author.name")?.value).toBe(SENTINELS.author);
		expect(byId.get("subject")?.value).toBe(SENTINELS.subject);

		const company = byId.get("custom.Company");
		expect(company?.category).toBe("privacy");
		expect(company?.key).toBe("custom");
		expect(company?.label).toBe("Custom property (Company)");
		expect(company?.value).toBe(SENTINELS.company);
		expect(company?.risk?.severity).toBe("medium");

		expect(byId.get("custom.Client")?.value).toBe(SENTINELS.client);
		expect(byId.get("custom.CustomNote")?.value).toBe(SENTINELS.note);
		expect(byId.get("custom.ReviewCount")?.value).toBe("7");
	});

	it("strips every custom Info key and reports each removal", async () => {
		const input = await buildCustomInfoPdf();
		const result = await pdfModule.strip(input, resolveOptions());

		for (const sentinel of [
			SENTINELS.title,
			SENTINELS.author,
			SENTINELS.subject,
			SENTINELS.company,
			SENTINELS.client,
			SENTINELS.note,
		]) {
			expect(
				pdfContainsSentinel(result.bytes, sentinel),
				`sentinel ${sentinel} still present`,
			).toBe(false);
		}
		expect(bufferContains(result.bytes, "ReviewCount")).toBe(false);

		const removedIds = new Set(result.removed.map((e) => e.id));
		expect(removedIds.has("title")).toBe(true);
		expect(removedIds.has("custom.Company")).toBe(true);
		expect(removedIds.has("custom.Client")).toBe(true);
		expect(removedIds.has("custom.CustomNote")).toBe(true);
		expect(removedIds.has("custom.ReviewCount")).toBe(true);

		const after = await pdfModule.inspect(result.bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
		const verify = await pdfModule.verify(result.bytes);
		expect(verify.verified).toBe(true);
		expect(verify.leftovers).toHaveLength(0);
	});

	it("clean() verifies only once custom Info keys and page XMP are gone", async () => {
		const dirty = await buildCombinedPdf();
		expect((await pdfModule.verify(dirty)).verified).toBe(false);

		const { bytes, receipt } = await clean(dirty);
		expect(receipt.verified).toBe(true);
		expect(receipt.removed.some((e) => e.id === "custom.Company")).toBe(true);
		expect(receipt.removed.some((e) => e.key === "xmp")).toBe(true);
		expect(bufferContains(bytes, SENTINELS.pageAuthor)).toBe(false);

		const verify = await pdfModule.verify(bytes);
		expect(verify.verified).toBe(true);
		expect(verify.leftovers).toHaveLength(0);
	});
});

describe("pdf XMP streams anywhere in the object graph", () => {
	it("reports and removes a page-level XMP stream", async () => {
		const input = await buildPageXmpPdf();
		expect(bufferContains(input, SENTINELS.pageAuthor)).toBe(true);

		const { entries } = await pdfModule.inspect(input);
		const xmp = entries.find((e) => e.key === "xmp");
		expect(xmp?.category).toBe("privacy");
		expect(xmp?.label).toBe("XMP metadata packet (page 1)");
		expect(xmp?.value).toMatch(/^present \(\d+ bytes\)$/);
		expect(entries.find((e) => e.id === "author.xmp")?.value).toBe(
			SENTINELS.pageAuthor,
		);
		expect(entries.find((e) => e.id === "title.xmp")?.value).toBe(
			SENTINELS.pageTitle,
		);

		const dirtyVerify = await pdfModule.verify(input);
		expect(dirtyVerify.verified).toBe(false);
		expect(dirtyVerify.leftovers.some((e) => e.key === "xmp")).toBe(true);

		const result = await pdfModule.strip(input, resolveOptions());
		for (const sentinel of [
			SENTINELS.pageAuthor,
			SENTINELS.pageTitle,
			SENTINELS.pageDescription,
		]) {
			expect(bufferContains(result.bytes, sentinel)).toBe(false);
		}
		expect(bufferContains(result.bytes, "xpacket")).toBe(false);
		expect(result.removed.some((e) => e.key === "xmp")).toBe(true);

		const after = await pdfModule.inspect(result.bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
		const verify = await pdfModule.verify(result.bytes);
		expect(verify.verified).toBe(true);
	});

	it("finds XMP on the catalog, a page, and a nested dictionary", async () => {
		const input = await buildMultiXmpPdf();
		const { entries } = await pdfModule.inspect(input);
		const xmpEntries = entries.filter((e) => e.key === "xmp");
		expect(xmpEntries).toHaveLength(3);
		expect(new Set(xmpEntries.map((e) => e.id)).size).toBe(3);

		const authors = entries
			.filter((e) => e.id.startsWith("author.xmp"))
			.map((e) => e.value);
		expect(authors).toEqual([
			SENTINELS.catalogAuthor,
			SENTINELS.pageAuthor,
			SENTINELS.extraAuthor,
		]);

		const result = await pdfModule.strip(input, resolveOptions());
		for (const sentinel of [
			SENTINELS.catalogAuthor,
			SENTINELS.catalogTitle,
			SENTINELS.pageAuthor,
			SENTINELS.pageTitle,
			SENTINELS.extraAuthor,
			SENTINELS.extraTitle,
		]) {
			expect(bufferContains(result.bytes, sentinel)).toBe(false);
		}
		expect(bufferContains(result.bytes, "xpacket")).toBe(false);

		const verify = await pdfModule.verify(result.bytes);
		expect(verify.verified).toBe(true);
	});
});

describe("pdf keepTimestamps and edit inheritance", () => {
	it("keeps only CreationDate/ModDate while clearing custom Info and XMP", async () => {
		const input = await buildCombinedPdf();
		const result = await pdfModule.strip(
			input,
			resolveOptions({ keepTimestamps: true }),
		);

		expect(pdfContainsSentinel(result.bytes, SENTINELS.title)).toBe(false);
		expect(pdfContainsSentinel(result.bytes, SENTINELS.author)).toBe(false);
		expect(pdfContainsSentinel(result.bytes, SENTINELS.company)).toBe(false);
		expect(bufferContains(result.bytes, SENTINELS.pageAuthor)).toBe(false);
		expect(bufferContains(result.bytes, "xpacket")).toBe(false);

		const after = await pdfModule.inspect(result.bytes);
		const byKey = new Map(after.entries.map((e) => [e.key, e]));
		expect(byKey.get("timestamp.creation")?.value).toBe(
			"2020-01-02T03:04:05.000Z",
		);
		expect(byKey.get("timestamp.modification")?.value).toBe(
			"2021-06-15T16:17:18.000Z",
		);
		expect(after.entries.some((e) => e.key === "custom")).toBe(false);
		expect(after.entries.some((e) => e.key === "xmp")).toBe(false);

		const kept = result.retained
			.filter((e) => e.retainReason === "user-choice")
			.map((e) => e.key)
			.sort();
		expect(kept).toEqual(["timestamp.creation", "timestamp.modification"]);
		expect(result.removed.some((e) => e.key.startsWith("timestamp."))).toBe(
			false,
		);
		expect(
			(
				await pdfModule.verify(
					result.bytes,
					resolveOptions({ keepTimestamps: true }),
				)
			).verified,
		).toBe(true);

		const defaultResult = await pdfModule.strip(input, resolveOptions());
		const defaultAfter = await pdfModule.inspect(defaultResult.bytes);
		expect(
			defaultAfter.entries.filter((e) => e.category === "privacy"),
		).toHaveLength(0);
		expect((await pdfModule.verify(defaultResult.bytes)).verified).toBe(true);
	});

	it("edit() strips custom Info and page-level XMP before writing fields", async () => {
		const input = await buildCombinedPdf();
		const { bytes, receipt } = await edit(input, [
			{ key: "title", value: "EDITED_PDF_TITLE" },
		]);
		expect(receipt.verified).toBe(true);

		expect(pdfContainsSentinel(bytes, SENTINELS.author)).toBe(false);
		expect(pdfContainsSentinel(bytes, SENTINELS.company)).toBe(false);
		expect(bufferContains(bytes, SENTINELS.pageAuthor)).toBe(false);
		expect(bufferContains(bytes, SENTINELS.pageTitle)).toBe(false);
		expect(bufferContains(bytes, "xpacket")).toBe(false);

		const report = await inspect(bytes);
		const privacy = report.entries
			.filter((e) => e.category === "privacy")
			.map((e) => e.key)
			.sort();
		expect(privacy).toEqual(["title"]);
		expect(report.entries.find((e) => e.key === "title")?.value).toBe(
			"EDITED_PDF_TITLE",
		);
		expect(
			receipt.retained
				.filter((e) => e.retainReason === "user-edit")
				.map((e) => e.key),
		).toEqual(["title"]);
	});

	it("clean() verifies keepTimestamps output with no VERIFY_LEFTOVER warnings", async () => {
		const input = await buildCombinedPdf();
		const kept = await clean(input, { keepTimestamps: true });
		expect(kept.receipt.verified).toBe(true);
		expect(
			kept.receipt.warnings.some((w) => w.startsWith("VERIFY_LEFTOVER")),
		).toBe(false);
		expect(pdfContainsSentinel(kept.bytes, SENTINELS.company)).toBe(false);
		expect(bufferContains(kept.bytes, SENTINELS.pageAuthor)).toBe(false);

		const keptReport = await inspect(kept.bytes);
		const keptKeys = keptReport.entries
			.filter((e) => e.category === "privacy")
			.map((e) => e.key)
			.sort();
		expect(keptKeys).toEqual(["timestamp.creation", "timestamp.modification"]);
		expect(
			kept.receipt.retained
				.filter((e) => e.retainReason === "user-choice")
				.map((e) => e.key)
				.sort(),
		).toEqual(["timestamp.creation", "timestamp.modification"]);

		const cleaned = await clean(input, { keepTimestamps: false });
		expect(cleaned.receipt.verified).toBe(true);
		expect(
			cleaned.receipt.warnings.some((w) => w.startsWith("VERIFY_LEFTOVER")),
		).toBe(false);
		const cleanedReport = await inspect(cleaned.bytes);
		expect(
			cleanedReport.entries.filter((e) => e.category === "privacy"),
		).toHaveLength(0);
		expect(
			cleanedReport.entries.some((e) => e.key.startsWith("timestamp.")),
		).toBe(false);
	});

	it("edit() verifies keepTimestamps output without VERIFY_LEFTOVER warnings", async () => {
		const input = await buildCombinedPdf();
		const { bytes, receipt } = await edit(
			input,
			[{ key: "title", value: "EDITED_KEEP_TIMESTAMPS" }],
			{ keepTimestamps: true },
		);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings.some((w) => w.startsWith("VERIFY_LEFTOVER"))).toBe(
			false,
		);
		expect(bufferContains(bytes, SENTINELS.pageAuthor)).toBe(false);
		expect(pdfContainsSentinel(bytes, SENTINELS.company)).toBe(false);

		const report = await inspect(bytes);
		const privacyKeys = report.entries
			.filter((e) => e.category === "privacy")
			.map((e) => e.key)
			.sort();
		expect(privacyKeys).toEqual([
			"timestamp.creation",
			"timestamp.modification",
			"title",
		]);
		expect(report.entries.find((e) => e.key === "title")?.value).toBe(
			"EDITED_KEEP_TIMESTAMPS",
		);
		expect(
			receipt.retained
				.filter((e) => e.retainReason === "user-choice")
				.map((e) => e.key)
				.sort(),
		).toEqual(["timestamp.creation", "timestamp.modification"]);
	});
});

describe("pdf unkeyed XMP streams and malformed values", () => {
	it("reports and removes unkeyed metadata streams from the context", async () => {
		const input = await buildUnkeyedXmpPdf();
		expect(bufferContains(input, SENTINELS.unkeyedAuthor)).toBe(true);
		expect(bufferContains(input, SENTINELS.attachedAuthor)).toBe(true);

		const { entries } = await pdfModule.inspect(input);
		const xmpEntries = entries.filter((e) => e.key === "xmp");
		expect(xmpEntries).toHaveLength(2);
		expect(new Set(xmpEntries.map((e) => e.id)).size).toBe(2);
		for (const xmp of xmpEntries) {
			expect(xmp.category).toBe("privacy");
			expect(xmp.label).toContain("unkeyed metadata stream");
		}
		const authors = entries
			.filter((e) => e.id.startsWith("author.xmp"))
			.map((e) => e.value)
			.sort();
		expect(authors).toEqual(
			[SENTINELS.attachedAuthor, SENTINELS.unkeyedAuthor].sort(),
		);

		const dirtyVerify = await pdfModule.verify(input);
		expect(dirtyVerify.verified).toBe(false);
		expect(dirtyVerify.leftovers.filter((e) => e.key === "xmp")).toHaveLength(
			2,
		);

		const { bytes, receipt } = await clean(input);
		expect(receipt.verified).toBe(true);
		expect(receipt.removed.filter((e) => e.key === "xmp")).toHaveLength(2);
		expect(bufferContains(bytes, SENTINELS.unkeyedAuthor)).toBe(false);
		expect(bufferContains(bytes, SENTINELS.unkeyedTitle)).toBe(false);
		expect(bufferContains(bytes, SENTINELS.attachedAuthor)).toBe(false);
		expect(bufferContains(bytes, SENTINELS.attachedTitle)).toBe(false);
		expect(bufferContains(bytes, "xpacket")).toBe(false);
		expect(bufferContains(bytes, "CustomAuxStream")).toBe(false);

		const after = await inspect(bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
	});

	it("leaves /Subtype /XML data streams without /Type /Metadata untouched", async () => {
		const input = await buildXmlDataStreamPdf();
		expect(bufferContains(input, SENTINELS.xmlData)).toBe(true);

		const report = await inspect(input);
		expect(report.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
		expect(report.entries.some((e) => e.key === "xmp")).toBe(false);

		const { bytes, receipt } = await clean(input);
		expect(receipt.verified).toBe(true);
		expect(receipt.removed).toHaveLength(0);
		expect(bufferContains(bytes, SENTINELS.xmlData)).toBe(true);

		const reloaded = await PDFDocument.load(bytes, {
			updateMetadata: false,
			ignoreEncryption: true,
		});
		const acroForm = reloaded.catalog.lookupMaybe(
			PDFName.of("AcroForm"),
			PDFDict,
		);
		expect(acroForm?.has(PDFName.of("XFA"))).toBe(true);
		const after = await inspect(bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
	});

	it("reports malformed dates, cleans and edits them without raw library errors", async () => {
		const input = await buildMalformedDatePdf();
		expect(bufferContains(input, "NOT_A_DATE")).toBe(true);

		const report = await inspect(input);
		const byKey = new Map(report.entries.map((e) => [e.key, e]));
		expect(byKey.get("timestamp.creation")?.value).toBe("NOT_A_DATE");
		expect(byKey.get("timestamp.modification")?.value).toBe("ALSO_NOT_A_DATE");
		expect(byKey.get("author.name")?.value).toBe(SENTINELS.author);

		const { bytes, receipt } = await clean(input);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings.some((w) => w.startsWith("VERIFY_LEFTOVER"))).toBe(
			false,
		);
		expect(bufferContains(bytes, "NOT_A_DATE")).toBe(false);
		expect(bufferContains(bytes, "ALSO_NOT_A_DATE")).toBe(false);
		expect(pdfContainsSentinel(bytes, SENTINELS.author)).toBe(false);
		const after = await inspect(bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);

		const edited = await edit(input, [
			{ key: "title", value: "EDITED_AFTER_BAD_DATE" },
		]);
		expect(edited.receipt.verified).toBe(true);
		expect(bufferContains(edited.bytes, "NOT_A_DATE")).toBe(false);
		expect(bufferContains(edited.bytes, "ALSO_NOT_A_DATE")).toBe(false);
		const editedReport = await inspect(edited.bytes);
		expect(editedReport.entries.find((e) => e.key === "title")?.value).toBe(
			"EDITED_AFTER_BAD_DATE",
		);
	});
});

describe("pdf object garbage collection", () => {
	it("removes orphaned indirect Info values and unreferenced streams via clean/edit", async () => {
		const input = await buildIndirectAndOrphanPdf();
		expect(pdfContainsSentinel(input, SENTINELS.indirectAuthor)).toBe(true);
		expect(bufferContains(input, SENTINELS.orphanStream)).toBe(true);

		const report = await inspect(input);
		expect(report.entries.find((e) => e.key === "author.name")?.value).toBe(
			SENTINELS.indirectAuthor,
		);

		const cleaned = await clean(input);
		expect(cleaned.receipt.verified).toBe(true);
		expect(
			await pdfGraphContains(cleaned.bytes, SENTINELS.indirectAuthor),
		).toBe(false);
		expect(await pdfGraphContains(cleaned.bytes, SENTINELS.orphanStream)).toBe(
			false,
		);
		expect((await pdfModule.verify(cleaned.bytes)).verified).toBe(true);

		const edited = await edit(input, [
			{ key: "title", value: "EDITED_AFTER_GC" },
		]);
		expect(edited.receipt.verified).toBe(true);
		expect(await pdfGraphContains(edited.bytes, SENTINELS.indirectAuthor)).toBe(
			false,
		);
		expect(await pdfGraphContains(edited.bytes, SENTINELS.orphanStream)).toBe(
			false,
		);
		const editedVerify = await pdfModule.verify(edited.bytes);
		expect(editedVerify.leftovers.map((e) => e.key).sort()).toEqual(["title"]);
		expect(editedVerify.leftovers.some((e) => e.key === "orphan")).toBe(false);
	});
});

describe("pdf annotation and form metadata", () => {
	it("reports, scrubs, and verifies annotation and form field metadata", async () => {
		const input = await buildAnnotationFormPdf();
		expect(pdfContainsSentinel(input, SENTINELS.annotAuthor)).toBe(true);

		const report = await inspect(input);
		const byId = new Map(report.entries.map((e) => [e.id, e]));
		expect(byId.get("annotation.1.author")?.value).toBe(SENTINELS.annotAuthor);
		expect(byId.get("annotation.1.contents")?.value).toBe(
			SENTINELS.annotContents,
		);
		expect(byId.get("annotation.1.subject")?.value).toBe(
			SENTINELS.annotSubject,
		);
		expect(byId.get("annotation.1.modified")?.value).toBe(SENTINELS.annotDate);
		expect(byId.get("annotation.1.name")?.value).toBe(SENTINELS.annotName);
		expect(byId.get("formField.1.tooltip")?.value).toBe(SENTINELS.fieldTooltip);
		expect(byId.get("formField.1.name")?.value).toBe(SENTINELS.fieldMapping);
		expect(byId.get("widgetAnnotation.1.contents")?.value).toBe(
			SENTINELS.widgetContents,
		);
		expect(byId.get("widgetAnnotation.1.richContents")?.value).toBe(
			SENTINELS.widgetRichContents,
		);
		expect(byId.get("widgetAnnotation.1.subject")?.value).toBe(
			SENTINELS.widgetSubject,
		);
		expect(byId.get("widgetAnnotation.1.modified")?.value).toBe(
			SENTINELS.widgetDate,
		);
		expect(byId.get("widgetAnnotation.1.creation")?.value).toBe(
			SENTINELS.widgetCreated,
		);
		expect(byId.get("widgetAnnotation.1.name")?.value).toBe(
			SENTINELS.widgetName,
		);
		const ids = report.entries.map((e) => e.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const id of [
			"annotation.1.author",
			"annotation.1.contents",
			"annotation.1.subject",
			"annotation.1.modified",
			"annotation.1.name",
			"widgetAnnotation.1.contents",
			"widgetAnnotation.1.richContents",
			"widgetAnnotation.1.subject",
			"widgetAnnotation.1.modified",
			"widgetAnnotation.1.creation",
			"widgetAnnotation.1.name",
			"formField.1.tooltip",
			"formField.1.name",
		]) {
			expect(byId.get(id)?.category).toBe("privacy");
			expect(byId.get(id)?.risk).toBeDefined();
		}

		const dirtyVerify = await pdfModule.verify(input);
		expect(dirtyVerify.verified).toBe(false);
		expect(
			dirtyVerify.leftovers.some((e) => e.key === "annotation.author"),
		).toBe(true);
		expect(
			dirtyVerify.leftovers.some((e) => e.key === "formField.tooltip"),
		).toBe(true);

		const { bytes, receipt } = await clean(input);
		expect(receipt.verified).toBe(true);
		expect(receipt.removed.some((e) => e.key === "annotation.author")).toBe(
			true,
		);
		expect(receipt.removed.some((e) => e.key === "formField.tooltip")).toBe(
			true,
		);
		for (const sentinel of [
			SENTINELS.annotAuthor,
			SENTINELS.annotContents,
			SENTINELS.annotSubject,
			SENTINELS.annotDate,
			SENTINELS.annotName,
			SENTINELS.fieldTooltip,
			SENTINELS.fieldMapping,
			SENTINELS.widgetContents,
			SENTINELS.widgetRichContents,
			SENTINELS.widgetSubject,
			SENTINELS.widgetDate,
			SENTINELS.widgetCreated,
			SENTINELS.widgetName,
		]) {
			expect(
				await pdfGraphContains(bytes, sentinel),
				`sentinel ${sentinel} survived`,
			).toBe(false);
		}
		expect(await pdfGraphContains(bytes, SENTINELS.fieldName)).toBe(true);

		const reloaded = await PDFDocument.load(bytes, {
			updateMetadata: false,
			ignoreEncryption: true,
		});
		const annots = reloaded
			.getPage(0)
			.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
		expect(annots?.size()).toBe(2);
		const annot = annots?.lookupMaybe(0, PDFDict);
		expect(annot?.get(PDFName.of("Subtype"))?.toString()).toBe("/Text");
		expect(annot?.get(PDFName.of("Rect"))?.toString()).toContain("72");
		for (const key of ["T", "Contents", "Subj", "M", "NM"]) {
			expect(annot?.has(PDFName.of(key))).toBe(false);
		}
		expect(
			annots?.lookupMaybe(1, PDFDict)?.get(PDFName.of("Subtype"))?.toString(),
		).toBe("/Widget");
		const acroForm = reloaded.catalog.lookupMaybe(
			PDFName.of("AcroForm"),
			PDFDict,
		);
		const fields = acroForm?.lookupMaybe(PDFName.of("Fields"), PDFArray);
		expect(fields?.size()).toBe(1);
		const field = fields?.lookupMaybe(0, PDFDict);
		expect(field?.has(PDFName.of("T"))).toBe(true);
		expect(field?.has(PDFName.of("TU"))).toBe(false);
		expect(field?.has(PDFName.of("TM"))).toBe(false);
		for (const key of ["Contents", "RC", "Subj", "M", "CreationDate", "NM"]) {
			expect(field?.has(PDFName.of(key))).toBe(false);
		}
		expect(field?.get(PDFName.of("FT"))?.toString()).toBe("/Tx");
		expect((await pdfModule.verify(bytes)).verified).toBe(true);
	});

	it("edit inherits annotation and form field scrubbing", async () => {
		const input = await buildAnnotationFormPdf();
		const { bytes, receipt } = await edit(input, [
			{ key: "title", value: "EDITED_ANNOT_PDF" },
		]);
		expect(receipt.verified).toBe(true);
		for (const sentinel of [
			SENTINELS.annotAuthor,
			SENTINELS.annotContents,
			SENTINELS.fieldTooltip,
			SENTINELS.fieldMapping,
			SENTINELS.widgetContents,
			SENTINELS.widgetRichContents,
			SENTINELS.widgetSubject,
			SENTINELS.widgetDate,
			SENTINELS.widgetCreated,
			SENTINELS.widgetName,
		]) {
			expect(await pdfGraphContains(bytes, sentinel)).toBe(false);
		}
		const reloaded = await PDFDocument.load(bytes, {
			updateMetadata: false,
			ignoreEncryption: true,
		});
		const annots = reloaded
			.getPage(0)
			.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
		expect(annots?.size()).toBe(2);
		const acroForm = reloaded.catalog.lookupMaybe(
			PDFName.of("AcroForm"),
			PDFDict,
		);
		const fields = acroForm?.lookupMaybe(PDFName.of("Fields"), PDFArray);
		expect(fields?.size()).toBe(1);
	});

	it.skipIf(!PDFINFO && !GHOSTSCRIPT)(
		"cleaned annotation and form PDF opens in pdfinfo and Ghostscript",
		async () => {
			const { bytes, receipt } = await clean(await buildAnnotationFormPdf());
			expect(receipt.verified).toBe(true);
			const dir = mkdtempSync(join(tmpdir(), "nometa-pdf-"));
			try {
				const path = join(dir, "cleaned.pdf");
				writeFileSync(path, bytes);
				if (PDFINFO) {
					const info = execFileSync(PDFINFO, [path], { encoding: "utf8" });
					expect(info).toContain("Pages:");
				}
				if (GHOSTSCRIPT) {
					execFileSync(
						GHOSTSCRIPT,
						["-q", "-dNOPAUSE", "-dBATCH", "-sDEVICE=nullpage", path],
						{ encoding: "utf8" },
					);
				}
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
	);
});

describe("pdf error wrapping and date validation", () => {
	it("wraps raw decode failures as CoreError INVALID_STRUCTURE across inspect/clean/edit", async () => {
		const input = await buildCorruptXmpStreamPdf();
		const operations: Array<() => Promise<unknown>> = [
			() => inspect(input),
			() => clean(input),
			() => edit(input, [{ key: "title", value: "EDITED_CORRUPT" }]),
		];
		for (const operation of operations) {
			try {
				await operation();
				expect.unreachable("expected INVALID_STRUCTURE CoreError");
			} catch (err) {
				expect(err).toBeInstanceOf(CoreError);
				expect((err as CoreError).code).toBe("INVALID_STRUCTURE");
			}
		}
	});

	it("rejects impossible calendar dates and accepts valid leap days", async () => {
		const input = await buildCombinedPdf();
		const bad: Array<{
			key: "timestamp.original" | "timestamp.modified";
			value: string;
		}> = [
			{ key: "timestamp.original", value: "2020-13-01T00:00:00Z" },
			{ key: "timestamp.original", value: "2020-02-30T00:00:00Z" },
			{ key: "timestamp.original", value: "2021-02-29T00:00:00Z" },
			{ key: "timestamp.original", value: "2020:02:30 00:00:00" },
			{ key: "timestamp.modified", value: "2020-01-01T25:00:00Z" },
			{ key: "timestamp.modified", value: "2020:01:01 24:00:00" },
		];
		for (const field of bad) {
			try {
				await edit(input, [field]);
				expect.unreachable(`expected invalid date error for ${field.value}`);
			} catch (err) {
				expect(err).toBeInstanceOf(CoreError);
				expect((err as CoreError).code).toBe("INVALID_EDIT_VALUE");
				expect((err as Error).message).toContain(field.key);
			}
		}

		const valid = await edit(input, [
			{ key: "timestamp.original", value: "2020-02-29T12:34:56Z" },
			{ key: "timestamp.modified", value: "2024:02:29 01:02:03" },
		]);
		expect(valid.receipt.verified).toBe(true);
		const report = await inspect(valid.bytes);
		expect(
			report.entries.find((e) => e.key === "timestamp.creation")?.value,
		).toBe("2020-02-29T12:34:56.000Z");
		expect(
			report.entries.find((e) => e.key === "timestamp.modification")?.value,
		).toBe("2024-02-29T01:02:03.000Z");
	});
});
