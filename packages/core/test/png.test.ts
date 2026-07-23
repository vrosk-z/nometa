import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CoreError } from "../src/errors.js";
import { parsePng } from "../src/png/chunks.js";
import { pngModule } from "../src/png/index.js";
import { CleanOptionsSchema, EntrySchema } from "../src/report.js";

const FIXTURES = new URL("./fixtures/png/", import.meta.url);

function load(name: string): Uint8Array {
	return new Uint8Array(readFileSync(new URL(name, FIXTURES)));
}

/** Find an ASCII needle in a byte buffer (sentinel-presence/absence checks). */
function bufferContains(haystack: Uint8Array, needle: string): boolean {
	const n = new TextEncoder().encode(needle);
	if (n.length === 0) return true;
	outer: for (let i = 0; i + n.length <= haystack.length; i += 1) {
		for (let j = 0; j < n.length; j += 1) {
			if (haystack[i + j] !== n[j]) continue outer;
		}
		return true;
	}
	return false;
}

const RESOLVED = CleanOptionsSchema.parse({});

async function stripBytes(bytes: Uint8Array): Promise<Uint8Array> {
	const result = await pngModule.strip(bytes, RESOLVED);
	return result.bytes;
}

describe("APNG animation chunks", () => {
	/** Build a chunk: len(4 BE) + type + data + CRC (walker doesn't validate CRC). */
	function makeChunk(type: string, data: Uint8Array): Uint8Array {
		const out = new Uint8Array(12 + data.length);
		new DataView(out.buffer).setUint32(0, data.length, false);
		for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
		out.set(data, 8);
		out.set([0xde, 0xad, 0xbe, 0xef], 8 + data.length);
		return out;
	}

	it("keeps acTL/fcTL through strip (animation is content, not metadata)", async () => {
		const base = load("clean.png");
		const ihdrEnd = parsePng(base).chunks[0]?.end as number;
		const acTL = makeChunk("acTL", new Uint8Array(8));
		const withAnim = new Uint8Array(base.length + acTL.length);
		withAnim.set(base.subarray(0, ihdrEnd), 0);
		withAnim.set(acTL, ihdrEnd);
		withAnim.set(base.subarray(ihdrEnd), ihdrEnd + acTL.length);

		const cleaned = await stripBytes(withAnim);
		const types = parsePng(cleaned).chunks.map((c) => c.type);
		expect(types).toContain("acTL");
	});
});

describe("detect", () => {
	it("accepts the PNG signature and rejects non-PNG", () => {
		expect(pngModule.detect(load("clean.png"))).toBe(true);
		expect(pngModule.detect(load("malformed/garbage.bin"))).toBe(false);
		// Never throws, even on tiny/empty input.
		expect(pngModule.detect(new Uint8Array())).toBe(false);
		expect(pngModule.detect(new Uint8Array([0x89, 0x50]))).toBe(false);
	});
});

describe("inspect", () => {
	it("surfaces EXIF GPS + author from an eXIf chunk", async () => {
		const { entries } = await pngModule.inspect(load("exif-gps.png"));
		const keys = entries.map((e) => e.key);
		expect(keys).toContain("gps.position");
		expect(keys).toContain("author.name");

		const gps = entries.find((e) => e.key === "gps.position");
		expect(gps?.category).toBe("privacy");
		expect(gps?.risk?.code).toBe("GPS_EXACT_LOCATION");
		expect(gps?.risk?.params?.latitude).toBe("55.750000");
		expect(gps?.risk?.params?.longitude).toBe("49.100000");
	});

	it("surfaces tEXt Author/Software/Comment keywords", async () => {
		const { entries } = await pngModule.inspect(load("text-fields.png"));
		const byKey = new Map(entries.map((e) => [e.key, e]));
		expect(byKey.get("author.name")?.value).toBe("SENTINEL_ARTIST_PNG");
		expect(byKey.get("software")?.value).toBe("SENTINEL_SOFTWARE_PNG");
		expect(byKey.get("comment")?.value).toBe("SENTINEL_COMMENT_PNG");
		expect(byKey.get("author.name")?.category).toBe("privacy");
	});

	it("surfaces XMP dc:creator from an iTXt chunk", async () => {
		const { entries } = await pngModule.inspect(load("xmp.png"));
		const author = entries.find((e) => e.key === "author.name");
		expect(author?.value).toBe("SENTINEL_XMP_CREATOR");
		expect(author?.risk?.code).toBe("AUTHOR_IDENTITY");
	});

	it("surfaces ImageMagick 'Raw profile type exif' as a privacy leak", async () => {
		const { entries } = await pngModule.inspect(load("imagemagick-exif.png"));
		const raw = entries.find((e) => e.key === "rawprofile.exif");
		expect(raw).toBeDefined();
		expect(raw?.category).toBe("privacy");
		expect(raw?.risk?.code).toBe("RAW_PROFILE_EXIF");
	});

	it("maps tIME to privacy and iCCP to rendering on the everything fixture", async () => {
		const { entries } = await pngModule.inspect(load("everything.png"));
		const cats = new Map(entries.map((e) => [e.key, e.category]));
		expect(cats.get("timestamp.modified")).toBe("privacy");
		expect(cats.get("icc")).toBe("rendering");
		// GPS, author, software all present too.
		expect(cats.get("gps.position")).toBe("privacy");
		expect(cats.get("author.name")).toBe("privacy");
	});

	it("reports no entries for a bare IHDR+IDAT+IEND image", async () => {
		const { entries } = await pngModule.inspect(load("clean.png"));
		expect(entries).toHaveLength(0);
	});

	it("emits entries that pass the report zod schema", async () => {
		const { entries } = await pngModule.inspect(load("everything.png"));
		for (const entry of entries) {
			expect(() => EntrySchema.parse(entry)).not.toThrow();
		}
	});
});

describe("strip", () => {
	const CASES: Array<{ file: string; sentinels: string[] }> = [
		{
			file: "text-fields.png",
			sentinels: [
				"SENTINEL_ARTIST_PNG",
				"SENTINEL_SOFTWARE_PNG",
				"SENTINEL_COMMENT_PNG",
			],
		},
		{ file: "xmp.png", sentinels: ["SENTINEL_XMP_CREATOR"] },
		{ file: "exif-gps.png", sentinels: ["SENTINEL_EXIF_ARTIST_PNG"] },
		{
			file: "everything.png",
			sentinels: [
				"SENTINEL_EVERY_AUTHOR",
				"SENTINEL_EVERY_SW",
				"SENTINEL_EVERY_XMP",
			],
		},
	];

	for (const { file, sentinels } of CASES) {
		it(`erases sentinel strings from ${file}`, async () => {
			const src = load(file);
			// Precondition: at least one sentinel really is in the source.
			expect(sentinels.some((s) => bufferContains(src, s))).toBe(true);

			const out = await stripBytes(src);
			for (const s of sentinels) {
				expect(bufferContains(out, s)).toBe(false);
			}
			// Output is still a valid PNG with IHDR + IDAT intact.
			const chunks = parsePng(out).chunks.map((c) => c.type);
			expect(chunks[0]).toBe("IHDR");
			expect(chunks).toContain("IDAT");
			expect(chunks).toContain("IEND");
		});
	}

	it("removes the ImageMagick 'Raw profile type exif' tEXt chunk", async () => {
		const src = load("imagemagick-exif.png");
		// The chunk keyword really is present in the source.
		expect(bufferContains(src, "Raw profile type exif")).toBe(true);
		expect(parsePng(src).chunks.some((c) => c.type === "tEXt")).toBe(true);

		const out = await stripBytes(src);
		// Both the keyword marker and the hex-encoded EXIF payload are gone.
		expect(bufferContains(out, "Raw profile type exif")).toBe(false);
		expect(parsePng(out).chunks.some((c) => c.type === "tEXt")).toBe(false);
	});

	it("keeps the tRNS chunk (transparency is a visible edit, not metadata)", async () => {
		const src = load("trans.png");
		expect(parsePng(src).chunks.some((c) => c.type === "tRNS")).toBe(true);

		const out = await stripBytes(src);
		expect(parsePng(out).chunks.some((c) => c.type === "tRNS")).toBe(true);
		// The Author tEXt is gone though.
		expect(bufferContains(out, "SENTINEL_TRANS_AUTHOR")).toBe(false);
	});

	it("retains the iCCP profile as rendering and removes privacy entries", async () => {
		const result = await pngModule.strip(load("everything.png"), RESOLVED);
		expect(result.retained.some((e) => e.key === "icc")).toBe(true);
		expect(result.retained.every((e) => e.retainReason === "rendering")).toBe(
			true,
		);
		expect(result.removed.some((e) => e.category === "privacy")).toBe(true);
		expect(result.removed.every((e) => e.category === "privacy")).toBe(true);
		expect(parsePng(result.bytes).chunks.some((c) => c.type === "iCCP")).toBe(
			true,
		);
	});

	it("copies kept chunks byte-identically (CRC preserved, no recompute)", async () => {
		const src = load("everything.png");
		const out = await stripBytes(src);
		const srcIccp = parsePng(src).chunks.find((c) => c.type === "iCCP");
		const outIccp = parsePng(out).chunks.find((c) => c.type === "iCCP");
		expect(srcIccp).toBeDefined();
		expect(outIccp).toBeDefined();
		const a = src.subarray(
			(srcIccp as { start: number }).start,
			(srcIccp as { end: number }).end,
		);
		const b = out.subarray(
			(outIccp as { start: number }).start,
			(outIccp as { end: number }).end,
		);
		expect(Array.from(b)).toEqual(Array.from(a));
	});

	it("drops tEXt/zTXt/iTXt/eXIf/tIME on the everything fixture", async () => {
		const out = await stripBytes(load("everything.png"));
		const types = new Set(parsePng(out).chunks.map((c) => c.type));
		for (const dropped of ["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]) {
			expect(types.has(dropped)).toBe(false);
		}
	});
});

describe("verify", () => {
	it("passes on cleaned output and fails on the dirty original", async () => {
		const src = load("everything.png");
		const dirty = await pngModule.verify(src);
		expect(dirty.verified).toBe(false);
		expect(dirty.leftovers.length).toBeGreaterThan(0);

		const cleaned = await stripBytes(src);
		const ok = await pngModule.verify(cleaned);
		expect(ok.verified).toBe(true);
		expect(ok.leftovers).toHaveLength(0);
	});
});

/**
 * Independent oracle: ExifTool (not our reader) must see nothing but structural
 * PNG fields on the CLEANED bytes. Anything privacy-bearing that survives is a
 * leak the internal verify might share a blind spot on.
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
const HAS_EXIFTOOL = EXIFTOOL_CANDIDATES.some((c) => existsSync(c));

describe.skipIf(!HAS_EXIFTOOL)("ExifTool oracle", () => {
	const EXIFTOOL = resolveBinary("exiftool", EXIFTOOL_CANDIDATES);
	let tmpFile: string | undefined;

	afterEach(() => {
		if (tmpFile) {
			rmSync(tmpFile, { force: true });
			tmpFile = undefined;
		}
	});

	/** Groups/keys that legitimately survive a strip. Everything else = leak. */
	function isAllowed(key: string): boolean {
		if (key === "SourceFile") return true;
		if (key.startsWith("ExifTool:")) return true;
		if (key.startsWith("File:")) return true; // structural/filesystem
		if (key.startsWith("Composite:")) {
			// Derived geometry only; a Composite:GPS* would signal a real leak.
			return (
				key.startsWith("Composite:Image") || key === "Composite:Megapixels"
			);
		}
		if (key.startsWith("ICC_Profile:")) return true; // kept iCCP
		if (key.startsWith("PNG:")) {
			// Structural PNG fields are fine; text keywords and profile pointers are
			// not — but ICC_Profile / ProfileName / Palette come from kept chunks.
			const bad = new Set([
				"PNG:Author",
				"PNG:Comment",
				"PNG:Software",
				"PNG:Copyright",
				"PNG:Description",
				"PNG:Artist",
				"PNG:CreationTime",
				"PNG:ModifyDate",
				"PNG:Datecreate",
				"PNG:Datemodify",
				"PNG:Datetimestamp",
			]);
			return !bad.has(key);
		}
		return false;
	}

	for (const file of [
		"everything.png",
		"text-fields.png",
		"exif-gps.png",
		"xmp.png",
		"imagemagick-exif.png",
		"trans.png",
	]) {
		it(`leaves only structural fields in cleaned ${file}`, async () => {
			const out = await stripBytes(load(file));
			tmpFile = join(tmpdir(), `png-oracle-${Date.now()}-${file}`);
			writeFileSync(tmpFile, out);

			const json = execFileSync(EXIFTOOL, ["-json", "-G", "-struct", tmpFile], {
				encoding: "utf8",
			});
			const parsed = JSON.parse(json) as Array<Record<string, unknown>>;
			const record = parsed[0] ?? {};

			const leaks = Object.keys(record).filter((k) => !isAllowed(k));
			expect(
				leaks,
				`unexpected metadata survived: ${leaks.join(", ")}`,
			).toEqual([]);
		});
	}
});

describe("malformed input", () => {
	it("detect returns false for non-PNG garbage", () => {
		expect(pngModule.detect(load("malformed/garbage.bin"))).toBe(false);
	});

	it("parsePng throws INVALID_STRUCTURE on non-PNG bytes", () => {
		const garbage = load("malformed/garbage.bin");
		expect(() => parsePng(garbage)).toThrowError(CoreError);
		try {
			parsePng(garbage);
		} catch (e) {
			expect((e as CoreError).code).toBe("INVALID_STRUCTURE");
		}
	});

	it("parsePng throws TRUNCATED_SEGMENT on a chunk running past EOF", () => {
		const truncated = load("malformed/truncated.png");
		expect(() => parsePng(truncated)).toThrowError(CoreError);
		try {
			parsePng(truncated);
		} catch (e) {
			expect((e as CoreError).code).toBe("TRUNCATED_SEGMENT");
		}
	});
});
