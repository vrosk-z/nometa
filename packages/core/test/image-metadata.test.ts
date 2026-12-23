import { readFileSync } from "node:fs";
import { zlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildTiff } from "../src/exif-writer.js";
import { clean, edit, inspect } from "../src/index.js";
import { parseJpeg } from "../src/jpeg/segments.js";
import {
	buildChunk,
	crc32,
	PNG_SIGNATURE,
	type PngChunk,
	parsePng,
} from "../src/png/chunks.js";
import {
	CleanReceiptSchema,
	type Entry,
	EntrySchema,
	MetadataReportSchema,
} from "../src/report.js";
import {
	buildChunk as buildWebpChunk,
	parseWebp,
	type Chunk as WebpChunk,
} from "../src/webp/chunks.js";
import { bufferContains, buildJpeg } from "./helpers/jpeg.js";

/**
 * Self-contained image metadata regression tests: PNG orientation stubs, PNG
 * text-chunk + XMP report completeness, WebP orientation stubs, JPEG XMP/IPTC
 * completeness, and PNG HDR rendering chunks. Synthetic bytes are assembled
 * in code so the tests need no external generator.
 */

const encoder = new TextEncoder();
const utf8 = (text: string): Uint8Array => encoder.encode(text);

function latin1(text: string): Uint8Array {
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i += 1) {
		out[i] = text.charCodeAt(i) & 0xff;
	}
	return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(total);
	let pos = 0;
	for (const part of parts) {
		out.set(part, pos);
		pos += part.length;
	}
	return out;
}

function entryById(entries: Entry[], id: string): Entry {
	const entry = entries.find((candidate) => candidate.id === id);
	if (!entry) {
		throw new Error(
			`missing entry "${id}"; have: ${entries.map((e) => e.id).join(", ")}`,
		);
	}
	return entry;
}

function requirePngChunk(bytes: Uint8Array, type: string): PngChunk {
	const chunk = parsePng(bytes).chunks.find(
		(candidate) => candidate.type === type,
	);
	if (!chunk) {
		throw new Error(`missing PNG chunk ${type}`);
	}
	return chunk;
}

function requireWebpChunk(bytes: Uint8Array, fourcc: string): WebpChunk {
	const chunk = parseWebp(bytes).chunks.find(
		(candidate) => candidate.fourcc === fourcc,
	);
	if (!chunk) {
		throw new Error(`missing WebP chunk ${fourcc}`);
	}
	return chunk;
}

function expectUniqueEntryIds(entries: Entry[]): void {
	const ids = entries.map((entry) => entry.id);
	expect(new Set(ids).size).toBe(ids.length);
	for (const entry of entries) {
		expect(() => EntrySchema.parse(entry)).not.toThrow();
	}
}

// --- PNG builders -----------------------------------------------------------

function textChunk(keyword: string, value: string): Uint8Array {
	return buildChunk(
		"tEXt",
		concat([latin1(keyword), Uint8Array.of(0), latin1(value)]),
	);
}

function ztxtChunk(keyword: string, value: string): Uint8Array {
	return buildChunk(
		"zTXt",
		concat([
			latin1(keyword),
			Uint8Array.of(0, 0), // keyword NUL, compression method 0 (zlib)
			zlibSync(latin1(value)),
		]),
	);
}

function itxtChunk(keyword: string, value: string): Uint8Array {
	// keyword NUL, compression flag 0, method 0, language NUL, translated NUL.
	return buildChunk(
		"iTXt",
		concat([utf8(keyword), new Uint8Array(5), utf8(value)]),
	);
}

function xmpChunk(xml: string): Uint8Array {
	return itxtChunk("XML:com.adobe.xmp", xml);
}

function buildPng(chunks: Uint8Array[]): Uint8Array {
	const ihdr = new Uint8Array(13);
	const dv = new DataView(ihdr.buffer);
	dv.setUint32(0, 1, false);
	dv.setUint32(4, 1, false);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 2; // RGB
	// One RGB scanline: filter byte 0 + three samples.
	const idat = zlibSync(Uint8Array.of(0, 0x40, 0x80, 0xc0));
	return concat([
		Uint8Array.from(PNG_SIGNATURE),
		buildChunk("IHDR", ihdr),
		...chunks,
		buildChunk("IDAT", idat),
		buildChunk("IEND", new Uint8Array(0)),
	]);
}

function xmpXml(values: {
	creator: string;
	title: string;
	description: string;
	subjects: string[];
	rights: string;
	creatorTool: string;
	createDate: string;
	city: string;
}): string {
	const subjects = values.subjects.map((s) => `<rdf:li>${s}</rdf:li>`).join("");
	return [
		'<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>',
		'<x:xmpmeta xmlns:x="adobe:ns:meta/">',
		' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
		'  <rdf:Description rdf:about=""',
		'   xmlns:dc="http://purl.org/dc/elements/1.1/"',
		'   xmlns:xmp="http://ns.adobe.com/xap/1.0/"',
		'   xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/">',
		`   <dc:creator><rdf:Seq><rdf:li>${values.creator}</rdf:li></rdf:Seq></dc:creator>`,
		`   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${values.title}</rdf:li></rdf:Alt></dc:title>`,
		`   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${values.description}</rdf:li></rdf:Alt></dc:description>`,
		`   <dc:subject><rdf:Bag>${subjects}</rdf:Bag></dc:subject>`,
		`   <dc:rights>${values.rights}</dc:rights>`,
		`   <xmp:CreatorTool>${values.creatorTool}</xmp:CreatorTool>`,
		`   <xmp:CreateDate>${values.createDate}</xmp:CreateDate>`,
		`   <photoshop:City>${values.city}</photoshop:City>`,
		"  </rdf:Description>",
		" </rdf:RDF>",
		"</x:xmpmeta>",
		'<?xpacket end="w"?>',
	].join("\n");
}

// --- WebP builders ----------------------------------------------------------

const CLEAN_WEBP = new Uint8Array(
	readFileSync(new URL("./fixtures/webp/clean.webp", import.meta.url)),
);

function primaryVp8Chunk(): Uint8Array {
	const chunk = requireWebpChunk(CLEAN_WEBP, "VP8 ");
	return Uint8Array.from(CLEAN_WEBP.subarray(chunk.start, chunk.end));
}

function vp8xPayload(flags: number, width: number, height: number): Uint8Array {
	const payload = new Uint8Array(10);
	payload[0] = flags;
	const w = width - 1;
	const h = height - 1;
	payload[4] = w & 0xff;
	payload[5] = (w >> 8) & 0xff;
	payload[6] = (w >> 16) & 0xff;
	payload[7] = h & 0xff;
	payload[8] = (h >> 8) & 0xff;
	payload[9] = (h >> 16) & 0xff;
	return payload;
}

function buildWebp(chunks: Uint8Array[]): Uint8Array {
	const body = concat(chunks);
	const header = new Uint8Array(12);
	header.set(latin1("RIFF"), 0);
	new DataView(header.buffer).setUint32(4, body.length + 4, true);
	header.set(latin1("WEBP"), 8);
	return concat([header, body]);
}

// --- JPEG builders ----------------------------------------------------------

function markerSegment(marker: number, payload: Uint8Array): Uint8Array {
	const segmentLength = payload.length + 2;
	const out = new Uint8Array(4 + payload.length);
	out[0] = 0xff;
	out[1] = marker;
	out[2] = (segmentLength >> 8) & 0xff;
	out[3] = segmentLength & 0xff;
	out.set(payload, 4);
	return out;
}

function xmpApp1(xml: string): Uint8Array {
	return markerSegment(
		0xe1,
		concat([latin1("http://ns.adobe.com/xap/1.0/\0"), utf8(xml)]),
	);
}

function iptcDataset(
	record: number,
	dataset: number,
	value: string,
): Uint8Array {
	const bytes = latin1(value);
	const out = new Uint8Array(5 + bytes.length);
	out[0] = 0x1c;
	out[1] = record;
	out[2] = dataset;
	out[3] = (bytes.length >> 8) & 0xff;
	out[4] = bytes.length & 0xff;
	out.set(bytes, 5);
	return out;
}

function iptcApp13(): Uint8Array {
	const iptc = concat([
		iptcDataset(2, 5, "IPTC_OBJECT_JPEG"),
		iptcDataset(2, 25, "IPTC_KEYWORD1_JPEG"),
		iptcDataset(2, 25, "IPTC_KEYWORD2_JPEG"),
		iptcDataset(2, 80, "IPTC_BYLINE_JPEG"),
		iptcDataset(2, 85, "IPTC_BYLINE_TITLE_JPEG"),
		iptcDataset(2, 90, "IPTC_CITY_JPEG"),
		iptcDataset(2, 101, "IPTC_COUNTRY_JPEG"),
		iptcDataset(2, 105, "IPTC_HEADLINE_JPEG"),
		iptcDataset(2, 116, "IPTC_COPYRIGHT_JPEG"),
		iptcDataset(2, 120, "IPTC_CAPTION_JPEG"),
	]);
	const header = new Uint8Array(12);
	header.set(latin1("8BIM"), 0);
	new DataView(header.buffer).setUint16(4, 0x0404, false);
	// Empty Pascal resource name (length 0 plus pad byte) is already zero.
	new DataView(header.buffer).setUint32(8, iptc.length, false);
	const pad = iptc.length % 2 === 0 ? new Uint8Array(0) : new Uint8Array(1);
	return markerSegment(
		0xed,
		concat([latin1("Photoshop 3.0\0"), header, iptc, pad]),
	);
}

function insertAfterJfif(base: Uint8Array, segments: Uint8Array[]): Uint8Array {
	if (base[2] !== 0xff || base[3] !== 0xe0) {
		throw new Error("expected APP0 immediately after SOI");
	}
	const app0Length = ((base[4] as number) << 8) | (base[5] as number);
	const split = 2 + 2 + app0Length;
	return concat([base.subarray(0, split), ...segments, base.subarray(split)]);
}

// --- Tests ------------------------------------------------------------------

describe("PNG report completeness", () => {
	const XMP_VALUES = {
		creator: "CREATOR_XMP_PNG",
		title: "TITLE_XMP_PNG",
		description: "DESC_XMP_PNG",
		subjects: ["SUBJ1_PNG", "SUBJ2_PNG"],
		rights: "RIGHTS_XMP_PNG",
		creatorTool: "TOOL_XMP_PNG",
		createDate: "2024-05-17T14:32:08Z",
		city: "CITY_XMP_PNG",
	};

	function richPng(): Uint8Array {
		return buildPng([
			buildChunk(
				"eXIf",
				buildTiff(
					{
						artist: "EXIF_ARTIST_PNG",
						copyright: "EXIF_COPY_PNG",
						description: "EXIF_DESC_PNG",
						dateTimeOriginal: "2024:01:02 03:04:05",
					},
					6,
				),
			),
			textChunk("Title", "TITLE_PNG_T12"),
			textChunk("Author", "AUTHOR_PNG_T12"),
			textChunk("Description", "DESC_PNG_T12"),
			textChunk("Copyright", "COPY_PNG_T12"),
			textChunk("Software", "SOFT_PNG_T12"),
			textChunk("Creation Time", "2024-05-17T14:32:08Z"),
			ztxtChunk("Comment", "COMMENT_ZTXT_PNG"),
			itxtChunk("Disclaimer", "DISCLAIMER_ITXT_ПРИМЕР"),
			itxtChunk("Author", "AUTHOR_ITXT_PNG"),
			xmpChunk(xmpXml(XMP_VALUES)),
		]);
	}

	it("surfaces all PNG text carriers, XMP fields and orientation with unique ids", async () => {
		const report = await inspect(richPng());
		expectUniqueEntryIds(report.entries);

		const exifAuthor = entryById(report.entries, "author.exif");
		expect(exifAuthor.value).toBe("EXIF_ARTIST_PNG");
		expect(exifAuthor.key).toBe("author.name");

		const xmpAuthor = entryById(report.entries, "author.xmp");
		expect(xmpAuthor.value).toBe("CREATOR_XMP_PNG");
		expect(xmpAuthor.key).toBe("author.name");

		// Both distinct PNG Author chunks survive (tEXt then iTXt) instead of
		// one carrier hiding another, and the ids stay unique.
		expect(entryById(report.entries, "author.png").value).toBe(
			"AUTHOR_PNG_T12",
		);
		expect(entryById(report.entries, "author.png.2").value).toBe(
			"AUTHOR_ITXT_PNG",
		);

		expect(entryById(report.entries, "author.rights").value).toBe(
			"RIGHTS_XMP_PNG",
		);
		expect(entryById(report.entries, "author.png.copyright").value).toBe(
			"COPY_PNG_T12",
		);
		expect(entryById(report.entries, "title.png").value).toBe("TITLE_PNG_T12");
		expect(entryById(report.entries, "title.xmp").value).toBe("TITLE_XMP_PNG");
		expect(entryById(report.entries, "description.png").value).toBe(
			"DESC_PNG_T12",
		);
		expect(entryById(report.entries, "description.xmp").value).toBe(
			"DESC_XMP_PNG",
		);
		expect(entryById(report.entries, "subject.xmp").value).toBe(
			"SUBJ1_PNG, SUBJ2_PNG",
		);
		expect(entryById(report.entries, "location.city.xmp").value).toBe(
			"CITY_XMP_PNG",
		);
		expect(entryById(report.entries, "timestamp.xmp.created").value).toBe(
			"2024-05-17T14:32:08Z",
		);
		expect(entryById(report.entries, "software.xmp").value).toBe(
			"TOOL_XMP_PNG",
		);
		expect(entryById(report.entries, "software.png").value).toBe(
			"SOFT_PNG_T12",
		);
		expect(entryById(report.entries, "timestamp.png").value).toBe(
			"2024-05-17T14:32:08Z",
		);
		expect(entryById(report.entries, "comment.png").value).toBe(
			"COMMENT_ZTXT_PNG",
		);
		expect(entryById(report.entries, "disclaimer.png").value).toBe(
			"DISCLAIMER_ITXT_ПРИМЕР",
		);

		const orientation = entryById(report.entries, "orientation");
		expect(orientation.category).toBe("rendering");
		expect(orientation.value).toBe("right-top");

		// zTXt Comment must also be present in allTags.
		const commentTag = report.allTags?.find(
			(tag) => tag.group === "pngText" && tag.key === "Comment",
		);
		expect(commentTag?.value).toBe("COMMENT_ZTXT_PNG");
	});

	it("clean removes every privacy carrier and keeps only the orientation stub", async () => {
		const src = richPng();
		const { bytes, receipt } = await clean(src);
		expect(receipt.verified).toBe(true);
		expect(receipt.removed.map((entry) => entry.id)).toContain("comment.png");
		expect(receipt.removed.map((entry) => entry.id)).toContain("author.xmp");
		expect(receipt.removed.map((entry) => entry.id)).toContain(
			"location.city.xmp",
		);

		const retainedOrientation = receipt.retained.find(
			(entry) => entry.key === "orientation",
		);
		expect(retainedOrientation?.retainReason).toBe("rendering");
		expect(retainedOrientation?.value).toBe("right-top");
		expect(receipt.removed.some((entry) => entry.key === "orientation")).toBe(
			false,
		);

		for (const sentinel of [
			"EXIF_ARTIST_PNG",
			"AUTHOR_PNG_T12",
			"AUTHOR_ITXT_PNG",
			"TITLE_XMP_PNG",
			"CITY_XMP_PNG",
			"COMMENT_ZTXT_PNG",
		]) {
			expect(bufferContains(bytes, sentinel)).toBe(false);
		}

		// One minimal eXIf stub, right after IHDR, with a valid CRC.
		const chunks = parsePng(bytes).chunks;
		expect(chunks[0]?.type).toBe("IHDR");
		expect(chunks[1]?.type).toBe("eXIf");
		expect(chunks.filter((chunk) => chunk.type === "eXIf")).toHaveLength(1);
		const exif = requirePngChunk(bytes, "eXIf");
		expect(Array.from(bytes.subarray(exif.dataStart, exif.dataEnd))).toEqual(
			Array.from(buildTiff({}, 6)),
		);
		const storedCrc = new DataView(
			bytes.buffer,
			bytes.byteOffset + exif.dataEnd,
			4,
		).getUint32(0, false);
		expect(storedCrc).toBe(crc32(bytes.subarray(exif.start + 4, exif.dataEnd)));
		expect(chunks.some((chunk) => chunk.type === "tEXt")).toBe(false);
		expect(chunks.some((chunk) => chunk.type === "zTXt")).toBe(false);
		expect(chunks.some((chunk) => chunk.type === "iTXt")).toBe(false);

		const after = await inspect(bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
		const orientation = entryById(after.entries, "orientation");
		expect(orientation.category).toBe("rendering");
		expect(orientation.value).toBe("right-top");
	});

	it("edit keeps orientation and edits only the requested fields", async () => {
		const { bytes, receipt } = await edit(richPng(), [
			{ key: "author.name", value: "EDITED_AUTHOR_PNG" },
		]);
		expect(receipt.verified).toBe(true);
		expect(bufferContains(bytes, "EXIF_ARTIST_PNG")).toBe(false);
		expect(bufferContains(bytes, "AUTHOR_PNG_T12")).toBe(false);

		const chunks = parsePng(bytes).chunks;
		expect(chunks.filter((chunk) => chunk.type === "eXIf")).toHaveLength(1);

		const report = await inspect(bytes);
		const privacy = report.entries.filter((e) => e.category === "privacy");
		expect(privacy.map((entry) => entry.key)).toEqual(["author.name"]);
		expect(privacy[0]?.value).toBe("EDITED_AUTHOR_PNG");
		const orientation = entryById(report.entries, "orientation");
		expect(orientation.category).toBe("rendering");
		expect(orientation.value).toBe("right-top");

		const retainedOrientation = receipt.retained.find(
			(entry) => entry.key === "orientation",
		);
		expect(retainedOrientation?.retainReason).toBe("rendering");
		expect(
			receipt.retained.some(
				(entry) =>
					entry.key === "author.name" && entry.retainReason === "user-edit",
			),
		).toBe(true);
	});
});

describe("PNG text keyword lookup safety", () => {
	it("treats prototype-name keywords as generic entries and stays schema-valid", async () => {
		const src = buildPng([
			textChunk("constructor", "CONSTRUCTOR_VALUE"),
			textChunk("__proto__", "PROTO_VALUE"),
			textChunk("toString", "TOSTRING_VALUE"),
		]);

		const report = await inspect(src);
		expect(() => MetadataReportSchema.parse(report)).not.toThrow();
		expectUniqueEntryIds(report.entries);
		expect(report.entries).toHaveLength(3);

		const ctor = entryById(report.entries, "png.text.constructor");
		expect(ctor.key).toBe("png.text.constructor");
		expect(ctor.category).toBe("privacy");
		expect(ctor.label).toBe("PNG text: constructor");
		expect(ctor.value).toBe("CONSTRUCTOR_VALUE");
		expect(ctor.risk?.code).toBe("DESCRIPTIVE_METADATA");

		const protoEntry = entryById(report.entries, "png.text.proto");
		expect(protoEntry.key).toBe("png.text.proto");
		expect(protoEntry.label).toBe("PNG text: __proto__");
		expect(protoEntry.value).toBe("PROTO_VALUE");
		expect(protoEntry.risk?.code).toBe("DESCRIPTIVE_METADATA");

		const tostring = entryById(report.entries, "png.text.tostring");
		expect(tostring.label).toBe("PNG text: toString");
		expect(tostring.value).toBe("TOSTRING_VALUE");

		const allTagKeys =
			report.allTags
				?.filter((tag) => tag.group === "pngText")
				.map((tag) => tag.key) ?? [];
		expect(allTagKeys).toEqual(
			expect.arrayContaining(["constructor", "__proto__", "toString"]),
		);
		expect(Object.getPrototypeOf({})).toBe(Object.prototype);
		expect(Object.prototype).not.toHaveProperty("value");

		const { bytes, receipt } = await clean(src);
		expect(receipt.verified).toBe(true);
		expect(() => CleanReceiptSchema.parse(receipt)).not.toThrow();
		const removedIds = receipt.removed.map((entry) => entry.id);
		expect(removedIds).toEqual(
			expect.arrayContaining([
				"png.text.constructor",
				"png.text.proto",
				"png.text.tostring",
			]),
		);
		for (const sentinel of [
			"CONSTRUCTOR_VALUE",
			"PROTO_VALUE",
			"TOSTRING_VALUE",
		]) {
			expect(bufferContains(bytes, sentinel)).toBe(false);
		}
		expect(parsePng(bytes).chunks.some((chunk) => chunk.type === "tEXt")).toBe(
			false,
		);
		const after = await inspect(bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
	});
});

describe("PNG XMP iTXt carriers", () => {
	it("reports both distinct XMP packets with unique ids and removes both", async () => {
		const first = xmpXml({
			creator: "XMP_FIRST_CREATOR",
			title: "XMP_FIRST_TITLE",
			description: "XMP_FIRST_DESC",
			subjects: ["first-subject"],
			rights: "XMP_FIRST_RIGHTS",
			creatorTool: "XMP_FIRST_TOOL",
			createDate: "2024-01-01T00:00:00Z",
			city: "XMP_FIRST_CITY",
		});
		const second = xmpXml({
			creator: "XMP_SECOND_CREATOR",
			title: "XMP_SECOND_TITLE",
			description: "XMP_SECOND_DESC",
			subjects: ["second-subject"],
			rights: "XMP_SECOND_RIGHTS",
			creatorTool: "XMP_SECOND_TOOL",
			createDate: "2024-02-02T00:00:00Z",
			city: "XMP_SECOND_CITY",
		});
		const src = buildPng([xmpChunk(first), xmpChunk(second)]);

		const report = await inspect(src);
		expect(() => MetadataReportSchema.parse(report)).not.toThrow();
		expectUniqueEntryIds(report.entries);

		expect(entryById(report.entries, "author.xmp").value).toBe(
			"XMP_FIRST_CREATOR",
		);
		expect(entryById(report.entries, "author.xmp.2").value).toBe(
			"XMP_SECOND_CREATOR",
		);
		expect(entryById(report.entries, "title.xmp").value).toBe(
			"XMP_FIRST_TITLE",
		);
		expect(entryById(report.entries, "title.xmp.2").value).toBe(
			"XMP_SECOND_TITLE",
		);
		expect(entryById(report.entries, "software.xmp").value).toBe(
			"XMP_FIRST_TOOL",
		);
		expect(entryById(report.entries, "software.xmp.2").value).toBe(
			"XMP_SECOND_TOOL",
		);
		expect(entryById(report.entries, "location.city.xmp").value).toBe(
			"XMP_FIRST_CITY",
		);
		expect(entryById(report.entries, "location.city.xmp.2").value).toBe(
			"XMP_SECOND_CITY",
		);

		const { bytes, receipt } = await clean(src);
		expect(receipt.verified).toBe(true);
		expect(() => CleanReceiptSchema.parse(receipt)).not.toThrow();
		const removedIds = receipt.removed.map((entry) => entry.id);
		expect(removedIds).toEqual(
			expect.arrayContaining([
				"author.xmp",
				"author.xmp.2",
				"title.xmp",
				"title.xmp.2",
				"location.city.xmp",
				"location.city.xmp.2",
			]),
		);
		expect(receipt.retained).toHaveLength(0);
		for (const sentinel of [
			"XMP_FIRST_CREATOR",
			"XMP_SECOND_CREATOR",
			"XMP_FIRST_TITLE",
			"XMP_SECOND_TITLE",
		]) {
			expect(bufferContains(bytes, sentinel)).toBe(false);
		}
		expect(parsePng(bytes).chunks.some((chunk) => chunk.type === "iTXt")).toBe(
			false,
		);
		const after = await inspect(bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
	});

	it("reports malformed XMP as a generic privacy entry and removes it", async () => {
		const src = buildPng([xmpChunk("<x:xmpmeta><rdf:RDF><broken")]);

		const report = await inspect(src);
		expect(() => MetadataReportSchema.parse(report)).not.toThrow();
		expectUniqueEntryIds(report.entries);
		expect(report.entries).toHaveLength(1);
		const xmp = entryById(report.entries, "xmp.png");
		expect(xmp.key).toBe("xmp");
		expect(xmp.category).toBe("privacy");
		expect(xmp.label).toBe("XMP metadata (PNG iTXt)");
		expect(xmp.risk?.code).toBe("XMP_METADATA");
		expect(xmp.value).toMatch(/^present \(\d+ bytes\)$/);

		const { bytes, receipt } = await clean(src);
		expect(receipt.verified).toBe(true);
		expect(() => CleanReceiptSchema.parse(receipt)).not.toThrow();
		expect(receipt.removed.map((entry) => entry.id)).toContain("xmp.png");
		expect(receipt.retained).toHaveLength(0);
		expect(bufferContains(bytes, "broken")).toBe(false);
		expect(parsePng(bytes).chunks.some((chunk) => chunk.type === "iTXt")).toBe(
			false,
		);
		const after = await inspect(bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
	});
});

describe("PNG HDR and rendering chunks", () => {
	it("keeps cICP, mDCv, cLLi and sPLT byte-identically while dropping metadata", async () => {
		const renderingChunks = [
			buildChunk("cICP", Uint8Array.of(1, 13, 0, 1)),
			buildChunk("mDCv", new Uint8Array(24).fill(7)),
			buildChunk("cLLi", Uint8Array.of(0, 0, 0, 10, 0, 0, 0, 20)),
			buildChunk("sPLT", concat([latin1("palette"), Uint8Array.of(0, 8)])),
		];
		const src = buildPng([
			...renderingChunks,
			textChunk("Author", "HDR_AUTHOR_SENTINEL"),
			ztxtChunk("Comment", "HDR_COMMENT_SENTINEL"),
			xmpChunk(
				xmpXml({
					creator: "HDR_XMP_CREATOR",
					title: "HDR_XMP_TITLE",
					description: "HDR_XMP_DESC",
					subjects: ["hdr"],
					rights: "HDR_RIGHTS",
					creatorTool: "HDR_TOOL",
					createDate: "2024-01-01T00:00:00Z",
					city: "HDR_CITY",
				}),
			),
		]);

		const { bytes, receipt } = await clean(src);
		expect(receipt.verified).toBe(true);

		const outChunks = parsePng(bytes).chunks;
		for (const expected of ["cICP", "mDCv", "cLLi", "sPLT"]) {
			expect(outChunks.map((chunk) => chunk.type)).toContain(expected);
		}
		for (const dropped of ["tEXt", "zTXt", "iTXt"]) {
			expect(outChunks.map((chunk) => chunk.type)).not.toContain(dropped);
		}
		for (const type of ["cICP", "mDCv", "cLLi", "sPLT"]) {
			const srcChunk = requirePngChunk(src, type);
			const outChunk = requirePngChunk(bytes, type);
			expect(Array.from(bytes.subarray(outChunk.start, outChunk.end))).toEqual(
				Array.from(src.subarray(srcChunk.start, srcChunk.end)),
			);
		}
		for (const sentinel of [
			"HDR_AUTHOR_SENTINEL",
			"HDR_COMMENT_SENTINEL",
			"HDR_XMP_TITLE",
		]) {
			expect(bufferContains(bytes, sentinel)).toBe(false);
		}

		const after = await inspect(bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
	});
});

describe("WebP orientation and report completeness", () => {
	const XMP_VALUES = {
		creator: "CREATOR_XMP_WEBP",
		title: "TITLE_XMP_WEBP",
		description: "DESC_XMP_WEBP",
		subjects: ["SUBJ1_WEBP", "SUBJ2_WEBP"],
		rights: "RIGHTS_XMP_WEBP",
		creatorTool: "TOOL_XMP_WEBP",
		createDate: "2024-05-17T14:32:08Z",
		city: "CITY_XMP_WEBP",
	};

	function richWebp(): Uint8Array {
		return buildWebp([
			buildWebpChunk("VP8X", vp8xPayload(0x2c, 64, 64)),
			primaryVp8Chunk(),
			buildWebpChunk(
				"EXIF",
				buildTiff(
					{
						artist: "EXIF_ARTIST_WEBP",
						copyright: "EXIF_COPY_WEBP",
						description: "EXIF_DESC_WEBP",
						dateTimeOriginal: "2024:05:17 14:32:08",
					},
					6,
				),
			),
			buildWebpChunk("XMP ", utf8(xmpXml(XMP_VALUES))),
		]);
	}

	it("surfaces orientation, EXIF and every XMP field", async () => {
		const report = await inspect(richWebp());
		expectUniqueEntryIds(report.entries);

		const orientation = entryById(report.entries, "orientation");
		expect(orientation.category).toBe("rendering");
		expect(orientation.value).toBe("right-top");

		expect(entryById(report.entries, "author.name").value).toBe(
			"EXIF_ARTIST_WEBP",
		);
		expect(entryById(report.entries, "author.xmp").value).toBe(
			"CREATOR_XMP_WEBP",
		);
		expect(entryById(report.entries, "author.rights").value).toBe(
			"RIGHTS_XMP_WEBP",
		);
		expect(entryById(report.entries, "title.xmp").value).toBe("TITLE_XMP_WEBP");
		expect(entryById(report.entries, "description.xmp").value).toBe(
			"DESC_XMP_WEBP",
		);
		expect(entryById(report.entries, "subject.xmp").value).toBe(
			"SUBJ1_WEBP, SUBJ2_WEBP",
		);
		expect(entryById(report.entries, "location.city.xmp").value).toBe(
			"CITY_XMP_WEBP",
		);
		expect(entryById(report.entries, "timestamp.xmp.created").value).toBe(
			"2024-05-17T14:32:08Z",
		);
		expect(entryById(report.entries, "software.xmp").value).toBe(
			"TOOL_XMP_WEBP",
		);
	});

	it("clean writes a minimal EXIF orientation stub and sets the VP8X EXIF flag", async () => {
		const src = richWebp();
		const { bytes, receipt } = await clean(src);
		expect(receipt.verified).toBe(true);

		const retainedOrientation = receipt.retained.find(
			(entry) => entry.key === "orientation",
		);
		expect(retainedOrientation?.retainReason).toBe("rendering");
		expect(retainedOrientation?.value).toBe("right-top");
		expect(receipt.removed.some((entry) => entry.key === "orientation")).toBe(
			false,
		);
		expect(receipt.removed.some((entry) => entry.id === "author.xmp")).toBe(
			true,
		);

		for (const sentinel of [
			"EXIF_ARTIST_WEBP",
			"CREATOR_XMP_WEBP",
			"TITLE_XMP_WEBP",
			"CITY_XMP_WEBP",
			"TOOL_XMP_WEBP",
		]) {
			expect(bufferContains(bytes, sentinel)).toBe(false);
		}

		const structure = parseWebp(bytes);
		expect(structure.chunks.some((c) => c.fourcc === "XMP ")).toBe(false);
		const exifChunks = structure.chunks.filter((c) => c.fourcc === "EXIF");
		expect(exifChunks).toHaveLength(1);
		const exif = exifChunks[0] as WebpChunk;
		expect(
			Array.from(bytes.subarray(exif.payloadStart, exif.payloadEnd)),
		).toEqual(Array.from(buildTiff({}, 6)));

		const vp8x = requireWebpChunk(bytes, "VP8X");
		const flags = bytes[vp8x.payloadStart] as number;
		expect(flags & 0x08).toBe(0x08); // EXIF flag set for the stub
		expect(flags & 0x04).toBe(0); // XMP flag cleared

		const after = await inspect(bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
		const orientation = entryById(after.entries, "orientation");
		expect(orientation.category).toBe("rendering");
		expect(orientation.value).toBe("right-top");
	});

	it("edit keeps orientation and edits only the requested fields", async () => {
		const { bytes, receipt } = await edit(richWebp(), [
			{ key: "author.name", value: "EDITED_AUTHOR_WEBP" },
		]);
		expect(receipt.verified).toBe(true);
		expect(bufferContains(bytes, "EXIF_ARTIST_WEBP")).toBe(false);
		expect(bufferContains(bytes, "CREATOR_XMP_WEBP")).toBe(false);

		const structure = parseWebp(bytes);
		expect(structure.chunks.filter((c) => c.fourcc === "EXIF")).toHaveLength(1);
		expect(structure.chunks.some((c) => c.fourcc === "XMP ")).toBe(false);
		const vp8x = requireWebpChunk(bytes, "VP8X");
		const flags = bytes[vp8x.payloadStart] as number;
		expect(flags & 0x08).toBe(0x08);
		expect(flags & 0x04).toBe(0);

		const report = await inspect(bytes);
		const privacy = report.entries.filter((e) => e.category === "privacy");
		expect(privacy.map((entry) => entry.key)).toEqual(["author.name"]);
		expect(privacy[0]?.value).toBe("EDITED_AUTHOR_WEBP");
		const orientation = entryById(report.entries, "orientation");
		expect(orientation.category).toBe("rendering");
		expect(orientation.value).toBe("right-top");

		const retainedOrientation = receipt.retained.find(
			(entry) => entry.key === "orientation",
		);
		expect(retainedOrientation?.retainReason).toBe("rendering");
		expect(
			receipt.retained.some(
				(entry) =>
					entry.key === "author.name" && entry.retainReason === "user-edit",
			),
		).toBe(true);
	});
});

describe("JPEG XMP and IPTC report completeness", () => {
	const XMP_VALUES = {
		creator: "CREATOR_XMP_JPEG",
		title: "TITLE_XMP_JPEG_КИРИЛЛИЦА",
		description: "DESC_XMP_JPEG",
		subjects: ["SUBJ1_JPEG", "SUBJ2_JPEG"],
		rights: "RIGHTS_XMP_JPEG",
		creatorTool: "TOOL_XMP_JPEG",
		createDate: "2024-05-17T14:32:08Z",
		city: "CITY_XMP_JPEG",
	};

	function richJpeg(): Uint8Array {
		const base = buildJpeg({
			exif: { make: "JPEGCAM", artist: "EXIF_ARTIST_JPEG" },
		});
		return insertAfterJfif(base, [xmpApp1(xmpXml(XMP_VALUES)), iptcApp13()]);
	}

	it("surfaces XMP and IPTC fields alongside EXIF without hiding carriers", async () => {
		const report = await inspect(richJpeg());
		expectUniqueEntryIds(report.entries);

		expect(entryById(report.entries, "author.name").value).toBe(
			"EXIF_ARTIST_JPEG",
		);
		expect(entryById(report.entries, "author.xmp").value).toBe(
			"CREATOR_XMP_JPEG",
		);
		expect(entryById(report.entries, "author.iptc").value).toBe(
			"IPTC_BYLINE_JPEG",
		);
		expect(entryById(report.entries, "author.iptc.title").value).toBe(
			"IPTC_BYLINE_TITLE_JPEG",
		);
		expect(entryById(report.entries, "author.rights").value).toBe(
			"RIGHTS_XMP_JPEG",
		);
		expect(entryById(report.entries, "author.iptc.copyright").value).toBe(
			"IPTC_COPYRIGHT_JPEG",
		);
		expect(entryById(report.entries, "title.xmp").value).toBe(
			"TITLE_XMP_JPEG_КИРИЛЛИЦА",
		);
		expect(entryById(report.entries, "title.iptc").value).toBe(
			"IPTC_OBJECT_JPEG",
		);
		expect(entryById(report.entries, "description.xmp").value).toBe(
			"DESC_XMP_JPEG",
		);
		expect(entryById(report.entries, "description.iptc").value).toBe(
			"IPTC_CAPTION_JPEG",
		);
		expect(entryById(report.entries, "subject.xmp").value).toBe(
			"SUBJ1_JPEG, SUBJ2_JPEG",
		);
		expect(entryById(report.entries, "keywords.iptc").value).toBe(
			"IPTC_KEYWORD1_JPEG, IPTC_KEYWORD2_JPEG",
		);
		expect(entryById(report.entries, "headline.iptc").value).toBe(
			"IPTC_HEADLINE_JPEG",
		);
		expect(entryById(report.entries, "location.city.xmp").value).toBe(
			"CITY_XMP_JPEG",
		);
		expect(entryById(report.entries, "location.city").value).toBe(
			"IPTC_CITY_JPEG",
		);
		expect(entryById(report.entries, "location.country").value).toBe(
			"IPTC_COUNTRY_JPEG",
		);
		expect(entryById(report.entries, "timestamp.xmp.created").value).toBe(
			"2024-05-17T14:32:08Z",
		);
		expect(entryById(report.entries, "software.xmp").value).toBe(
			"TOOL_XMP_JPEG",
		);
	});

	it("clean removes all XMP/IPTC/EXIF carriers and verifies", async () => {
		const { bytes, receipt } = await clean(richJpeg());
		expect(receipt.verified).toBe(true);

		const removedIds = new Set(receipt.removed.map((entry) => entry.id));
		for (const id of [
			"author.xmp",
			"title.xmp",
			"description.xmp",
			"subject.xmp",
			"location.city.xmp",
			"author.iptc",
			"author.iptc.title",
			"keywords.iptc",
			"headline.iptc",
			"title.iptc",
			"location.country",
		]) {
			expect(removedIds.has(id), `receipt removed ${id}`).toBe(true);
		}

		for (const sentinel of [
			"EXIF_ARTIST_JPEG",
			"CREATOR_XMP_JPEG",
			"TITLE_XMP_JPEG",
			"IPTC_BYLINE_JPEG",
			"IPTC_HEADLINE_JPEG",
			"IPTC_KEYWORD1_JPEG",
		]) {
			expect(bufferContains(bytes, sentinel)).toBe(false);
		}

		const { segments } = parseJpeg(bytes);
		expect(segments.some((segment) => segment.marker === 0xe1)).toBe(false);
		expect(segments.some((segment) => segment.marker === 0xed)).toBe(false);

		const after = await inspect(bytes);
		expect(after.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
	});
});
