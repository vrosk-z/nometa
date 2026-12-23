import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CoreError, clean, inspect } from "../src/index.js";
import { parseJpeg, payloadStartsWith } from "../src/jpeg/segments.js";
import { MetadataReportSchema } from "../src/report.js";
import { resolveBinary } from "./helpers/binaries.js";
import { bufferContains, buildJpeg } from "./helpers/jpeg.js";

/**
 * Manifest-driven corpus tests plus an independent ExifTool oracle.
 *
 * Every non-malformed fixture in manifest.json is exercised through inspect()
 * and clean(): the report must surface the metadata classes the manifest
 * promises, and the cleaned bytes must be free of the fixture's sentinels and
 * of any privacy tag ExifTool can still see. Malformed fixtures assert the
 * parser's failure contract. External (real-camera) fixtures are gitignored and
 * skip gracefully when absent so CI stays green without them.
 */

const FIXTURES_DIR = fileURLToPath(new URL("./fixtures/", import.meta.url));
const MANIFEST_PATH = join(FIXTURES_DIR, "manifest.json");

interface Fixture {
	path: string;
	origin: "generated" | "external";
	classes: string[];
	sentinels: string[];
}

interface Manifest {
	fixtures: Fixture[];
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as Manifest;

function fixturePath(entry: Fixture): string {
	return join(FIXTURES_DIR, entry.path);
}

function readFixture(entry: Fixture): Uint8Array {
	return new Uint8Array(readFileSync(fixturePath(entry)));
}

const isMalformed = (f: Fixture): boolean => f.classes.includes("malformed");
const isExternal = (f: Fixture): boolean => f.origin === "external";
const present = (f: Fixture): boolean => existsSync(fixturePath(f));

// ExifReader's stable description strings for the EXIF Orientation SHORT (1-8).
// Fixed by the EXIF spec, so mapping the manifest's numeric class to the
// rendered entry value is deterministic.
const ORIENTATION_DESC: Record<number, string> = {
	1: "top-left",
	2: "top-right",
	3: "bottom-right",
	4: "bottom-left",
	5: "left-top",
	6: "right-top",
	7: "right-bottom",
	8: "left-bottom",
};

// Manifest classes that describe a segment/feature with no dedicated report
// entry of its own (their privacy content, if any, surfaces under other keys).
// They are recognized here only so an unmapped class fails loudly.
const INFORMATIONAL_CLASSES = new Set(["makernotes", "hdr", "gps-versionid"]);

type Report = Awaited<ReturnType<typeof inspect>>;

/** Assert that a report surfaces something for a promised manifest class. */
function assertClassSurfaced(cls: string, report: Report): void {
	const keys = report.entries.map((e) => e.key);

	if (cls.startsWith("orientation ")) {
		const n = Number.parseInt(cls.split(" ")[1] as string, 10);
		const o = report.entries.find((e) => e.key === "orientation");
		expect(o, `orientation entry for class "${cls}"`).toBeDefined();
		expect(o?.value, `orientation value for class "${cls}"`).toBe(
			ORIENTATION_DESC[n],
		);
		return;
	}

	if (INFORMATIONAL_CLASSES.has(cls)) {
		return;
	}

	// class -> the report key(s) that prove it; "at least one present" for
	// segment-level classes (xmp/iptc) whose fields fold into semantic keys.
	const single: Record<string, string> = {
		author: "author.name",
		copyright: "author.copyright",
		make: "device.make",
		model: "device.model",
		software: "software",
		serial: "device.serial",
		thumbnail: "thumbnail.embedded",
		icc: "icc",
		comment: "comment",
	};
	if (cls in single) {
		expect(keys, `class "${cls}"`).toContain(single[cls]);
		return;
	}

	const anyOf: Record<string, string[]> = {
		gps: report.entries
			.filter((e) => e.key.startsWith("gps."))
			.map((e) => e.key),
		datetime: report.entries
			.filter((e) => e.key.startsWith("timestamp."))
			.map((e) => e.key),
		xmp: keys.filter((k) =>
			["author.name", "author.copyright", "software", "description"].includes(
				k,
			),
		),
		iptc: keys.filter((k) =>
			[
				"author.name",
				"author.copyright",
				"description",
				"location.city",
			].includes(k),
		),
	};
	if (cls in anyOf) {
		expect(
			(anyOf[cls] as string[]).length,
			`class "${cls}" should surface at least one report entry`,
		).toBeGreaterThan(0);
		return;
	}

	throw new Error(`Unmapped manifest class: "${cls}"`);
}

/** True if the cleaned bytes still carry an ICC profile in an APP2 segment. */
function hasIccApp2(bytes: Uint8Array): boolean {
	return parseJpeg(bytes).segments.some(
		(s) => s.marker === 0xe2 && payloadStartsWith(bytes, s, "ICC_PROFILE\0"),
	);
}

const nonMalformed = manifest.fixtures.filter((f) => !isMalformed(f));
const malformed = manifest.fixtures.filter(isMalformed);

// The no-eoi fixture is everything.jpg with the trailing FF D9 removed, so it
// carries the full sentinel set even though its own manifest entry lists none.
const SENTINELS_ALL = (manifest.fixtures.find((f) =>
	f.path.endsWith("everything.jpg"),
)?.sentinels ?? []) as string[];

const missingExternal = nonMalformed.filter(
	(f) => isExternal(f) && !present(f),
);
if (missingExternal.length > 0) {
	console.warn(
		`[corpus] ${missingExternal.length} external fixture(s) absent (run fetch-external.sh): skipping: ` +
			missingExternal.map((f) => f.path).join(", "),
	);
}

describe("corpus: inspect + clean per fixture", () => {
	for (const f of nonMalformed) {
		const skip = isExternal(f) && !present(f);
		describe.skipIf(skip)(f.path, () => {
			it("inspect() succeeds, validates, and surfaces promised classes", async () => {
				const bytes = readFixture(f);
				const report = await inspect(bytes);
				expect(() => MetadataReportSchema.parse(report)).not.toThrow();
				for (const cls of f.classes) {
					assertClassSurfaced(cls, report);
				}
			});

			it("clean() verifies, erases sentinels, keeps ICC, preserves orientation, stays parseable", async () => {
				const bytes = readFixture(f);

				// Sentinels must actually be present before cleaning: otherwise the
				// absence assertion below would be vacuous.
				for (const s of f.sentinels) {
					expect(
						bufferContains(bytes, s),
						`sentinel ${s} present before clean`,
					).toBe(true);
				}

				const orientationClass = f.classes.find(
					(c) => c.startsWith("orientation ") && !c.endsWith(" 1"),
				);
				const beforeOrientation = orientationClass
					? (await inspect(bytes)).entries.find((e) => e.key === "orientation")
							?.value
					: undefined;

				const { bytes: cleaned, receipt } = await clean(bytes);

				// (a) the receipt's own re-scan must report a clean result.
				expect(receipt.verified).toBe(true);

				// (b) no sentinel string survives in the raw output bytes.
				for (const s of f.sentinels) {
					expect(bufferContains(cleaned, s), `sentinel ${s} after clean`).toBe(
						false,
					);
				}

				// (c) ICC APP2 is preserved for icc-class fixtures.
				if (f.classes.includes("icc")) {
					expect(hasIccApp2(cleaned), "ICC APP2 survives").toBe(true);
				}

				// (e) cleaned bytes still parse.
				const afterReport = await inspect(cleaned);

				// (d) orientation != 1 round-trips to the same rendered value.
				if (orientationClass) {
					const afterOrientation = afterReport.entries.find(
						(e) => e.key === "orientation",
					)?.value;
					expect(afterOrientation).toBe(beforeOrientation);
				}

				// The clean output must itself have no privacy leftovers.
				expect(
					afterReport.entries.filter((e) => e.category === "privacy"),
				).toHaveLength(0);
			});
		});
	}
});

describe("corpus: malformed inputs", () => {
	// Expected disposition per malformed fixture. A string means inspect() and
	// clean() must both throw CoreError with that exact code. `null` documents a
	// deliberately tolerated input: the parser treats everything from SOS to EOF
	// as an opaque scan tail and never requires a trailing EOI (FF D9), so a file
	// missing only its EOI is still cleanable: rejecting it would drop support
	// for the many real JPEGs that lack EOI. See report.
	//
	// garbage.jpg is random bytes with no SOI, so magic-byte routing in the
	// registry rejects it as UNSUPPORTED_FORMAT before the JPEG parser runs:
	// the honest answer ("we don't recognize this file"), not NO_SOI.
	const EXPECT: Record<string, string | null> = {
		"jpeg/generated/malformed/garbage.jpg": "UNSUPPORTED_FORMAT",
		"jpeg/generated/malformed/truncated.jpg": "TRUNCATED_SEGMENT",
		"jpeg/generated/malformed/no-eoi.jpg": null,
	};

	for (const f of malformed) {
		const expected = EXPECT[f.path];
		if (expected === undefined) {
			throw new Error(`No malformed expectation for ${f.path}`);
		}

		if (expected !== null) {
			it(`${f.path}: inspect + clean throw CoreError ${expected}`, async () => {
				const bytes = readFixture(f);
				let inspectErr: unknown;
				try {
					await inspect(bytes);
				} catch (e) {
					inspectErr = e;
				}
				expect(inspectErr).toBeInstanceOf(CoreError);
				expect((inspectErr as CoreError).code).toBe(expected);

				await expect(clean(bytes)).rejects.toBeInstanceOf(CoreError);
				await clean(bytes).catch((e: unknown) => {
					expect((e as CoreError).code).toBe(expected);
				});
			});
		} else {
			it(`${f.path}: tolerated (no EOI): cleans and verifies without throwing`, async () => {
				const bytes = readFixture(f);
				const report = await inspect(bytes);
				expect(report.format).toBe("jpeg");

				const { bytes: cleaned, receipt } = await clean(bytes);
				expect(receipt.verified).toBe(true);
				// Same sentinels as everything.jpg (it is everything.jpg minus EOI).
				for (const s of SENTINELS_ALL) {
					expect(bufferContains(cleaned, s), `sentinel ${s} after clean`).toBe(
						false,
					);
				}
			});
		}
	}
});

describe("receipt honesty: orientation === 1", () => {
	it("does not claim orientation retained when the tag is physically dropped", async () => {
		const jpeg = buildJpeg({
			exif: { artist: "SENTINEL_ARTIST", orientation: 1 },
		});
		const { bytes, receipt } = await clean(jpeg);

		// The tag is gone: no stub is written for orientation 1.
		const report = await inspect(bytes);
		expect(report.entries.some((e) => e.key === "orientation")).toBe(false);

		// The receipt must reflect that physical reality.
		expect(receipt.retained.some((e) => e.key === "orientation")).toBe(false);
		expect(receipt.removed.some((e) => e.key === "orientation")).toBe(true);

		// Output is still a valid JPEG.
		expect(() => parseJpeg(bytes)).not.toThrow();
	});

	it("still reports orientation retained/rendering when a stub is written (!= 1)", async () => {
		const jpeg = buildJpeg({
			exif: { artist: "SENTINEL_ARTIST", orientation: 6 },
		});
		const { receipt } = await clean(jpeg);
		const retained = receipt.retained.find((e) => e.key === "orientation");
		expect(retained?.retainReason).toBe("rendering");
		expect(receipt.removed.some((e) => e.key === "orientation")).toBe(false);
	});
});

/**
 * Independent ExifTool oracle. After clean(), the cleaned bytes are written to a
 * temp file and re-read by ExifTool (a different implementation than our own
 * parser) with group-qualified tag names (-G). The output must contain only
 * allow-listed tags; any privacy tag ExifTool still sees is a leak.
 *
 * Allow-list (group-qualified, everything else is a leak):
 *   - SourceFile                exiftool always emits it (no group prefix)
 *   - ExifTool:*                the tool's own version tag
 *   - File:*  EXCEPT File:Comment
 *                               filesystem + JPEG structural fields exiftool
 *                               always emits (FileName, Directory, FileSize,
 *                               FileType, MIMEType, ExifByteOrder, ImageWidth/
 *                               Height, EncodingProcess, BitsPerSample, ...).
 *                               File:Comment is the JPEG COM segment -> DENIED.
 *   - JFIF:*                    JFIF density/version (structural)
 *   - Composite:*               exiftool-derived (ImageSize, Megapixels).
 *                               Composite GPS tags only appear if the source
 *                               GPS survived, which independently trips the
 *                               EXIF rule below.
 *   - ICC_Profile:*             color-management profile: retained by policy
 *   - EXIF:Orientation          the rendering orientation stub: retained
 *
 * This whitelist denies the task's full privacy list by construction: GPS*,
 * Artist, Copyright, SerialNumber, LensSerialNumber, XMP creator fields, IPTC
 * By-line/City/Caption, UserComment/Comment, Make/Model, Software,
 * DateTimeOriginal/CreateDate all live in the EXIF/GPS/XMP/IPTC/MakerNotes
 * groups (or File:Comment) and none are allow-listed.
 */
const RESOLVED_EXIFTOOL = resolveBinary("exiftool", [
	"/usr/bin/vendor_perl/exiftool",
	"/usr/bin/exiftool",
]);
const EXIFTOOL = RESOLVED_EXIFTOOL ?? "exiftool";
const HAS_EXIFTOOL = RESOLVED_EXIFTOOL !== undefined;

const ALLOWED_GROUPS = new Set([
	"File",
	"JFIF",
	"Composite",
	"ICC_Profile",
	"ExifTool",
]);
const ALLOWED_EXACT = new Set(["EXIF:Orientation"]);
const DENY_EXACT = new Set(["File:Comment"]);

function oracleAllows(key: string): boolean {
	if (key === "SourceFile") return true;
	if (DENY_EXACT.has(key)) return false;
	if (ALLOWED_EXACT.has(key)) return true;
	const group = key.includes(":") ? key.slice(0, key.indexOf(":")) : "";
	return ALLOWED_GROUPS.has(group);
}

if (!HAS_EXIFTOOL) {
	console.warn(
		`[oracle] exiftool not found at ${EXIFTOOL}: skipping the ExifTool oracle suite`,
	);
}

describe.skipIf(!HAS_EXIFTOOL)(
	"ExifTool oracle: cleaned files carry no privacy tags",
	() => {
		const tempFiles: string[] = [];
		afterEach(() => {
			while (tempFiles.length > 0) {
				const p = tempFiles.pop();
				if (p && existsSync(p)) {
					unlinkSync(p);
				}
			}
		});

		for (const f of nonMalformed) {
			const skip = isExternal(f) && !present(f);
			it.skipIf(skip)(f.path, async () => {
				const { bytes: cleaned } = await clean(readFixture(f));
				const tmp = join(
					tmpdir(),
					`nometa-oracle-${f.path.replace(/[/\\]/g, "_")}`,
				);
				tempFiles.push(tmp);
				writeFileSync(tmp, cleaned);

				const out = execFileSync(EXIFTOOL, ["-json", "-G", tmp], {
					encoding: "utf8",
					maxBuffer: 16 * 1024 * 1024,
				});
				const parsed = JSON.parse(out) as Array<Record<string, unknown>>;
				const tags = Object.keys(parsed[0] ?? {});
				const disallowed = tags.filter((k) => !oracleAllows(k)).sort();

				expect(
					disallowed,
					`ExifTool sees privacy tags in cleaned ${f.path}: ${disallowed.join(", ")}`,
				).toEqual([]);
			});
		}
	},
);
