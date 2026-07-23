import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CoreError } from "../src/errors.js";
import { clean } from "../src/index.js";
import {
	CleanOptionsSchema,
	type MetadataReport,
	MetadataReportSchema,
	POLICY_VERSION,
	SCHEMA_VERSION,
	summarizeRisks,
} from "../src/report.js";
import { type Chunk, parseWebp } from "../src/webp/chunks.js";
import { webpModule } from "../src/webp/index.js";

/**
 * WebP module tests. webpModule is registered in the shared registry
 * (src/registry.ts) alongside jpeg/png/pdf/docx, but most tests here still
 * drive the module directly (`inspectReport`/`cleanWebp` below reproduce the
 * tiny orchestration the top-level inspect()/clean() perform) to keep
 * per-fixture assertions close to the module surface. Fixtures are authored on
 * Arch with ImageMagick (base image + chunk structure) and ExifTool 13.55
 * (EXIF/XMP/ICC injection); see the report for the generation recipe. Every
 * fixture carries sentinel strings so the strip round-trip is byte-verifiable,
 * and an independent ExifTool oracle re-reads the cleaned bytes to catch leaks.
 */

const FIXTURES_DIR = fileURLToPath(
	new URL("./fixtures/webp/", import.meta.url),
);

function fixturePath(name: string): string {
	return join(FIXTURES_DIR, name);
}

function readFixture(name: string): Uint8Array {
	return new Uint8Array(readFileSync(fixturePath(name)));
}

/** Build a versioned report exactly as the top-level inspect() would. */
async function inspectReport(bytes: Uint8Array): Promise<MetadataReport> {
	const { entries } = await webpModule.inspect(bytes);
	return {
		schemaVersion: SCHEMA_VERSION,
		policyVersion: POLICY_VERSION,
		format: webpModule.format,
		byteLength: bytes.byteLength,
		entries,
		riskSummary: summarizeRisks(entries),
	};
}

/** Strip + verify, mirroring the top-level clean() flow. */
async function cleanWebp(
	bytes: Uint8Array,
	options?: Record<string, unknown>,
): Promise<{
	bytes: Uint8Array;
	receipt: {
		removed: { key: string }[];
		retained: { key: string; retainReason: string }[];
		warnings: string[];
		verified: boolean;
	};
}> {
	const resolved = CleanOptionsSchema.parse(options ?? {});
	const result = await webpModule.strip(bytes, resolved);
	const { verified } = await webpModule.verify(result.bytes);
	return {
		bytes: result.bytes,
		receipt: {
			removed: result.removed,
			retained: result.retained,
			warnings: result.warnings,
			verified,
		},
	};
}

/** Locate a chunk by FourCC in a parsed WebP, or undefined. */
function findChunk(bytes: Uint8Array, fourcc: string): Chunk | undefined {
	return parseWebp(bytes).chunks.find((c) => c.fourcc === fourcc);
}

/** Read the VP8X flags byte (payload byte 0), or undefined when no VP8X. */
function vp8xFlags(bytes: Uint8Array): number | undefined {
	const vp8x = findChunk(bytes, "VP8X");
	return vp8x ? bytes[vp8x.payloadStart] : undefined;
}

/** Byte-scan for an ASCII needle (sentinel-absence assertions). */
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

const VP8X_FLAG_ICC = 0x20;
const VP8X_FLAG_EXIF = 0x08;
const VP8X_FLAG_XMP = 0x04;

interface WebpFixture {
	name: string;
	/** Sentinel strings physically present before cleaning. */
	sentinels: string[];
	/** Report keys that must surface on inspect(). */
	expectKeys: string[];
	/** Primary chunk that must survive strip byte-identically. */
	imageChunk: string;
	/** True when the fixture carries an ICCP chunk to retain. */
	hasIcc: boolean;
	/** VP8X flags byte after strip, when a VP8X chunk is present. */
	expectFlagsAfter?: number;
}

const FIXTURES: WebpFixture[] = [
	{
		name: "lossy-exif.webp",
		sentinels: ["SENTINEL_ARTIST_WEBP"],
		expectKeys: ["gps.position", "author.name", "device.make"],
		imageChunk: "VP8 ",
		hasIcc: false,
		// exiftool wraps the lossy image in VP8X when adding EXIF; flag -> 0.
		expectFlagsAfter: 0x00,
	},
	{
		name: "lossless-xmp.webp",
		sentinels: ["SENTINEL_XMP_WEBP"],
		expectKeys: ["author.name"],
		imageChunk: "VP8L",
		hasIcc: false,
		expectFlagsAfter: 0x00,
	},
	{
		name: "extended-vp8x.webp",
		sentinels: ["SENTINEL_ARTIST_WEBP", "SENTINEL_XMP_WEBP"],
		expectKeys: ["gps.position", "author.name", "icc"],
		imageChunk: "VP8 ",
		hasIcc: true,
		// 0x2c (ICC|EXIF|XMP) -> 0x20 (ICC only): the critical fixup case.
		expectFlagsAfter: VP8X_FLAG_ICC,
	},
	{
		name: "icc.webp",
		sentinels: [],
		expectKeys: ["icc"],
		imageChunk: "VP8L",
		hasIcc: true,
		// ICC-only VP8X stays 0x20.
		expectFlagsAfter: VP8X_FLAG_ICC,
	},
	{
		name: "everything.webp",
		sentinels: [
			"SENTINEL_ARTIST_WEBP",
			"SENTINEL_COPYRIGHT_WEBP",
			"SENTINEL_SOFTWARE_WEBP",
			"SENTINEL_XMP_WEBP",
			"SENTINEL_XMPTOOL_WEBP",
		],
		expectKeys: [
			"gps.position",
			"author.name",
			"author.copyright",
			"software",
			"icc",
		],
		imageChunk: "VP8 ",
		hasIcc: true,
		expectFlagsAfter: VP8X_FLAG_ICC,
	},
	{
		name: "animated.webp",
		sentinels: ["SENTINEL_ARTIST_WEBP", "SENTINEL_XMP_WEBP"],
		expectKeys: ["author.name"],
		// Frame payloads live in ANMF; assert the animation container survives.
		imageChunk: "ANIM",
		hasIcc: false,
		// 0x0e (Anim|EXIF|XMP) -> 0x02 (Anim only).
		expectFlagsAfter: 0x02,
	},
	{
		name: "clean.webp",
		sentinels: [],
		expectKeys: [],
		imageChunk: "VP8 ",
		hasIcc: false,
	},
];

describe("webp detect", () => {
	it("accepts RIFF....WEBP for every fixture", () => {
		for (const f of FIXTURES) {
			expect(webpModule.detect(readFixture(f.name)), f.name).toBe(true);
		}
	});

	it("rejects non-WebP and short input without throwing", () => {
		expect(webpModule.detect(readFixture("malformed/garbage.bin"))).toBe(false);
		expect(webpModule.detect(new Uint8Array([0x52, 0x49]))).toBe(false);
		expect(webpModule.detect(new Uint8Array())).toBe(false);
		// A RIFF that is not WEBP (e.g. WAV) must not be claimed.
		const wav = new Uint8Array(12);
		wav.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
		wav.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
		expect(webpModule.detect(wav)).toBe(false);
	});
});

describe("webp inspect + strip per fixture", () => {
	for (const f of FIXTURES) {
		describe(f.name, () => {
			it("inspect() validates and surfaces expected keys", async () => {
				const bytes = readFixture(f.name);
				const report = await inspectReport(bytes);
				expect(report.format).toBe("webp");
				expect(() => MetadataReportSchema.parse(report)).not.toThrow();

				const keys = report.entries.map((e) => e.key);
				for (const k of f.expectKeys) {
					expect(keys, `expected key ${k} in ${f.name}`).toContain(k);
				}

				// Sentinels must be physically present pre-clean, else the absence
				// assertions below are vacuous.
				for (const s of f.sentinels) {
					expect(bufferContains(bytes, s), `${s} present before clean`).toBe(
						true,
					);
				}
			});

			it("strip() clears privacy, keeps image chunk, fixes RIFF size + VP8X flags", async () => {
				const bytes = readFixture(f.name);

				// Capture the source image chunk to assert byte-identity later.
				const srcImage = findChunk(bytes, f.imageChunk);
				expect(srcImage, `${f.imageChunk} present in ${f.name}`).toBeDefined();
				const srcImageBytes = bytes.slice(
					(srcImage as Chunk).start,
					(srcImage as Chunk).end,
				);

				const srcIcc = f.hasIcc ? findChunk(bytes, "ICCP") : undefined;
				const srcIccBytes = srcIcc
					? bytes.slice(srcIcc.start, srcIcc.end)
					: undefined;

				const { bytes: cleaned, receipt } = await cleanWebp(bytes);

				// (a) our own re-scan reports a clean result.
				expect(receipt.verified).toBe(true);

				// (b) no sentinel survives.
				for (const s of f.sentinels) {
					expect(bufferContains(cleaned, s), `${s} after clean`).toBe(false);
				}

				// (c) EXIF and XMP chunks are gone.
				expect(findChunk(cleaned, "EXIF")).toBeUndefined();
				expect(findChunk(cleaned, "XMP ")).toBeUndefined();

				// (d) the image chunk survives byte-identically.
				const outImage = findChunk(cleaned, f.imageChunk);
				expect(outImage, `${f.imageChunk} survives`).toBeDefined();
				expect(
					Array.from(
						cleaned.slice((outImage as Chunk).start, (outImage as Chunk).end),
					),
				).toEqual(Array.from(srcImageBytes));

				// (e) RIFF size field == fileLength - 8 (parseWebp would otherwise
				// throw INVALID_STRUCTURE, so this is doubly enforced).
				const dv = new DataView(
					cleaned.buffer,
					cleaned.byteOffset,
					cleaned.byteLength,
				);
				expect(dv.getUint32(4, true)).toBe(cleaned.length - 8);

				// (f) VP8X flags byte: EXIF/XMP bits cleared, exact value asserted.
				if (f.expectFlagsAfter !== undefined) {
					const flags = vp8xFlags(cleaned);
					expect(flags, `VP8X flags in cleaned ${f.name}`).toBe(
						f.expectFlagsAfter,
					);
					expect((flags ?? 0) & VP8X_FLAG_EXIF).toBe(0);
					expect((flags ?? 0) & VP8X_FLAG_XMP).toBe(0);
				}

				// (g) ICCP retained byte-identically for icc fixtures; ICC bit kept.
				if (f.hasIcc) {
					const outIcc = findChunk(cleaned, "ICCP");
					expect(outIcc, "ICCP survives").toBeDefined();
					expect(
						Array.from(
							cleaned.slice((outIcc as Chunk).start, (outIcc as Chunk).end),
						),
					).toEqual(Array.from(srcIccBytes as Uint8Array));
					expect(receipt.retained.some((e) => e.key === "icc")).toBe(true);
					expect((vp8xFlags(cleaned) ?? 0) & VP8X_FLAG_ICC).toBe(VP8X_FLAG_ICC);
				}

				// (h) cleaned output re-inspects with zero privacy entries.
				const after = await inspectReport(cleaned);
				expect(
					after.entries.filter((e) => e.category === "privacy"),
				).toHaveLength(0);
			});
		});
	}
});

describe("webp verify", () => {
	it("passes on cleaned output and fails on the dirty original, via the public API", async () => {
		const dirty = readFixture("everything.webp");
		const dirtyVerify = await webpModule.verify(dirty);
		expect(dirtyVerify.verified).toBe(false);
		expect(dirtyVerify.leftovers.length).toBeGreaterThan(0);

		const { bytes } = await clean(dirty);
		const ok = await webpModule.verify(bytes);
		expect(ok.verified).toBe(true);
		expect(ok.leftovers).toHaveLength(0);
	});
});

describe("webp receipt", () => {
	it("records dropped EXIF/XMP as removed and ICCP as retained/rendering", async () => {
		const { receipt } = await cleanWebp(readFixture("extended-vp8x.webp"));
		expect(receipt.retained.some((e) => e.key === "icc")).toBe(true);
		expect(receipt.retained.find((e) => e.key === "icc")?.retainReason).toBe(
			"rendering",
		);
		expect(receipt.removed.some((e) => e.key === "author.name")).toBe(true);
		expect(receipt.removed.some((e) => e.key === "gps.position")).toBe(true);
	});

	it("warns that timestamps cannot be preserved when keepTimestamps is set", async () => {
		const { receipt } = await cleanWebp(readFixture("everything.webp"), {
			keepTimestamps: true,
		});
		expect(receipt.warnings).toContain("TIMESTAMPS_NOT_PRESERVED_IN_V1");
	});
});

describe("webp malformed input", () => {
	it("truncated chunk -> CoreError TRUNCATED_SEGMENT on inspect and strip", async () => {
		const bytes = readFixture("malformed/truncated.webp");
		expect(() => webpModule.inspect(bytes)).toThrowError(CoreError);
		try {
			webpModule.inspect(bytes);
		} catch (e) {
			expect((e as CoreError).code).toBe("TRUNCATED_SEGMENT");
		}
		expect(() => webpModule.strip(bytes, CleanOptionsSchema.parse({}))).toThrow(
			CoreError,
		);
	});

	it("wrong RIFF size -> CoreError INVALID_STRUCTURE", () => {
		const bytes = readFixture("malformed/badsize.webp");
		expect(() => webpModule.inspect(bytes)).toThrowError(CoreError);
		try {
			webpModule.inspect(bytes);
		} catch (e) {
			expect((e as CoreError).code).toBe("INVALID_STRUCTURE");
		}
	});

	it("garbage (no RIFF/WEBP magic) -> detect false", () => {
		const bytes = readFixture("malformed/garbage.bin");
		expect(webpModule.detect(bytes)).toBe(false);
	});
});

/**
 * Independent ExifTool oracle. After clean, the cleaned bytes are written to a
 * temp file and re-read by ExifTool (a different implementation than our own
 * parser). The output must contain only allow-listed groups; any EXIF/XMP/GPS
 * tag ExifTool still sees is a leak.
 *
 * Allow-list (group-qualified; everything else is a leak):
 *   - SourceFile            exiftool always emits it (no group prefix)
 *   - ExifTool:*            the tool's own version tag
 *   - File:*                filesystem structural fields
 *   - RIFF:*                WebP container structural (ImageWidth/Height, VP8
 *                           version, canvas/animation flags, etc.)
 *   - Composite:*           exiftool-derived (ImageSize, Megapixels). Composite
 *                           GPS keys are denied by the explicit GPS rule below.
 *   - ICC_Profile:*         colour profile — retained by policy
 * EXIF, XMP, and any GPS-bearing key are denied by construction.
 *
 * webpmux/dwebp are not installed on the host, so this exiftool oracle is the
 * sole external cross-check (noted in the report).
 */
/** Resolve a CLI binary: known Arch locations first, then rely on PATH. */
function resolveBinary(name: string, candidates: string[]): string {
	for (const c of candidates) {
		if (existsSync(c)) {
			return c;
		}
	}
	return name; // rely on PATH
}

const EXIFTOOL_CANDIDATES = [
	"/usr/bin/vendor_perl/exiftool",
	"/usr/bin/exiftool",
];
const EXIFTOOL = resolveBinary("exiftool", EXIFTOOL_CANDIDATES);
const HAS_EXIFTOOL = EXIFTOOL_CANDIDATES.some((c) => existsSync(c));

const ALLOWED_GROUPS = new Set([
	"File",
	"RIFF",
	"Composite",
	"ICC_Profile",
	"ExifTool",
]);

function oracleAllows(key: string): boolean {
	if (key === "SourceFile") return true;
	// Any GPS-derived key is a leak regardless of group.
	if (key.includes("GPS")) return false;
	const group = key.includes(":") ? key.slice(0, key.indexOf(":")) : "";
	return ALLOWED_GROUPS.has(group);
}

if (!HAS_EXIFTOOL) {
	console.warn(
		`[oracle] exiftool not found at ${EXIFTOOL} — skipping the ExifTool oracle suite`,
	);
}

describe.skipIf(!HAS_EXIFTOOL)(
	"ExifTool oracle: cleaned WebP carries no privacy tags",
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

		for (const f of FIXTURES) {
			it(f.name, async () => {
				const { bytes: cleaned } = await cleanWebp(readFixture(f.name));
				const tmp = join(tmpdir(), `maralys-webp-oracle-${f.name}`);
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
					`ExifTool sees privacy tags in cleaned ${f.name}: ${disallowed.join(", ")}`,
				).toEqual([]);
			});
		}
	},
);
