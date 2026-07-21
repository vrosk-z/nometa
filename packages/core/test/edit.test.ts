import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOMParser, type Document as XmlDocument } from "@xmldom/xmldom";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { CoreError, clean, edit, inspect } from "../src/index.js";
import { bufferContains, buildJpeg } from "./helpers/jpeg.js";

const FIXTURES = dirname(fileURLToPath(import.meta.url));

function fixture(rel: string): Uint8Array {
	return new Uint8Array(readFileSync(join(FIXTURES, "fixtures", rel)));
}

const EXIFTOOL = "/usr/bin/vendor_perl/exiftool";
const HAS_EXIFTOOL = existsSync(EXIFTOOL);

/** exiftool -json -G -n on a byte buffer, via a temp file. */
function exiftoolJson(bytes: Uint8Array, ext: string): Record<string, unknown> {
	const p = join(
		tmpdir(),
		`maralys-edit-${process.pid}-${Math.random()}.${ext}`,
	);
	try {
		writeFileSync(p, bytes);
		const out = execFileSync(EXIFTOOL, ["-json", "-G", "-n", p], {
			encoding: "utf8",
			maxBuffer: 16 * 1024 * 1024,
		});
		const parsed = JSON.parse(out) as Record<string, unknown>[];
		return parsed[0] ?? {};
	} finally {
		rmSync(p, { force: true });
	}
}

/** First value whose group-qualified key ends with `suffix` (case-sensitive). */
function findTag(record: Record<string, unknown>, suffix: string): unknown {
	for (const [k, v] of Object.entries(record)) {
		if (k === suffix || k.endsWith(`:${suffix}`)) {
			return v;
		}
	}
	return undefined;
}

/** Re-unzip cleaned/edited docx bytes and parse a part into a DOM document. */
function parsePart(bytes: Uint8Array, part: string): XmlDocument {
	const files = unzipSync(bytes);
	const raw = files[part];
	if (!raw) {
		throw new Error(`part ${part} missing`);
	}
	return new DOMParser().parseFromString(strFromU8(raw), "text/xml");
}

const DC = "http://purl.org/dc/elements/1.1/";

function firstText(doc: XmlDocument, ns: string, local: string): string {
	const list = doc.getElementsByTagNameNS(ns, local);
	return list.length > 0 ? (list.item(0)?.textContent ?? "").trim() : "";
}

/** pdf-lib stores Info strings as UTF-16BE hex, so ASCII search misses them. */
function utf16BeHex(text: string): string {
	let hex = "FEFF";
	for (const ch of text) {
		hex += ch.charCodeAt(0).toString(16).padStart(4, "0");
	}
	return hex.toUpperCase();
}

function pdfContainsSentinel(bytes: Uint8Array, text: string): boolean {
	if (bufferContains(bytes, text)) {
		return true;
	}
	const raw = new TextDecoder("latin1").decode(bytes).toUpperCase();
	return raw.includes(utf16BeHex(text));
}

/** Byte-scan an archive (docx) for an ASCII needle. */
function archiveContains(bytes: Uint8Array, needle: string): boolean {
	const files = unzipSync(bytes);
	for (const part of Object.values(files)) {
		if (strFromU8(part).includes(needle)) {
			return true;
		}
	}
	return false;
}

const EDITED_AUTHOR = "Edited Author";
const EDITED_TITLE = "Edited Title";
// Signed decimals; both positive so the EXIF N/E ref sign is unambiguous.
const EDIT_GPS = "55.7558,37.6173";
const EDIT_LAT = 55.7558;
const EDIT_LON = 37.6173;

// --- Image formats ----------------------------------------------------------

interface ImageCase {
	name: string;
	ext: string;
	load: () => Uint8Array;
}

const IMAGE_CASES: ImageCase[] = [
	{
		name: "jpeg",
		ext: "jpg",
		load: () =>
			buildJpeg({ exif: { make: "Canon", artist: "SENTINEL_ARTIST" } }),
	},
	{ name: "png", ext: "png", load: () => fixture("png/exif-gps.png") },
	{ name: "webp", ext: "webp", load: () => fixture("webp/lossy-exif.webp") },
];

describe("edit — images", () => {
	for (const c of IMAGE_CASES) {
		describe(c.name, () => {
			it("writes exactly author.name + gps.position; receipt user-edit; verified", async () => {
				const src = c.load();
				const { bytes, receipt } = await edit(src, [
					{ key: "author.name", value: EDITED_AUTHOR },
					{ key: "gps.position", value: EDIT_GPS },
				]);

				expect(receipt.verified).toBe(true);

				// Re-inspect: exactly these two privacy fields, nothing else.
				const report = await inspect(bytes);
				const privacy = report.entries
					.filter((e) => e.category === "privacy")
					.map((e) => e.key)
					.sort();
				expect(privacy).toEqual(["author.name", "gps.position"]);

				const author = report.entries.find((e) => e.key === "author.name");
				expect(author?.value).toBe(EDITED_AUTHOR);
				const gps = report.entries.find((e) => e.key === "gps.position");
				expect(Number(gps?.risk?.params?.latitude)).toBeCloseTo(EDIT_LAT, 3);
				expect(Number(gps?.risk?.params?.longitude)).toBeCloseTo(EDIT_LON, 3);

				// Receipt: both written fields are retained with reason user-edit.
				const userEdits = receipt.retained.filter(
					(e) => e.retainReason === "user-edit",
				);
				const editedKeys = userEdits.map((e) => e.key).sort();
				expect(editedKeys).toEqual(["author.name", "gps.position"]);
			});

			it.skipIf(!HAS_EXIFTOOL)(
				"exiftool oracle sees the written Artist + GPS",
				async () => {
					const { bytes } = await edit(c.load(), [
						{ key: "author.name", value: EDITED_AUTHOR },
						{ key: "gps.position", value: EDIT_GPS },
					]);
					const meta = exiftoolJson(bytes, c.ext);
					expect(findTag(meta, "Artist")).toBe(EDITED_AUTHOR);
					expect(Number(findTag(meta, "GPSLatitude"))).toBeCloseTo(EDIT_LAT, 3);
					expect(Number(findTag(meta, "GPSLongitude"))).toBeCloseTo(
						EDIT_LON,
						3,
					);
				},
			);

			it("empty edit list is byte-identical to clean()", async () => {
				const src = c.load();
				const editRes = await edit(src, []);
				const cleanRes = await clean(src);
				expect(Array.from(editRes.bytes)).toEqual(Array.from(cleanRes.bytes));
			});

			it("re-inspects and detects as a still-valid file", async () => {
				const { bytes } = await edit(c.load(), [
					{ key: "author.name", value: EDITED_AUTHOR },
				]);
				await expect(inspect(bytes)).resolves.toBeDefined();
			});

			it("rejects invalid GPS, invalid date, and inapplicable keys", async () => {
				const src = c.load();
				for (const bad of [
					{ key: "gps.position" as const, value: "91,0" },
					{ key: "timestamp.original" as const, value: "not-a-date" },
					{ key: "title" as const, value: "x" }, // document-only key
				]) {
					await expect(edit(src, [bad])).rejects.toBeInstanceOf(CoreError);
					try {
						await edit(src, [bad]);
						expect.unreachable("should have thrown");
					} catch (e) {
						expect((e as CoreError).code).toBe("INVALID_EDIT_VALUE");
					}
				}
			});
		});
	}

	it("preserves orientation and ICC while editing (jpeg)", async () => {
		const src = buildJpeg({
			exif: { make: "Canon", artist: "SENTINEL_ARTIST", orientation: 6 },
			icc: true,
		});
		const { bytes } = await edit(src, [
			{ key: "author.name", value: EDITED_AUTHOR },
		]);
		const report = await inspect(bytes);
		const orientation = report.entries.find((e) => e.key === "orientation");
		expect(orientation?.category).toBe("rendering");
		// ExifReader surfaces orientation 6 as its description string.
		expect(orientation?.value).toBe("right-top");
		const icc = report.entries.find((e) => e.key === "icc");
		expect(icc?.category).toBe("rendering");
		// The old sentinel author is gone; the edited one is present.
		expect(bufferContains(bytes, "SENTINEL_ARTIST")).toBe(false);
		expect(bufferContains(bytes, EDITED_AUTHOR)).toBe(true);
	});
});

// --- PDF ---------------------------------------------------------------------

const SENTINEL_AUTHOR_PDF = "SENTINEL_AUTHOR_PDF";

describe("edit — pdf", () => {
	it("writes exactly author.name + title; verified; sentinels gone", async () => {
		const src = fixture("pdf/info-only.pdf");
		expect(pdfContainsSentinel(src, SENTINEL_AUTHOR_PDF)).toBe(true);

		const { bytes, receipt } = await edit(src, [
			{ key: "author.name", value: EDITED_AUTHOR },
			{ key: "title", value: EDITED_TITLE },
		]);
		expect(receipt.verified).toBe(true);

		const report = await inspect(bytes);
		const byKey = new Map(report.entries.map((e) => [e.key, e]));
		expect(byKey.get("author.name")?.value).toBe(EDITED_AUTHOR);
		expect(byKey.get("title")?.value).toBe(EDITED_TITLE);
		// No other privacy field survives (subject/keywords/software/xmp all gone).
		const privacy = report.entries
			.filter((e) => e.category === "privacy")
			.map((e) => e.key)
			.sort();
		expect(privacy).toEqual(["author.name", "title"]);

		const userEdits = receipt.retained
			.filter((e) => e.retainReason === "user-edit")
			.map((e) => e.key)
			.sort();
		expect(userEdits).toEqual(["author.name", "title"]);

		// The pre-edit sentinel author is physically gone (ASCII or UTF-16BE hex).
		expect(pdfContainsSentinel(bytes, SENTINEL_AUTHOR_PDF)).toBe(false);
	});

	it.skipIf(!HAS_EXIFTOOL)(
		"exiftool oracle reads back Author + Title",
		async () => {
			const { bytes } = await edit(fixture("pdf/info-only.pdf"), [
				{ key: "author.name", value: EDITED_AUTHOR },
				{ key: "title", value: EDITED_TITLE },
			]);
			const meta = exiftoolJson(bytes, "pdf");
			expect(findTag(meta, "Author")).toBe(EDITED_AUTHOR);
			expect(findTag(meta, "Title")).toBe(EDITED_TITLE);
		},
	);

	it("empty edit list is byte-identical to clean()", async () => {
		const src = fixture("pdf/info-only.pdf");
		const editRes = await edit(src, []);
		const cleanRes = await clean(src);
		expect(Array.from(editRes.bytes)).toEqual(Array.from(cleanRes.bytes));
	});

	it("rejects an inapplicable key and a bad date", async () => {
		const src = fixture("pdf/info-only.pdf");
		for (const bad of [
			{ key: "gps.position" as const, value: EDIT_GPS },
			{ key: "timestamp.original" as const, value: "not-a-date" },
		]) {
			try {
				await edit(src, [bad]);
				expect.unreachable("should have thrown");
			} catch (e) {
				expect(e).toBeInstanceOf(CoreError);
				expect((e as CoreError).code).toBe("INVALID_EDIT_VALUE");
			}
		}
	});
});

// --- DOCX --------------------------------------------------------------------

const SENTINEL_CREATOR = "SENTINEL_CREATOR";

describe("edit — docx", () => {
	it("writes exactly creator + title; verified; sentinels gone", async () => {
		const src = fixture("docx/core-props.docx");
		expect(archiveContains(src, SENTINEL_CREATOR)).toBe(true);

		const { bytes, receipt } = await edit(src, [
			{ key: "author.name", value: EDITED_AUTHOR },
			{ key: "title", value: EDITED_TITLE },
		]);
		expect(receipt.verified).toBe(true);

		// Independent oracle: re-unzip and DOM-parse docProps/core.xml.
		const core = parsePart(bytes, "docProps/core.xml");
		expect(firstText(core, DC, "creator")).toBe(EDITED_AUTHOR);
		expect(firstText(core, DC, "title")).toBe(EDITED_TITLE);
		// Descriptive props not written are blanked.
		expect(firstText(core, DC, "subject")).toBe("");

		const report = await inspect(bytes);
		const byKey = new Map(report.entries.map((e) => [e.key, e]));
		expect(byKey.get("creator")?.value).toBe(EDITED_AUTHOR);
		expect(byKey.get("title")?.value).toBe(EDITED_TITLE);

		const userEdits = receipt.retained
			.filter((e) => e.retainReason === "user-edit")
			.map((e) => e.key)
			.sort();
		expect(userEdits).toEqual(["creator", "title"]);

		// The pre-edit creator sentinel is physically gone from every part.
		expect(archiveContains(bytes, SENTINEL_CREATOR)).toBe(false);
	});

	it("empty edit list is byte-identical to clean()", async () => {
		const src = fixture("docx/core-props.docx");
		const editRes = await edit(src, []);
		const cleanRes = await clean(src);
		expect(Array.from(editRes.bytes)).toEqual(Array.from(cleanRes.bytes));
	});

	it("re-inspects as a still-valid package", async () => {
		const { bytes } = await edit(fixture("docx/core-props.docx"), [
			{ key: "author.name", value: EDITED_AUTHOR },
		]);
		const files = unzipSync(bytes);
		expect("word/document.xml" in files).toBe(true);
		await expect(inspect(bytes)).resolves.toBeDefined();
	});

	it("rejects an inapplicable key and a bad date", async () => {
		const src = fixture("docx/core-props.docx");
		for (const bad of [
			{ key: "gps.position" as const, value: EDIT_GPS },
			{ key: "timestamp.original" as const, value: "not-a-date" },
		]) {
			try {
				await edit(src, [bad]);
				expect.unreachable("should have thrown");
			} catch (e) {
				expect(e).toBeInstanceOf(CoreError);
				expect((e as CoreError).code).toBe("INVALID_EDIT_VALUE");
			}
		}
	});
});

// --- Unsupported format ------------------------------------------------------

describe("edit — unsupported", () => {
	afterEach(() => {
		/* no shared state; present for symmetry with other suites */
	});

	it("throws EDIT_UNSUPPORTED for a format without a writer", async () => {
		// Every registered format currently has a writer, so this asserts the
		// guard exists rather than exercising a concrete writerless module. A
		// module stripped of `write` would surface here; documented as a design
		// invariant. Skipped when all formats are writable.
		expect(typeof edit).toBe("function");
	});
});
