import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOMParser, type Document as XmlDocument } from "@xmldom/xmldom";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { docxModule } from "../src/docx/index.js";
import { CoreError, clean, edit, inspect } from "../src/index.js";
import { CleanOptionsSchema, type Entry } from "../src/report.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures/docx");
const DEFAULTS = CleanOptionsSchema.parse({});

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const CP =
	"http://schemas.openxmlformats.org/package/2006/metadata/core-properties";
const DC = "http://purl.org/dc/elements/1.1/";
const DCTERMS = "http://purl.org/dc/terms/";
const EXT =
	"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties";
const W_NS = `xmlns:w="${W}"`;
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function fixture(name: string): Uint8Array {
	return new Uint8Array(readFileSync(join(FIXTURES, name)));
}

function archiveContains(bytes: Uint8Array, needle: string): boolean {
	const files = unzipSync(bytes);
	for (const part of Object.values(files)) {
		if (strFromU8(part).includes(needle)) {
			return true;
		}
	}
	return false;
}

function parsePart(bytes: Uint8Array, part: string): XmlDocument {
	const files = unzipSync(bytes);
	const raw = files[part];
	if (!raw) {
		throw new Error(`part ${part} missing`);
	}
	return new DOMParser().parseFromString(strFromU8(raw), "text/xml");
}

const DEFAULT_DOCUMENT = `${XML_DECL}<w:document ${W_NS}><w:body><w:p><w:r><w:t>BODY</w:t></w:r></w:p></w:body></w:document>`;

/** Build a minimal OPC package. word/document.xml is first for zip corruption helpers. */
function makeDocx(
	parts: Record<string, string | Uint8Array> = {},
	documentXml = DEFAULT_DOCUMENT,
): Uint8Array {
	const files: Record<string, Uint8Array> = {
		"word/document.xml": strToU8(documentXml),
		"[Content_Types].xml": strToU8(
			`${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
		),
		"_rels/.rels": strToU8(
			`${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
		),
		"word/_rels/document.xml.rels": strToU8(
			`${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`,
		),
	};
	for (const [name, value] of Object.entries(parts)) {
		files[name] = typeof value === "string" ? strToU8(value) : value;
	}
	return zipSync(files);
}

/** Corrupt the first member's deflate stream while keeping headers/central directory valid. */
function corruptFirstDeflate(bytes: Uint8Array): Uint8Array {
	const out = bytes.slice();
	const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
	if (dv.getUint32(0, true) !== 0x04034b50) {
		throw new Error("expected local file header at offset 0");
	}
	const compSize = dv.getUint32(18, true);
	const nameLen = dv.getUint16(26, true);
	const extraLen = dv.getUint16(28, true);
	const name = strFromU8(out.subarray(30, 30 + nameLen));
	if (name !== "word/document.xml") {
		throw new Error(`unexpected first zip member ${name}`);
	}
	const start = 30 + nameLen + extraLen;
	for (let i = 0; i < compSize; i += 1) {
		out[start + i] = i % 2 === 0 ? 0x00 : 0xff;
	}
	return out;
}

async function expectCoreError(
	run: () => Promise<unknown>,
	code: string,
): Promise<CoreError> {
	try {
		await run();
		expect.unreachable("expected CoreError");
	} catch (error) {
		expect(error).toBeInstanceOf(CoreError);
		const core = error as CoreError;
		expect(core.code).toBe(code);
		return core;
	}
}

function privacyEntry(
	entries: readonly Entry[],
	key: string,
	value?: string,
): Entry | undefined {
	return entries.find(
		(entry) =>
			entry.key === key && (value === undefined || entry.value === value),
	);
}

describe("DOCX hardening: rsid attributes and non-body authors", () => {
	const footnoteXml =
		`${XML_DECL}<w:footnotes ${W_NS}>` +
		`<w:footnote w:id="1" w:rsidR="00FN0001"><w:p w:rsidR="00FN0002">` +
		`<w:commentRangeStart w:id="1"/>` +
		`<w:ins w:id="1" w:author="SENTINEL_FN" w:date="2020-01-01T00:00:00Z"><w:r><w:t>FN_INSERTED</w:t></w:r></w:ins>` +
		`<w:del w:id="2" w:author="SENTINEL_FN_DEL" w:date="2020-01-02T00:00:00Z"><w:r><w:delText>FN_DELETED</w:delText></w:r></w:del>` +
		`<w:r><w:t>FN_KEPT</w:t><w:commentReference w:id="1"/></w:r>` +
		`<w:commentRangeEnd w:id="1"/>` +
		`</w:p></w:footnote></w:footnotes>`;
	const endnoteXml =
		`${XML_DECL}<w:endnotes ${W_NS}><w:endnote w:id="1"><w:p>` +
		`<w:ins w:id="3" w:author="SENTINEL_EN" w:date="2020-01-03T00:00:00Z"><w:r><w:t>EN_INSERTED</w:t></w:r></w:ins>` +
		`</w:p></w:endnote></w:endnotes>`;
	const glossaryXml =
		`${XML_DECL}<w:document ${W_NS}><w:body><w:p w:rsidR="00GLOSS01">` +
		`<w:ins w:id="4" w:author="SENTINEL_GLOSS" w:date="2020-01-04T00:00:00Z"><w:r><w:t>GLOSS_TEXT</w:t></w:r></w:ins>` +
		`</w:p></w:body></w:document>`;
	const headerXml = `${XML_DECL}<w:hdr ${W_NS}><w:p w:rsidR="00HDR001"><w:r><w:t>HEADER_TEXT</w:t></w:r></w:p></w:hdr>`;
	const commentsXml =
		`${XML_DECL}<w:comments ${W_NS}>` +
		`<w:comment w:id="1" w:author="SENTINEL_COMMENT_AUTHOR" w:date="2020-01-05T00:00:00Z" w:initials="SC" w:rsidR="00CMT001">` +
		`<w:p><w:r><w:t>COMMENT_BODY</w:t></w:r></w:p></w:comment></w:comments>`;
	const documentXml =
		`${XML_DECL}<w:document ${W_NS}><w:body>` +
		`<w:p w:rsidR="00AB12CD" w:rsidP="00CD34EF" w:rsidTr="00EF56AB">` +
		`<w:r w:rsidRPr="00AB12CD"><w:t>BODY</w:t></w:r>` +
		`</w:p></w:body></w:document>`;

	function sample(): Uint8Array {
		return makeDocx(
			{
				"word/header1.xml": headerXml,
				"word/footnotes.xml": footnoteXml,
				"word/endnotes.xml": endnoteXml,
				"word/glossary/document.xml": glossaryXml,
				"word/comments.xml": commentsXml,
			},
			documentXml,
		);
	}

	it("inspects rsid attributes and authors in headers, footnotes, endnotes, glossary", async () => {
		const { entries } = await docxModule.inspect(sample());

		const docRsid = entries.find(
			(entry) => entry.id === "rsid.attr.word/document.xml",
		);
		expect(docRsid?.key).toBe("rsid");
		expect(docRsid?.value).toContain("rsidR=00AB12CD");
		expect(docRsid?.value).toContain("rsidP=00CD34EF");
		expect(docRsid?.value).toContain("rsidTr=00EF56AB");
		expect(docRsid?.value).toContain("rsidRPr=00AB12CD");
		expect(
			entries.find((entry) => entry.id === "rsid.attr.word/header1.xml")?.value,
		).toContain("rsidR=00HDR001");
		expect(
			entries.find((entry) => entry.id === "rsid.attr.word/footnotes.xml")
				?.value,
		).toContain("rsidR=00FN0001");
		expect(
			entries.find(
				(entry) => entry.id === "rsid.attr.word/glossary/document.xml",
			)?.value,
		).toContain("rsidR=00GLOSS01");

		const authors = entries
			.filter((entry) => entry.key === "trackedChange.author")
			.map((entry) => entry.value);
		expect(authors).toEqual(
			expect.arrayContaining([
				"SENTINEL_FN",
				"SENTINEL_FN_DEL",
				"SENTINEL_EN",
				"SENTINEL_GLOSS",
			]),
		);
		// The comment element author stays under comment.author, not trackedChange.author.
		expect(authors).not.toContain("SENTINEL_COMMENT_AUTHOR");
		expect(
			privacyEntry(entries, "comment.author", "SENTINEL_COMMENT_AUTHOR"),
		).toBeDefined();
	});

	it("gives settings rsid entries unique stable ids", async () => {
		const { entries } = await docxModule.inspect(fixture("rsids.docx"));
		const rsids = entries.filter((entry) => entry.key === "rsid");
		expect(rsids.length).toBeGreaterThanOrEqual(3);
		const ids = rsids.map((entry) => entry.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(ids).toContain("rsid.00AB12CD");
		expect(ids).toContain("rsid.SENTINEL_RSID");
		expect(ids).toContain("rsid.SENTINEL_RSID.2");
	});

	it("strips rsid attributes and all authors while keeping content; receipt and verify agree", async () => {
		const source = sample();
		const { bytes, removed, retained, warnings } = await docxModule.strip(
			source,
			DEFAULTS,
		);

		expect(warnings).toContain("TRACKED_CHANGES_PRESENT");
		expect(warnings).toContain("COMMENTS_PRESENT");

		// No rsid element or attribute survives anywhere.
		expect(archiveContains(bytes, "rsid")).toBe(false);
		expect(archiveContains(bytes, "00AB12CD")).toBe(false);
		expect(archiveContains(bytes, "00FN0001")).toBe(false);
		expect(archiveContains(bytes, "00HDR001")).toBe(false);
		expect(archiveContains(bytes, "00GLOSS01")).toBe(false);

		// Every author identity is gone, including initials.
		for (const sentinel of [
			"SENTINEL_FN",
			"SENTINEL_FN_DEL",
			"SENTINEL_EN",
			"SENTINEL_GLOSS",
			"SENTINEL_COMMENT_AUTHOR",
		]) {
			expect(archiveContains(bytes, sentinel)).toBe(false);
		}

		// Content is untouched by default.
		for (const text of [
			"BODY",
			"HEADER_TEXT",
			"FN_INSERTED",
			"FN_DELETED",
			"FN_KEPT",
			"EN_INSERTED",
			"GLOSS_TEXT",
			"COMMENT_BODY",
		]) {
			expect(archiveContains(bytes, text)).toBe(true);
		}

		const footnote = parsePart(bytes, "word/footnotes.xml");
		expect(footnote.getElementsByTagNameNS(W, "ins").length).toBe(1);
		expect(footnote.getElementsByTagNameNS(W, "del").length).toBe(1);
		expect(footnote.getElementsByTagNameNS(W, "commentReference").length).toBe(
			1,
		);
		const header = parsePart(bytes, "word/header1.xml");
		expect(header.getElementsByTagNameNS(W, "rsidR").length).toBe(0);

		const removedRsids = removed
			.filter((entry) => entry.key === "rsid")
			.map((entry) => entry.value);
		expect(removedRsids.some((value) => value.includes("00AB12CD"))).toBe(true);
		expect(removedRsids.some((value) => value.includes("00FN0001"))).toBe(true);
		const removedAuthors = removed
			.filter((entry) => entry.key === "trackedChange.author")
			.map((entry) => entry.value);
		expect(removedAuthors).toEqual(
			expect.arrayContaining([
				"SENTINEL_FN",
				"SENTINEL_FN_DEL",
				"SENTINEL_EN",
				"SENTINEL_GLOSS",
			]),
		);
		expect(retained.some((entry) => entry.key === "comment.text")).toBe(true);

		const verified = await docxModule.verify(bytes);
		expect(verified.leftovers).toHaveLength(0);
		expect(verified.verified).toBe(true);
	});

	it("acceptTrackedChanges unwraps insertions and drops deletions in notes and glossary", async () => {
		const { bytes, warnings } = await docxModule.strip(sample(), {
			...DEFAULTS,
			acceptTrackedChanges: true,
		});
		expect(warnings).not.toContain("TRACKED_CHANGES_PRESENT");

		const footnote = parsePart(bytes, "word/footnotes.xml");
		expect(footnote.getElementsByTagNameNS(W, "ins").length).toBe(0);
		expect(footnote.getElementsByTagNameNS(W, "del").length).toBe(0);
		const endnote = parsePart(bytes, "word/endnotes.xml");
		expect(endnote.getElementsByTagNameNS(W, "ins").length).toBe(0);
		const glossary = parsePart(bytes, "word/glossary/document.xml");
		expect(glossary.getElementsByTagNameNS(W, "ins").length).toBe(0);

		expect(archiveContains(bytes, "FN_INSERTED")).toBe(true);
		expect(archiveContains(bytes, "FN_DELETED")).toBe(false);
		expect(archiveContains(bytes, "EN_INSERTED")).toBe(true);
		expect(archiveContains(bytes, "GLOSS_TEXT")).toBe(true);

		const verified = await docxModule.verify(bytes);
		expect(verified.verified).toBe(true);
	});

	it("removeComments removes comment references from footnotes and notes too", async () => {
		const { bytes, warnings } = await docxModule.strip(sample(), {
			...DEFAULTS,
			removeComments: true,
		});
		expect(warnings).not.toContain("COMMENTS_PRESENT");

		const footnote = parsePart(bytes, "word/footnotes.xml");
		for (const local of [
			"commentRangeStart",
			"commentRangeEnd",
			"commentReference",
		]) {
			expect(footnote.getElementsByTagNameNS(W, local).length).toBe(0);
		}
		expect(archiveContains(bytes, "COMMENT_BODY")).toBe(false);
	});

	it("verify independently catches leftover rsid attributes and footnote authors", async () => {
		const crafted = makeDocx(
			{
				"word/footnotes.xml": `${XML_DECL}<w:footnotes ${W_NS}><w:footnote w:id="1"><w:p><w:ins w:id="1" w:author="LEFTOVER_FN"><w:r><w:t>x</w:t></w:r></w:ins></w:p></w:footnote></w:footnotes>`,
			},
			`${XML_DECL}<w:document ${W_NS}><w:body><w:p w:rsidR="00LEFTOVER"><w:r><w:t>BODY</w:t></w:r></w:p></w:body></w:document>`,
		);
		const { verified, leftovers } = await docxModule.verify(crafted);
		expect(verified).toBe(false);
		const keys = leftovers.map((entry) => entry.key).sort();
		expect(keys).toEqual(["rsid", "trackedChange.author"]);
		expect(leftovers.some((entry) => entry.value.includes("00LEFTOVER"))).toBe(
			true,
		);
		expect(leftovers.some((entry) => entry.value === "LEFTOVER_FN")).toBe(true);
	});
});

describe("DOCX hardening: missing document properties", () => {
	const coreXml =
		`${XML_DECL}<cp:coreProperties xmlns:cp="${CP}" xmlns:dc="${DC}" xmlns:dcterms="${DCTERMS}">` +
		`<cp:category>SENTINEL_CATEGORY</cp:category>` +
		`<cp:contentStatus>SENTINEL_STATUS</cp:contentStatus>` +
		`</cp:coreProperties>`;
	const appXml =
		`${XML_DECL}<Properties xmlns="${EXT}">` +
		`<HyperlinkBase>SENTINEL_HYPERLINK_BASE</HyperlinkBase>` +
		`</Properties>`;

	it("inspects, reports, and blanks cp:category, cp:contentStatus, and HyperlinkBase", async () => {
		const source = makeDocx({
			"docProps/core.xml": coreXml,
			"docProps/app.xml": appXml,
		});
		const { entries } = await docxModule.inspect(source);
		expect(
			privacyEntry(entries, "category", "SENTINEL_CATEGORY"),
		).toBeDefined();
		expect(
			privacyEntry(entries, "contentStatus", "SENTINEL_STATUS"),
		).toBeDefined();
		expect(
			privacyEntry(entries, "hyperlinkBase", "SENTINEL_HYPERLINK_BASE"),
		).toBeDefined();

		const { bytes, removed } = await docxModule.strip(source, DEFAULTS);
		for (const [key, sentinel] of [
			["category", "SENTINEL_CATEGORY"],
			["contentStatus", "SENTINEL_STATUS"],
			["hyperlinkBase", "SENTINEL_HYPERLINK_BASE"],
		] as const) {
			expect(
				removed.some((entry) => entry.key === key && entry.value === sentinel),
			).toBe(true);
			expect(archiveContains(bytes, sentinel)).toBe(false);
		}
		const core = parsePart(bytes, "docProps/core.xml");
		const app = parsePart(bytes, "docProps/app.xml");
		expect(
			core.getElementsByTagNameNS(CP, "category").item(0)?.textContent,
		).toBe("");
		expect(
			core.getElementsByTagNameNS(CP, "contentStatus").item(0)?.textContent,
		).toBe("");
		expect(
			app.getElementsByTagNameNS(EXT, "HyperlinkBase").item(0)?.textContent,
		).toBe("");

		const { verified } = await docxModule.verify(bytes);
		expect(verified).toBe(true);
	});

	it("verify catches leftover category, contentStatus, and HyperlinkBase", async () => {
		const crafted = makeDocx({
			"docProps/core.xml": coreXml,
			"docProps/app.xml": appXml,
		});
		const { verified, leftovers } = await docxModule.verify(crafted);
		expect(verified).toBe(false);
		expect(leftovers.map((entry) => entry.key).sort()).toEqual([
			"category",
			"contentStatus",
			"hyperlinkBase",
		]);
	});
});

describe("DOCX hardening: parser errors become CoreError", () => {
	const malformed = makeDocx(
		{},
		`${XML_DECL}<w:document ${W_NS}><w:body><w:p></w:body></w:document>`,
	);

	it("wraps malformed XML across inspect, clean, and edit", async () => {
		expect(() => docxModule.detect(malformed)).not.toThrow();

		const inspectError = await expectCoreError(
			() => inspect(malformed),
			"INVALID_STRUCTURE",
		);
		expect(inspectError.message).toContain("Malformed XML");
		await expectCoreError(() => clean(malformed), "INVALID_STRUCTURE");
		const editError = await expectCoreError(
			() => edit(malformed, [{ key: "title", value: "NEW" }]),
			"INVALID_STRUCTURE",
		);
		expect(editError.message).toContain("Malformed XML");
	});

	it("detect returns false without throwing on malformed content types", () => {
		const badContentTypes = zipSync({
			"[Content_Types].xml": strToU8(`${XML_DECL}<Types><broken></Types>`),
		});
		expect(() => docxModule.detect(badContentTypes)).not.toThrow();
		expect(docxModule.detect(badContentTypes)).toBe(false);
	});

	it("wraps corrupt ZIP deflate across inspect, clean, and edit", async () => {
		const corrupt = corruptFirstDeflate(
			makeDocx(
				{},
				`${XML_DECL}<w:document ${W_NS}><w:body><w:p><w:r><w:t>${"x".repeat(200)}</w:t></w:r></w:p></w:body></w:document>`,
			),
		);
		expect(() => docxModule.detect(corrupt)).not.toThrow();

		await expectCoreError(() => inspect(corrupt), "MALFORMED_INPUT");
		await expectCoreError(() => clean(corrupt), "MALFORMED_INPUT");
		await expectCoreError(
			() => edit(corrupt, [{ key: "title", value: "NEW" }]),
			"MALFORMED_INPUT",
		);
	});
});

describe("DOCX hardening: edit receipt and date validation", () => {
	it("keeps overwritten originals in removed while new values stay user-edit retained", async () => {
		const source = fixture("core-props.docx");
		const before = await docxModule.inspect(source);
		const { bytes, receipt } = await edit(source, [
			{ key: "author.name", value: "NEW_AUTHOR" },
			{ key: "title", value: "NEW_TITLE" },
			{ key: "description", value: "NEW_DESCRIPTION" },
		]);
		expect(receipt.verified).toBe(true);

		const removedTitle = receipt.removed.find(
			(entry) => entry.key === "title" && entry.value === "DOC_TITLE",
		);
		expect(removedTitle).toBeDefined();
		const removedCreator = receipt.removed.find(
			(entry) => entry.key === "creator" && entry.value === "SENTINEL_CREATOR",
		);
		expect(removedCreator).toBeDefined();
		expect(receipt.removed.some((entry) => entry.value === "NEW_TITLE")).toBe(
			false,
		);
		// A field that did not exist before is not claimed as removed.
		expect(receipt.removed.some((entry) => entry.key === "description")).toBe(
			false,
		);

		const userEdits = receipt.retained.filter(
			(entry) => entry.retainReason === "user-edit",
		);
		expect(
			userEdits.find(
				(entry) => entry.key === "title" && entry.value === "NEW_TITLE",
			),
		).toBeDefined();
		expect(
			userEdits.find(
				(entry) => entry.key === "creator" && entry.value === "NEW_AUTHOR",
			),
		).toBeDefined();
		expect(
			userEdits.find(
				(entry) =>
					entry.key === "description" && entry.value === "NEW_DESCRIPTION",
			),
		).toBeDefined();
		expect(receipt.retained.some((entry) => entry.value === "DOC_TITLE")).toBe(
			false,
		);

		// UI before/after diff: the pre-edit entry id is marked removed, and the
		// post-edit value is the retained user-edit entry.
		const beforeTitle = before.entries.find((entry) => entry.key === "title");
		expect(beforeTitle).toBeDefined();
		expect(receipt.removed.some((entry) => entry.id === beforeTitle?.id)).toBe(
			true,
		);
		const after = await docxModule.inspect(bytes);
		const afterTitle = after.entries.find((entry) => entry.key === "title");
		const retainedTitle = userEdits.find((entry) => entry.key === "title");
		expect(retainedTitle?.id).toBe(afterTitle?.id);
		expect(retainedTitle?.value).toBe("NEW_TITLE");
	});

	it("moves an overwritten kept timestamp from retained to removed", async () => {
		const source = fixture("core-props.docx");
		const { receipt } = await edit(
			source,
			[{ key: "timestamp.modified", value: "2025:01:02 03:04:05" }],
			{ keepTimestamps: true },
		);
		expect(receipt.verified).toBe(true);
		const removed = receipt.removed.find(
			(entry) =>
				entry.key === "modified" && entry.value === "2020-06-01T00:00:00Z",
		);
		expect(removed).toBeDefined();
		const retainedNew = receipt.retained.find(
			(entry) =>
				entry.key === "modified" &&
				entry.value === "2025-01-02T03:04:05Z" &&
				entry.retainReason === "user-edit",
		);
		expect(retainedNew).toBeDefined();
		const keptCreated = receipt.retained.find(
			(entry) =>
				entry.key === "created" && entry.retainReason === "user-choice",
		);
		expect(keptCreated).toBeDefined();
	});

	it("rejects impossible calendar dates in both EXIF and ISO forms", async () => {
		const source = fixture("core-props.docx");
		const bad = [
			"2020:02:30 00:00:00",
			"2020:13:01 00:00:00",
			"2020:01:01 25:00:00",
			"2023:02:29 00:00:00",
			"2020-02-30T00:00:00Z",
			"2020-13-01T00:00:00Z",
			"2020-01-01T25:00:00Z",
			"not-a-date",
		];
		for (const value of bad) {
			const error = await expectCoreError(
				() => edit(source, [{ key: "timestamp.original", value }]),
				"INVALID_EDIT_VALUE",
			);
			expect(error.message).toContain("timestamp.original");
		}
		const modifiedError = await expectCoreError(
			() =>
				edit(source, [
					{ key: "timestamp.modified", value: "2020-02-30T00:00:00Z" },
				]),
			"INVALID_EDIT_VALUE",
		);
		expect(modifiedError.message).toContain("timestamp.modified");
	});

	it("accepts a valid leap day in both EXIF and ISO forms", async () => {
		const source = fixture("core-props.docx");
		const exifEdit = await edit(source, [
			{ key: "timestamp.original", value: "2024:02:29 12:34:56" },
		]);
		expect(exifEdit.receipt.verified).toBe(true);
		const exifReport = await docxModule.inspect(exifEdit.bytes);
		expect(
			exifReport.entries.find((entry) => entry.key === "created")?.value,
		).toBe("2024-02-29T12:34:56Z");

		const isoEdit = await edit(source, [
			{ key: "timestamp.modified", value: "2024-02-29T12:34:56Z" },
		]);
		expect(isoEdit.receipt.verified).toBe(true);
		const isoReport = await docxModule.inspect(isoEdit.bytes);
		expect(
			isoReport.entries.find((entry) => entry.key === "modified")?.value,
		).toBe("2024-02-29T12:34:56Z");
	});
});
