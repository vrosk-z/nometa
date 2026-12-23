import { describe, expect, it } from "vitest";
import { buildTiff } from "../src/exif-writer.js";
import { CoreError, clean, edit, inspect } from "../src/index.js";
import { jpegModule } from "../src/jpeg/index.js";
import { parseJpeg } from "../src/jpeg/segments.js";
import { bufferContains, buildJpeg } from "./helpers/jpeg.js";

const encoder = new TextEncoder();
const utf8 = (text: string): Uint8Array => encoder.encode(text);

function ascii(text: string): Uint8Array {
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i += 1) {
		out[i] = text.charCodeAt(i) & 0xff;
	}
	return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

function markerSegment(marker: number, payload: Uint8Array): Uint8Array {
	const segLen = payload.length + 2;
	const seg = new Uint8Array(4 + payload.length);
	seg[0] = 0xff;
	seg[1] = marker;
	seg[2] = (segLen >> 8) & 0xff;
	seg[3] = segLen & 0xff;
	seg.set(payload, 4);
	return seg;
}

/** Insert segments immediately after the standard JFIF APP0 segment. */
function insertAfterJfif(base: Uint8Array, segments: Uint8Array[]): Uint8Array {
	if (base[2] !== 0xff || base[3] !== 0xe0) {
		throw new Error("expected APP0 immediately after SOI");
	}
	const app0Length = ((base[4] as number) << 8) | (base[5] as number);
	const split = 2 + 2 + app0Length;
	return concat([base.subarray(0, split), ...segments, base.subarray(split)]);
}

function uniqueIds(entries: Array<{ id: string }>): boolean {
	return new Set(entries.map((entry) => entry.id)).size === entries.length;
}

function xmpPacket(values: {
	creator: string;
	title: string;
	description: string;
	rights: string;
	tool: string;
	subject: [string, string];
	city: string;
}): string {
	return (
		'<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
		'<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
		'<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
		'<rdf:Description rdf:about="" ' +
		'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
		'xmlns:xmp="http://ns.adobe.com/xap/1.0/" ' +
		'xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" ' +
		`xmp:CreatorTool="${values.tool}">` +
		`<dc:creator><rdf:Seq><rdf:li>${values.creator}</rdf:li></rdf:Seq></dc:creator>` +
		`<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${values.title}</rdf:li></rdf:Alt></dc:title>` +
		`<dc:description><rdf:Alt><rdf:li>${values.description}</rdf:li></rdf:Alt></dc:description>` +
		`<dc:rights><rdf:Alt><rdf:li>${values.rights}</rdf:li></rdf:Alt></dc:rights>` +
		`<dc:subject><rdf:Bag><rdf:li>${values.subject[0]}</rdf:li><rdf:li>${values.subject[1]}</rdf:li></rdf:Bag></dc:subject>` +
		`<photoshop:City>${values.city}</photoshop:City>` +
		"</rdf:Description></rdf:RDF></x:xmpmeta>" +
		'<?xpacket end="w"?>'
	);
}

function standardXmpApp1(xml: string): Uint8Array {
	return markerSegment(
		0xe1,
		concat([ascii("http://ns.adobe.com/xap/1.0/\0"), utf8(xml)]),
	);
}

function extensionXmpApp1(
	payload: Uint8Array,
	total = 0,
	offset = 0,
): Uint8Array {
	const header = new Uint8Array(40);
	header.set(ascii("01234567890123456789012345678901"), 0);
	new DataView(header.buffer).setUint32(32, total, false);
	new DataView(header.buffer).setUint32(36, offset, false);
	return markerSegment(
		0xe1,
		concat([ascii("http://ns.adobe.com/xmp/extension/\0"), header, payload]),
	);
}

describe("APP0 handling", () => {
	it("reports and removes unknown APP0 payloads while keeping plain JFIF", async () => {
		const sentinel = "UNKNOWN_APP0_SENTINEL";
		const jpeg = insertAfterJfif(buildJpeg(), [
			markerSegment(0xe0, ascii(sentinel)),
		]);

		const report = await inspect(jpeg);
		const unknown = report.entries.find(
			(entry) => entry.key === "segment.unknown",
		);
		expect(unknown).toBeDefined();
		expect(unknown?.category).toBe("privacy");
		expect(unknown?.value).toContain(sentinel);
		expect((await jpegModule.verify(jpeg)).verified).toBe(false);

		const { bytes, receipt } = await clean(jpeg);
		expect(receipt.verified).toBe(true);
		expect(
			receipt.removed.some((entry) => entry.key === "segment.unknown"),
		).toBe(true);
		expect(bufferContains(bytes, sentinel)).toBe(false);
		const app0Segments = parseJpeg(bytes).segments.filter(
			(segment) => segment.marker === 0xe0,
		);
		expect(app0Segments).toHaveLength(1);
		expect((await jpegModule.verify(bytes)).verified).toBe(true);
	});

	it("reports and removes a non-standard JFIF APP0 with thumbnail data", async () => {
		const jfifThumb = concat([
			ascii("JFIF\0"),
			new Uint8Array([0x01, 0x02, 0x00, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01]),
			ascii("JFIF_THUMB_SENTINEL"),
		]);
		const jpeg = insertAfterJfif(buildJpeg(), [markerSegment(0xe0, jfifThumb)]);
		const report = await inspect(jpeg);
		expect(
			report.entries.some(
				(entry) =>
					entry.category === "privacy" && entry.key === "segment.unknown",
			),
		).toBe(true);

		const { bytes, receipt } = await clean(jpeg);
		expect(receipt.verified).toBe(true);
		expect(bufferContains(bytes, "JFIF_THUMB_SENTINEL")).toBe(false);
		expect(bufferContains(bytes, "JFIF_THUMB_SENTINEL")).toBe(false);
	});

	it("reports JFXX thumbnails and removes embedded EXIF metadata", async () => {
		const sentinel = "JFXX_THUMB_ARTIST_SENTINEL";
		const embedded = buildJpeg({
			exif: { artist: sentinel, make: "THUMBCAM" },
		});
		const jfxx = concat([ascii("JFXX\0"), new Uint8Array([0x10]), embedded]);
		const jpeg = insertAfterJfif(buildJpeg(), [markerSegment(0xe0, jfxx)]);

		const report = await inspect(jpeg);
		expect(
			report.entries.some((entry) => entry.key === "thumbnail.embedded"),
		).toBe(true);
		const author = report.entries.find((entry) => entry.key === "author.name");
		expect(author?.value).toBe(sentinel);
		expect((await jpegModule.verify(jpeg)).verified).toBe(false);

		const { bytes, receipt } = await clean(jpeg);
		expect(receipt.verified).toBe(true);
		expect(bufferContains(bytes, sentinel)).toBe(false);
		expect(bufferContains(bytes, "THUMBCAM")).toBe(false);
		expect(
			receipt.removed.some((entry) => entry.key === "thumbnail.embedded"),
		).toBe(true);
		expect(
			parseJpeg(bytes).segments.filter((s) => s.marker === 0xe0),
		).toHaveLength(1);
		expect((await jpegModule.verify(bytes)).verified).toBe(true);
	});
});

describe("trailing bytes after EOI", () => {
	it("removes and reports an appended COM segment", async () => {
		const sentinel = "TRAILING_COM_SENTINEL";
		const base = buildJpeg();
		const dirty = concat([base, markerSegment(0xfe, ascii(sentinel))]);

		const report = await inspect(dirty);
		expect(uniqueIds(report.entries)).toBe(true);
		expect(report.entries.some((entry) => entry.key === "trailing.data")).toBe(
			true,
		);
		const comment = report.entries.find((entry) => entry.key === "comment");
		expect(comment?.value).toBe(sentinel);
		expect((await jpegModule.verify(dirty)).verified).toBe(false);

		const { bytes, receipt } = await clean(dirty);
		expect(receipt.verified).toBe(true);
		expect(Array.from(bytes.subarray(-2))).toEqual([0xff, 0xd9]);
		expect(bytes.length).toBeLessThan(dirty.length);
		expect(bufferContains(bytes, sentinel)).toBe(false);
		expect(
			receipt.removed.some((entry) => entry.id.startsWith("trailing.")),
		).toBe(true);
		expect((await jpegModule.verify(bytes)).verified).toBe(true);
	});

	it("reports and removes appended EXIF APP1 metadata", async () => {
		const sentinel = "TRAILING_EXIF_SENTINEL";
		const exifPayload = concat([
			ascii("Exif\0\0"),
			buildTiff({ artist: sentinel, description: "TRAILING_DESC" }, 1),
		]);
		const dirty = concat([buildJpeg(), markerSegment(0xe1, exifPayload)]);

		const report = await inspect(dirty);
		expect(uniqueIds(report.entries)).toBe(true);
		const author = report.entries.find((entry) => entry.key === "author.name");
		expect(author?.value).toBe(sentinel);
		expect(author?.id.startsWith("trailing.")).toBe(true);
		expect(report.entries.some((entry) => entry.key === "trailing.data")).toBe(
			true,
		);

		const { bytes, receipt } = await clean(dirty);
		expect(receipt.verified).toBe(true);
		expect(bufferContains(bytes, sentinel)).toBe(false);
		expect(bufferContains(bytes, "TRAILING_DESC")).toBe(false);
		expect(Array.from(bytes.subarray(-2))).toEqual([0xff, 0xd9]);
		expect(receipt.removed.some((entry) => entry.key === "author.name")).toBe(
			true,
		);
		expect((await jpegModule.verify(bytes)).verified).toBe(true);
	});

	it("removes arbitrary trailing payload and keeps clean files warning-free", async () => {
		const sentinel = "TRAILING_RAW_SENTINEL";
		const dirty = concat([buildJpeg(), ascii(sentinel)]);
		const report = await inspect(dirty);
		expect(
			report.entries.filter((entry) => entry.category === "privacy"),
		).toHaveLength(1);
		expect(report.entries[0]?.key).toBe("trailing.data");

		const { bytes, receipt } = await clean(dirty);
		expect(receipt.verified).toBe(true);
		expect(bufferContains(bytes, sentinel)).toBe(false);
		expect(receipt.removed.some((entry) => entry.key === "trailing.data")).toBe(
			true,
		);
		expect(Array.from(bytes.subarray(-2))).toEqual([0xff, 0xd9]);

		const cleanBase = await clean(buildJpeg());
		expect(
			cleanBase.receipt.removed.some((entry) => entry.key === "trailing.data"),
		).toBe(false);
	});

	it("edit() also strips trailing data and reports it", async () => {
		const sentinel = "TRAILING_EDIT_SENTINEL";
		const dirty = concat([
			buildJpeg({ exif: { artist: "OLD_ARTIST" } }),
			markerSegment(0xfe, ascii(sentinel)),
		]);
		const { bytes, receipt } = await edit(dirty, [
			{ key: "author.name", value: "Edited Author" },
		]);
		expect(receipt.verified).toBe(true);
		expect(bufferContains(bytes, sentinel)).toBe(false);
		expect(bufferContains(bytes, "OLD_ARTIST")).toBe(false);
		expect(bufferContains(bytes, "Edited Author")).toBe(true);
		expect(Array.from(bytes.subarray(-2))).toEqual([0xff, 0xd9]);
		expect(
			receipt.removed.some((entry) => entry.id.startsWith("trailing.")),
		).toBe(true);
	});
});

describe("multiple XMP APP1 carriers", () => {
	it("reports and removes two standard packets plus an extended packet", async () => {
		const p1 = xmpPacket({
			creator: "MULTI_XMP_CREATOR_1",
			title: "MULTI_XMP_TITLE_1",
			description: "MULTI_XMP_DESC_1",
			rights: "MULTI_XMP_RIGHTS_1",
			tool: "MULTI_XMP_TOOL_1",
			subject: ["MULTI_SUBJ_A", "MULTI_SUBJ_B"],
			city: "MULTI_CITY_1",
		});
		const p2 = xmpPacket({
			creator: "MULTI_XMP_CREATOR_2",
			title: "MULTI_XMP_TITLE_2",
			description: "MULTI_XMP_DESC_2",
			rights: "MULTI_XMP_RIGHTS_2",
			tool: "MULTI_XMP_TOOL_2",
			subject: ["MULTI_SUBJ_C", "MULTI_SUBJ_D"],
			city: "MULTI_CITY_2",
		});
		const p3 = xmpPacket({
			creator: "MULTI_XMP_CREATOR_3",
			title: "MULTI_XMP_TITLE_3",
			description: "MULTI_XMP_DESC_3",
			rights: "MULTI_XMP_RIGHTS_3",
			tool: "MULTI_XMP_TOOL_3",
			subject: ["MULTI_SUBJ_E", "MULTI_SUBJ_F"],
			city: "MULTI_CITY_3",
		});
		const jpeg = insertAfterJfif(buildJpeg(), [
			standardXmpApp1(p1),
			standardXmpApp1(p2),
			extensionXmpApp1(utf8(p3), utf8(p3).length, 0),
		]);

		const report = await inspect(jpeg);
		expect(uniqueIds(report.entries)).toBe(true);
		const byId = new Map(report.entries.map((entry) => [entry.id, entry]));
		expect(byId.get("author.xmp")?.value).toBe("MULTI_XMP_CREATOR_1");
		expect(byId.get("author.xmp.2")?.value).toBe("MULTI_XMP_CREATOR_2");
		expect(byId.get("author.xmp.3")?.value).toBe("MULTI_XMP_CREATOR_3");
		expect(byId.get("title.xmp.2")?.value).toBe("MULTI_XMP_TITLE_2");
		expect(byId.get("title.xmp.3")?.value).toBe("MULTI_XMP_TITLE_3");
		expect(byId.get("description.xmp.3")?.value).toBe("MULTI_XMP_DESC_3");
		expect(byId.get("location.city.xmp.2")?.value).toBe("MULTI_CITY_2");
		expect(byId.get("software.xmp.3")?.value).toBe("MULTI_XMP_TOOL_3");

		expect((await jpegModule.verify(jpeg)).verified).toBe(false);

		const { bytes, receipt } = await clean(jpeg);
		expect(receipt.verified).toBe(true);
		const removedIds = new Set(receipt.removed.map((entry) => entry.id));
		for (const id of [
			"author.xmp",
			"author.xmp.2",
			"author.xmp.3",
			"title.xmp",
			"title.xmp.2",
			"title.xmp.3",
			"description.xmp.3",
			"location.city.xmp.2",
			"software.xmp.3",
		]) {
			expect(removedIds.has(id), `removed ${id}`).toBe(true);
		}
		for (const sentinel of [
			"MULTI_XMP_CREATOR_1",
			"MULTI_XMP_CREATOR_2",
			"MULTI_XMP_CREATOR_3",
			"MULTI_XMP_TITLE_2",
			"MULTI_XMP_TOOL_3",
		]) {
			expect(bufferContains(bytes, sentinel)).toBe(false);
		}
		expect(parseJpeg(bytes).segments.some((s) => s.marker === 0xe1)).toBe(
			false,
		);
		const after = await inspect(bytes);
		expect(
			after.entries.filter((entry) => entry.category === "privacy"),
		).toHaveLength(0);
	});

	it("emits a generic presence entry for an unparseable extension packet", async () => {
		const sentinel = "EXTENSION_XMP_SENTINEL";
		const jpeg = insertAfterJfif(buildJpeg(), [
			extensionXmpApp1(ascii(sentinel), sentinel.length, 0),
		]);
		const report = await inspect(jpeg);
		const extension = report.entries.find(
			(entry) => entry.id === "xmp.extension",
		);
		expect(extension?.category).toBe("privacy");
		expect(extension?.key).toBe("xmp");

		const { bytes, receipt } = await clean(jpeg);
		expect(receipt.verified).toBe(true);
		expect(bufferContains(bytes, sentinel)).toBe(false);
		expect(receipt.removed.some((entry) => entry.id === "xmp.extension")).toBe(
			true,
		);
	});
});

describe("edit validation hardening", () => {
	it("rejects impossible calendar dates and times with INVALID_EDIT_VALUE", async () => {
		for (const bad of [
			"2020:13:01 25:00:00",
			"2020:02:30 00:00:00",
			"2021:02:29 00:00:00",
			"2020:01:01 24:00:00",
			"2020-02-30T00:00:00Z",
		]) {
			await expect(
				edit(buildJpeg(), [{ key: "timestamp.original", value: bad }]),
			).rejects.toMatchObject({
				code: "INVALID_EDIT_VALUE",
				message: expect.stringContaining("timestamp.original"),
			});
		}
		await expect(
			edit(buildJpeg(), [
				{ key: "timestamp.modified", value: "2020:02:30 00:00:00" },
			]),
		).rejects.toMatchObject({
			code: "INVALID_EDIT_VALUE",
			message: expect.stringContaining("timestamp.modified"),
		});
	});

	it("accepts leap-day dates in EXIF and ISO forms", async () => {
		const exifLeap = await edit(buildJpeg(), [
			{ key: "timestamp.original", value: "2020:02:29 23:59:59" },
		]);
		expect(exifLeap.receipt.verified).toBe(true);
		const report = await inspect(exifLeap.bytes);
		expect(
			report.entries.find((entry) => entry.key === "timestamp.original")?.value,
		).toBe("2020:02:29 23:59:59");

		const isoLeap = await edit(buildJpeg(), [
			{ key: "timestamp.original", value: "2024-02-29T12:34:56Z" },
		]);
		expect(isoLeap.receipt.verified).toBe(true);
		expect(
			(await inspect(isoLeap.bytes)).entries.find(
				(entry) => entry.key === "timestamp.original",
			)?.value,
		).toBe("2024:02:29 12:34:56");
	});

	it("validates JPEG APP1 payload size before writing output", async () => {
		const nearLimit = "a".repeat(65499);
		const ok = await edit(buildJpeg(), [
			{ key: "description", value: nearLimit },
		]);
		expect(ok.receipt.verified).toBe(true);
		expect(bufferContains(ok.bytes, nearLimit)).toBe(true);

		const tooLong = "b".repeat(65500);
		await expect(
			edit(buildJpeg(), [{ key: "description", value: tooLong }]),
		).rejects.toMatchObject({
			code: "INVALID_EDIT_VALUE",
			message: expect.stringContaining("description"),
		});

		const huge = "c".repeat(70000);
		await expect(
			edit(buildJpeg(), [{ key: "author.name", value: huge }]),
		).rejects.toMatchObject({
			code: "INVALID_EDIT_VALUE",
			message: expect.stringContaining("author.name"),
		});
	});

	it("keeps malformed JPEG parser/decode errors typed as CoreError", async () => {
		const malformedExif = markerSegment(
			0xe1,
			concat([
				ascii("Exif\0\0"),
				new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0xff, 0xff, 0xff, 0xff]),
			]),
		);
		const jpeg = insertAfterJfif(buildJpeg(), [malformedExif]);
		let caught: unknown;
		try {
			await inspect(jpeg);
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) {
			expect(caught).toBeInstanceOf(CoreError);
		}

		const truncated = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0]);
		await expect(inspect(truncated)).rejects.toBeInstanceOf(CoreError);
	});
});
