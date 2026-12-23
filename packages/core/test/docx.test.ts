import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOMParser, type Document as XmlDocument } from "@xmldom/xmldom";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { docxModule } from "../src/docx/index.js";
import { CoreError } from "../src/errors.js";
import { inspect } from "../src/index.js";
import { CleanOptionsSchema } from "../src/report.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures/docx");

function load(name: string): Uint8Array {
	return new Uint8Array(readFileSync(join(FIXTURES, name)));
}

const DEFAULTS = CleanOptionsSchema.parse({});

/** Re-unzip cleaned bytes and parse a part into a DOM document. */
function parsePart(bytes: Uint8Array, part: string): XmlDocument {
	const files = unzipSync(bytes);
	const raw = files[part];
	if (!raw) {
		throw new Error(`part ${part} missing`);
	}
	return new DOMParser().parseFromString(strFromU8(raw), "text/xml");
}

function partExists(bytes: Uint8Array, part: string): boolean {
	return part in unzipSync(bytes);
}

/** Raw-byte substring search over the whole archive (sentinel-absence check). */
function archiveContains(bytes: Uint8Array, needle: string): boolean {
	const files = unzipSync(bytes);
	for (const part of Object.values(files)) {
		if (strFromU8(part).includes(needle)) {
			return true;
		}
	}
	return false;
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const DC = "http://purl.org/dc/elements/1.1/";
const CP =
	"http://schemas.openxmlformats.org/package/2006/metadata/core-properties";
const EXT =
	"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties";

/** textContent of the first NS element, or "" when absent. */
function firstText(doc: XmlDocument, ns: string, local: string): string {
	const list = doc.getElementsByTagNameNS(ns, local);
	return list.length > 0 ? (list.item(0)?.textContent ?? "").trim() : "";
}

/** Every w:author attribute value found under a body part. */
function allAuthors(doc: XmlDocument): string[] {
	const out: string[] = [];
	const all = doc.getElementsByTagName("*");
	for (let i = 0; i < all.length; i += 1) {
		const el = all.item(i);
		const a = el?.getAttributeNS(W, "author");
		if (a !== null && a !== undefined) {
			out.push(a);
		}
	}
	return out;
}

describe("detect", () => {
	it("accepts a real docx, recognizes a Wordprocessing package missing document.xml, and rejects non-docx", () => {
		expect(docxModule.detect(load("core-props.docx"))).toBe(true);
		expect(docxModule.detect(load("everything.docx"))).toBe(true);
		expect(docxModule.detect(load("malformed/not-a-zip.bin"))).toBe(false);
		// Content types identify WordprocessingML even though word/document.xml
		// is absent, so inspect() reports INVALID_STRUCTURE rather than lying
		// that the format is unsupported.
		expect(docxModule.detect(load("malformed/zip-without-document.docx"))).toBe(
			true,
		);
	});

	it("rejects generic and spreadsheet OOXML ZIPs lacking document.xml", async () => {
		const contentTypesNs =
			"http://schemas.openxmlformats.org/package/2006/content-types";
		const generic = zipSync({
			"[Content_Types].xml": strToU8(
				`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="${contentTypesNs}"><Default Extension="xml" ContentType="application/xml"/></Types>`,
			),
			"readme.txt": strToU8("not an office package"),
		});
		const xlsx = zipSync({
			"[Content_Types].xml": strToU8(
				`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="${contentTypesNs}"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
			),
			"xl/workbook.xml": strToU8("<workbook/>"),
		});

		expect(docxModule.detect(generic)).toBe(false);
		expect(docxModule.detect(xlsx)).toBe(false);

		for (const bytes of [generic, xlsx]) {
			await expect(inspect(bytes)).rejects.toMatchObject({
				code: "UNSUPPORTED_FORMAT",
			});
		}
	});

	it("does not throw on arbitrary garbage", () => {
		expect(() =>
			docxModule.detect(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])),
		).not.toThrow();
		expect(() => docxModule.detect(new Uint8Array([1, 2, 3]))).not.toThrow();
	});
});

describe("inspect", () => {
	it("surfaces core + app identity fields", async () => {
		const { entries } = await docxModule.inspect(load("core-props.docx"));
		const keys = entries.map((e) => e.key);
		expect(keys).toContain("creator");
		expect(keys).toContain("lastModifiedBy");
		expect(keys).toContain("company");

		const creator = entries.find((e) => e.key === "creator");
		expect(creator?.value).toBe("SENTINEL_CREATOR");
		expect(creator?.risk?.severity).toBe("high");
		const lmb = entries.find((e) => e.key === "lastModifiedBy");
		expect(lmb?.risk?.severity).toBe("high");
	});

	it("surfaces tracked-change authors in document AND header parts", async () => {
		const { entries } = await docxModule.inspect(load("tracked-changes.docx"));
		const tc = entries.filter((e) => e.key === "trackedChange.author");
		const values = tc.map((e) => e.value);
		expect(values).toContain("SENTINEL_TC_AUTHOR");
		expect(values).toContain("SENTINEL_TC_AUTHOR2");
		// The header author is the commonly-missed one.
		expect(values).toContain("SENTINEL_HEADER_AUTHOR");
	});

	it("surfaces comment authors, comment text, and people.xml editors", async () => {
		const { entries } = await docxModule.inspect(load("comments.docx"));
		const keys = entries.map((e) => e.key);
		expect(keys).toContain("comment.author");
		expect(keys).toContain("comment.text");
		expect(keys).toContain("person");

		const person = entries.find((e) => e.key === "person");
		expect(person?.value).toBe("SENTINEL_PERSON");
		expect(person?.risk?.severity).toBe("high");
	});

	it("surfaces rsid session fingerprints", async () => {
		const { entries } = await docxModule.inspect(load("rsids.docx"));
		const rsids = entries.filter((e) => e.key === "rsid");
		expect(rsids.length).toBeGreaterThanOrEqual(1);
		expect(rsids.some((e) => e.value === "SENTINEL_RSID")).toBe(true);
	});

	it("surfaces custom properties", async () => {
		const { entries } = await docxModule.inspect(load("custom-props.docx"));
		const custom = entries.find((e) => e.key === "custom");
		expect(custom).toBeDefined();
		expect(custom?.value).toBe("SENTINEL_CUSTOM_VALUE");
	});

	it("surfaces embedded-image metadata from word/media", async () => {
		const { entries } = await docxModule.inspect(load("everything.docx"));
		const media = entries.find((e) => e.key === "media.exif");
		expect(media).toBeDefined();
		expect(media?.value).toContain("SENTINEL_MEDIA_CAM");
	});

	it("reports nothing privacy-bearing for the clean baseline", async () => {
		const { entries } = await docxModule.inspect(load("clean.docx"));
		expect(entries.filter((e) => e.category === "privacy")).toHaveLength(0);
	});

	it("throws INVALID_STRUCTURE when word/document.xml is absent", async () => {
		const bytes = load("malformed/zip-without-document.docx");
		// Top-level routing must recognize the package as DOCX, not reject the
		// bytes as an unsupported signature.
		await expect(inspect(bytes)).rejects.toMatchObject({
			code: "INVALID_STRUCTURE",
			message: expect.stringContaining("word/document.xml"),
		});
		// Direct module inspect behaves the same way.
		const run = async () => docxModule.inspect(bytes);
		await expect(run()).rejects.toBeInstanceOf(CoreError);
		try {
			await run();
		} catch (e) {
			expect((e as CoreError).code).toBe("INVALID_STRUCTURE");
			expect((e as CoreError).message).toContain("word/document.xml");
		}
	});
});

describe("strip: identity (default options)", () => {
	it("blanks core identity fields and clears timestamps by default", async () => {
		const { bytes, removed } = await docxModule.strip(
			load("core-props.docx"),
			DEFAULTS,
		);
		const core = parsePart(bytes, "docProps/core.xml");
		expect(firstText(core, DC, "creator")).toBe("");
		expect(firstText(core, CP, "lastModifiedBy")).toBe("");
		expect(firstText(core, CP, "revision")).toBe("");
		expect(firstText(core, "http://purl.org/dc/terms/", "created")).toBe("");
		expect(firstText(core, "http://purl.org/dc/terms/", "modified")).toBe("");

		const app = parsePart(bytes, "docProps/app.xml");
		expect(firstText(app, EXT, "Company")).toBe("");

		expect(removed.some((e) => e.key === "creator")).toBe(true);
		expect(archiveContains(bytes, "SENTINEL_CREATOR")).toBe(false);
		expect(archiveContains(bytes, "SENTINEL_LASTMODBY")).toBe(false);
		expect(archiveContains(bytes, "SENTINEL_COMPANY")).toBe(false);
	});

	it("keeps timestamps when keepTimestamps is set, as retained/user-choice", async () => {
		const { bytes, retained } = await docxModule.strip(
			load("core-props.docx"),
			{
				...DEFAULTS,
				keepTimestamps: true,
			},
		);
		const core = parsePart(bytes, "docProps/core.xml");
		expect(firstText(core, "http://purl.org/dc/terms/", "created")).toBe(
			"2020-01-01T00:00:00Z",
		);
		// Identity is still gone even with timestamps kept.
		expect(firstText(core, DC, "creator")).toBe("");
		const kept = retained.find((e) => e.key === "created");
		expect(kept?.retainReason).toBe("user-choice");
	});

	it("deletes custom.xml plus its Content_Types override and relationship", async () => {
		const { bytes } = await docxModule.strip(
			load("custom-props.docx"),
			DEFAULTS,
		);
		expect(partExists(bytes, "docProps/custom.xml")).toBe(false);
		const ct = strFromU8(unzipSync(bytes)["[Content_Types].xml"] as Uint8Array);
		expect(ct).not.toContain("custom.xml");
		const rootRels = strFromU8(unzipSync(bytes)["_rels/.rels"] as Uint8Array);
		expect(rootRels).not.toContain("custom.xml");
		expect(archiveContains(bytes, "SENTINEL_CUSTOM_VALUE")).toBe(false);
	});

	it("deletes people.xml and strips all rsids", async () => {
		const comments = await docxModule.strip(load("comments.docx"), DEFAULTS);
		expect(partExists(comments.bytes, "word/people.xml")).toBe(false);
		expect(archiveContains(comments.bytes, "SENTINEL_PERSON")).toBe(false);

		const rsids = await docxModule.strip(load("rsids.docx"), DEFAULTS);
		expect(archiveContains(rsids.bytes, "rsid")).toBe(false);
		expect(archiveContains(rsids.bytes, "SENTINEL_RSID")).toBe(false);
	});

	it("blanks tracked-change authors in document AND header without touching text", async () => {
		const { bytes } = await docxModule.strip(
			load("tracked-changes.docx"),
			DEFAULTS,
		);
		const doc = parsePart(bytes, "word/document.xml");
		expect(allAuthors(doc).every((a) => a === "")).toBe(true);
		const hdr = parsePart(bytes, "word/header1.xml");
		expect(allAuthors(hdr).every((a) => a === "")).toBe(true);

		// Author identity gone from raw bytes...
		expect(archiveContains(bytes, "SENTINEL_TC_AUTHOR")).toBe(false);
		expect(archiveContains(bytes, "SENTINEL_HEADER_AUTHOR")).toBe(false);
		// ...but the inserted/deleted TEXT is untouched (markup kept by default).
		expect(archiveContains(bytes, "INSERTED_TEXT")).toBe(true);
		expect(archiveContains(bytes, "DELETED_TEXT")).toBe(true);
	});

	it("blanks comment authors but keeps comment content, warning COMMENTS_PRESENT", async () => {
		const { bytes, warnings, retained } = await docxModule.strip(
			load("comments.docx"),
			DEFAULTS,
		);
		expect(partExists(bytes, "word/comments.xml")).toBe(true);
		const comments = parsePart(bytes, "word/comments.xml");
		expect(allAuthors(comments).every((a) => a === "")).toBe(true);
		expect(archiveContains(bytes, "SENTINEL_COMMENT_AUTHOR")).toBe(false);
		// Comment body text is user content -> kept.
		expect(archiveContains(bytes, "COMMENT_BODY_TEXT")).toBe(true);
		expect(warnings).toContain("COMMENTS_PRESENT");
		expect(retained.some((e) => e.key === "comment.text")).toBe(true);
	});

	it("warns TRACKED_CHANGES_PRESENT and EMBEDDED_IMAGES_NOT_CLEANED", async () => {
		const { warnings, removed, retained } = await docxModule.strip(
			load("everything.docx"),
			DEFAULTS,
		);
		expect(warnings).toContain("TRACKED_CHANGES_PRESENT");
		expect(warnings).toContain("COMMENTS_PRESENT");
		expect(warnings).toContain("EMBEDDED_IMAGES_NOT_CLEANED");
		// v1 does not clean media: the receipt must not claim it was removed.
		expect(removed.some((e) => e.key === "media.exif")).toBe(false);
		const media = retained.find((e) => e.key === "media.exif");
		expect(media?.retainReason).toBe("unsupported");
	});
});

describe("strip: content ops (consent-gated)", () => {
	it("removeComments deletes the part and its refs", async () => {
		const { bytes, warnings } = await docxModule.strip(load("comments.docx"), {
			...DEFAULTS,
			removeComments: true,
		});
		expect(partExists(bytes, "word/comments.xml")).toBe(false);
		expect(archiveContains(bytes, "COMMENT_BODY_TEXT")).toBe(false);
		const doc = parsePart(bytes, "word/document.xml");
		expect(doc.getElementsByTagNameNS(W, "commentReference").length).toBe(0);
		expect(doc.getElementsByTagNameNS(W, "commentRangeStart").length).toBe(0);
		expect(warnings).not.toContain("COMMENTS_PRESENT");
	});

	it("acceptTrackedChanges keeps inserted text and drops deleted text", async () => {
		const { bytes, warnings } = await docxModule.strip(
			load("tracked-changes.docx"),
			{ ...DEFAULTS, acceptTrackedChanges: true },
		);
		const doc = parsePart(bytes, "word/document.xml");
		expect(doc.getElementsByTagNameNS(W, "ins").length).toBe(0);
		expect(doc.getElementsByTagNameNS(W, "del").length).toBe(0);
		// Inserted text survives (accepted); deleted text is gone.
		expect(archiveContains(bytes, "INSERTED_TEXT")).toBe(true);
		expect(archiveContains(bytes, "DELETED_TEXT")).toBe(false);
		expect(archiveContains(bytes, "KEPT_TEXT")).toBe(true);
		// Header insertion is also accepted.
		const hdr = parsePart(bytes, "word/header1.xml");
		expect(hdr.getElementsByTagNameNS(W, "ins").length).toBe(0);
		expect(archiveContains(bytes, "HEADER_INSERTED")).toBe(true);
		expect(warnings).not.toContain("TRACKED_CHANGES_PRESENT");
	});
});

describe("verify + validity", () => {
	it("verifies a fully cleaned everything.docx with zero identity leftovers", async () => {
		const { bytes } = await docxModule.strip(load("everything.docx"), {
			...DEFAULTS,
			removeComments: true,
			acceptTrackedChanges: true,
		});
		const { verified, leftovers } = await docxModule.verify(bytes);
		expect(leftovers).toHaveLength(0);
		expect(verified).toBe(true);
	});

	it("verifies default-cleaned everything.docx (content kept, identity gone)", async () => {
		const { bytes } = await docxModule.strip(load("everything.docx"), DEFAULTS);
		const { verified } = await docxModule.verify(bytes);
		// Identity is gone; comment/tracked-change TEXT kept by consent is not a
		// failure. verify only counts identity-bearing privacy entries.
		expect(verified).toBe(true);
	});

	it("independent oracle: cleaned bytes are a valid, openable package", async () => {
		const { bytes } = await docxModule.strip(load("everything.docx"), DEFAULTS);
		// Re-unzip succeeds and the mandatory part is present with body text.
		const files = unzipSync(bytes);
		expect("word/document.xml" in files).toBe(true);
		const doc = parsePart(bytes, "word/document.xml");
		expect(doc.getElementsByTagNameNS(W, "body").length).toBe(1);
		expect(archiveContains(bytes, "KEPT_TEXT")).toBe(true);
	});

	it("independent oracle: identity fields empty and parts gone after clean", async () => {
		const { bytes } = await docxModule.strip(load("everything.docx"), DEFAULTS);
		const core = parsePart(bytes, "docProps/core.xml");
		expect(firstText(core, DC, "creator")).toBe("");
		expect(firstText(core, CP, "lastModifiedBy")).toBe("");
		const app = parsePart(bytes, "docProps/app.xml");
		expect(firstText(app, EXT, "Company")).toBe("");
		expect(firstText(app, EXT, "Manager")).toBe("");
		expect(partExists(bytes, "docProps/custom.xml")).toBe(false);
		expect(partExists(bytes, "word/people.xml")).toBe(false);
		expect(archiveContains(bytes, "rsid")).toBe(false);
		// No non-empty author anywhere in the body parts.
		expect(allAuthors(core).every((a) => a === "")).toBe(true);
	});

	it("blanks app.xml software fingerprints (Application/AppVersion/Template)", async () => {
		const { bytes } = await docxModule.strip(load("everything.docx"), DEFAULTS);
		const app = parsePart(bytes, "docProps/app.xml");
		expect(firstText(app, EXT, "Application")).toBe("");
		expect(firstText(app, EXT, "AppVersion")).toBe("");
		expect(firstText(app, EXT, "Template")).toBe("");
		// Re-inspection must not surface them either: this is what the user sees
		// when re-checking a cleaned file.
		const { entries } = await docxModule.inspect(bytes);
		const keys = entries.map((e) => e.key);
		expect(keys).not.toContain("application");
		expect(keys).not.toContain("appVersion");
		expect(keys).not.toContain("template");
	});

	it("detects a leftover title/subject/keywords/description a clean somehow left behind", async () => {
		// Crafted directly (not via stripDocx) to prove verifyDocx itself catches
		// these fields, independent of whether the writer actually blanks them.
		const core =
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
			'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
			"<dc:title>LEFTOVER_TITLE</dc:title>" +
			"<dc:subject>LEFTOVER_SUBJECT</dc:subject>" +
			"<cp:keywords>LEFTOVER_KEYWORDS</cp:keywords>" +
			"<dc:description>LEFTOVER_DESCRIPTION</dc:description>" +
			"</cp:coreProperties>";
		const document =
			'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
			'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>';
		const crafted = zipSync({
			"word/document.xml": strToU8(document),
			"docProps/core.xml": strToU8(core),
		});

		const { verified, leftovers } = await docxModule.verify(crafted);
		expect(verified).toBe(false);
		const leftoverKeys = leftovers.map((e) => e.key).sort();
		expect(leftoverKeys).toEqual(
			["description", "keywords", "subject", "title"].sort(),
		);
	});

	it("clean() actually blanks title, matching the receipt's removed claim", async () => {
		// core-props.docx carries a real dc:title; stripDocx must blank it (not
		// just claim it in `removed`) or verifyDocx's new title check would fail.
		const { bytes, removed } = await docxModule.strip(
			load("core-props.docx"),
			DEFAULTS,
		);
		const core = parsePart(bytes, "docProps/core.xml");
		expect(firstText(core, DC, "title")).toBe("");
		expect(archiveContains(bytes, "DOC_TITLE")).toBe(false);
		expect(removed.some((e) => e.key === "title")).toBe(true);

		const { verified, leftovers } = await docxModule.verify(bytes);
		expect(leftovers.some((e) => e.key === "title")).toBe(false);
		expect(verified).toBe(true);
	});
});
