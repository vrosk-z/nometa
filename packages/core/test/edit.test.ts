import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOMParser, type Document as XmlDocument } from "@xmldom/xmldom";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { CoreError, clean, edit, inspect } from "../src/index.js";
import { resolveBinary } from "./helpers/binaries.js";
import { bufferContains, buildJpeg } from "./helpers/jpeg.js";

const FIXTURES = dirname(fileURLToPath(import.meta.url));

function fixture(rel: string): Uint8Array {
	return new Uint8Array(readFileSync(join(FIXTURES, "fixtures", rel)));
}

const RESOLVED_EXIFTOOL = resolveBinary("exiftool", [
	"/usr/bin/vendor_perl/exiftool",
	"/usr/bin/exiftool",
]);
const EXIFTOOL = RESOLVED_EXIFTOOL ?? "exiftool";
const HAS_EXIFTOOL = RESOLVED_EXIFTOOL !== undefined;

/** exiftool -json -G -n on a byte buffer, via a temp file. */
function exiftoolJson(bytes: Uint8Array, ext: string): Record<string, unknown> {
	const p = join(
		tmpdir(),
		`nometa-edit-${process.pid}-${Math.random()}.${ext}`,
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
const EDITED_COPYRIGHT = "Edited Copyright";
const EDITED_DESCRIPTION = "Edited Description";
const EDIT_DATE_ORIGINAL = "2021:05:06 07:08:09";
const EDIT_DATE_MODIFIED = "2022:03:04 05:06:07";
// toW3cdtf/parseEditDate both interpret the EXIF form above as this UTC instant;
// PDF dates round-trip via Date#toISOString (ms kept), DOCX via the same minus
// the milliseconds (see toW3cdtf in src/docx/write.ts).
const PDF_DATE_ORIGINAL_ISO = "2021-05-06T07:08:09.000Z";
const PDF_DATE_MODIFIED_ISO = "2022-03-04T05:06:07.000Z";
const DOCX_DATE_ORIGINAL_ISO = "2021-05-06T07:08:09Z";
const DOCX_DATE_MODIFIED_ISO = "2022-03-04T05:06:07Z";
const EDITED_SUBJECT = "Edited Subject";
const EDIT_KEYWORDS_INPUT = "alpha, beta, gamma";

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

describe("edit: images", () => {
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
					{ key: "company" as const, value: "x" }, // document-only key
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

			it("writes the remaining image-editable keys (copyright/description/dates)", async () => {
				const src = c.load();
				const { bytes, receipt } = await edit(src, [
					{ key: "author.copyright", value: EDITED_COPYRIGHT },
					{ key: "description", value: EDITED_DESCRIPTION },
					{ key: "timestamp.original", value: EDIT_DATE_ORIGINAL },
					{ key: "timestamp.modified", value: EDIT_DATE_MODIFIED },
				]);
				expect(receipt.verified).toBe(true);

				const report = await inspect(bytes);
				const byKey = new Map(report.entries.map((e) => [e.key, e]));
				expect(byKey.get("author.copyright")?.value).toBe(EDITED_COPYRIGHT);
				expect(byKey.get("description")?.value).toBe(EDITED_DESCRIPTION);
				expect(byKey.get("timestamp.original")?.value).toBe(EDIT_DATE_ORIGINAL);
				expect(byKey.get("timestamp.modified")?.value).toBe(EDIT_DATE_MODIFIED);

				const editedKeys = receipt.retained
					.filter((e) => e.retainReason === "user-edit")
					.map((e) => e.key)
					.sort();
				expect(editedKeys).toEqual(
					[
						"author.copyright",
						"description",
						"timestamp.modified",
						"timestamp.original",
					].sort(),
				);
			});

			it.skipIf(!HAS_EXIFTOOL)(
				"exiftool oracle sees copyright/description/dates",
				async () => {
					const { bytes } = await edit(c.load(), [
						{ key: "author.copyright", value: EDITED_COPYRIGHT },
						{ key: "description", value: EDITED_DESCRIPTION },
						{ key: "timestamp.original", value: EDIT_DATE_ORIGINAL },
						{ key: "timestamp.modified", value: EDIT_DATE_MODIFIED },
					]);
					const meta = exiftoolJson(bytes, c.ext);
					expect(findTag(meta, "Copyright")).toBe(EDITED_COPYRIGHT);
					expect(findTag(meta, "ImageDescription")).toBe(EDITED_DESCRIPTION);
				},
			);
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

describe("edit: leak detection", () => {
	it("catches a real leak: writer's claim diverges from the re-inspected value", async () => {
		// A NUL byte inside the Artist value survives the ASCII EXIF write, but
		// ExifReader's tagText() splits on it and re-joins with ", " when reading
		// it back: so the writer's claimed retained value (the two halves
		// joined across a NUL byte) no longer matches what verify() actually
		// reads ("abc, def"). This is a genuine divergence, not a synthetic
		// stub, and proves isWrittenValue() itself rejects an unmatched leftover.
		const withNul = `abc${String.fromCharCode(0)}def`;
		const { receipt } = await edit(buildJpeg({}), [
			{ key: "author.name", value: withNul },
		]);
		expect(receipt.verified).toBe(false);
		expect(receipt.warnings).toContain("VERIFY_LEFTOVER:author.name");
	});

	it("does not flag a GPS value comfortably inside the round-trip tolerance", async () => {
		// gpsRationals() quantizes seconds at 1/10000 arcsecond (~1.4e-8 degree
		// error), about 7000x tighter than the verifier's 1e-4 degree tolerance,
		// so any legitimate value round-trips well inside it.
		const { receipt } = await edit(buildJpeg({}), [
			{ key: "gps.position", value: "12.345678,98.765432" },
		]);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings.some((w) => w.startsWith("VERIFY_LEFTOVER"))).toBe(
			false,
		);
	});

	it.skip("GPS just-outside-tolerance leak (SKIPPED: unreachable via the public API: see comment)", () => {
		// gpsRationals()'s seconds are quantized at 1/10000 arcsecond, bounding
		// round-trip error to ~1.4e-8 degrees regardless of the input value
		// (degrees/minutes are exact via Math.floor; only the seconds rounding
		// step contributes error). That is ~7000x tighter than the verifier's
		// 1e-4 degree GPS_TOLERANCE, so no legitimate gps.position value can
		// organically land just outside it. Exercising this boundary directly
		// would require duplicating the private isWrittenValue/GPS_TOLERANCE/
		// parseGpsDisplay logic (packages/core/src/index.ts) in the test, which
		// would validate the test's own copy of the logic, not the production
		// code path. Skipped rather than faked; see the final report.
	});
});

// --- PDF ---------------------------------------------------------------------

const SENTINEL_AUTHOR_PDF = "SENTINEL_AUTHOR_PDF";

describe("edit: pdf", () => {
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

	it("writes the remaining Info-dictionary keys (subject/keywords/dates)", async () => {
		const src = fixture("pdf/info-only.pdf");
		const { bytes, receipt } = await edit(src, [
			{ key: "subject", value: EDITED_SUBJECT },
			{ key: "keywords", value: EDIT_KEYWORDS_INPUT },
			{ key: "timestamp.original", value: EDIT_DATE_ORIGINAL },
			{ key: "timestamp.modified", value: EDIT_DATE_MODIFIED },
		]);
		expect(receipt.verified).toBe(true);

		const report = await inspect(bytes);
		const byKey = new Map(report.entries.map((e) => [e.key, e]));
		expect(byKey.get("subject")?.value).toBe(EDITED_SUBJECT);
		// pdf-lib's setKeywords/getKeywords join the split list with a space.
		expect(byKey.get("keywords")?.value).toBe("alpha beta gamma");
		expect(byKey.get("timestamp.creation")?.value).toBe(PDF_DATE_ORIGINAL_ISO);
		expect(byKey.get("timestamp.modification")?.value).toBe(
			PDF_DATE_MODIFIED_ISO,
		);

		const editedKeys = receipt.retained
			.filter((e) => e.retainReason === "user-edit")
			.map((e) => e.key)
			.sort();
		expect(editedKeys).toEqual(
			[
				"keywords",
				"subject",
				"timestamp.creation",
				"timestamp.modification",
			].sort(),
		);
	});

	it.skipIf(!HAS_EXIFTOOL)(
		"exiftool oracle sees Subject and Keywords",
		async () => {
			const { bytes } = await edit(fixture("pdf/info-only.pdf"), [
				{ key: "subject", value: EDITED_SUBJECT },
				{ key: "keywords", value: EDIT_KEYWORDS_INPUT },
			]);
			const meta = exiftoolJson(bytes, "pdf");
			expect(findTag(meta, "Subject")).toBe(EDITED_SUBJECT);
			// exiftool -json renders PDF's space-separated Keywords as a list.
			expect(findTag(meta, "Keywords")).toEqual(["alpha", "beta", "gamma"]);
		},
	);
});

// --- DOCX --------------------------------------------------------------------

const SENTINEL_CREATOR = "SENTINEL_CREATOR";

describe("edit: docx", () => {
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

	it("writes the remaining core-properties keys (subject/keywords/description/dates)", async () => {
		const src = fixture("docx/core-props.docx");
		const { bytes, receipt } = await edit(src, [
			{ key: "subject", value: EDITED_SUBJECT },
			{ key: "keywords", value: EDIT_KEYWORDS_INPUT },
			{ key: "description", value: EDITED_DESCRIPTION },
			{ key: "timestamp.original", value: EDIT_DATE_ORIGINAL },
			{ key: "timestamp.modified", value: EDIT_DATE_MODIFIED },
		]);
		expect(receipt.verified).toBe(true);

		const report = await inspect(bytes);
		const byKey = new Map(report.entries.map((e) => [e.key, e]));
		expect(byKey.get("subject")?.value).toBe(EDITED_SUBJECT);
		expect(byKey.get("keywords")?.value).toBe(EDIT_KEYWORDS_INPUT);
		expect(byKey.get("description")?.value).toBe(EDITED_DESCRIPTION);
		expect(byKey.get("created")?.value).toBe(DOCX_DATE_ORIGINAL_ISO);
		expect(byKey.get("modified")?.value).toBe(DOCX_DATE_MODIFIED_ISO);

		// Independent oracle: the raw XML element text matches too.
		const core = parsePart(bytes, "docProps/core.xml");
		expect(firstText(core, DC, "subject")).toBe(EDITED_SUBJECT);
		expect(firstText(core, DC, "description")).toBe(EDITED_DESCRIPTION);

		const editedKeys = receipt.retained
			.filter((e) => e.retainReason === "user-edit")
			.map((e) => e.key)
			.sort();
		expect(editedKeys).toEqual(
			["created", "description", "keywords", "modified", "subject"].sort(),
		);
	});
});
