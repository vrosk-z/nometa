import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CoreError } from "../src/errors.js";
import { pdfModule } from "../src/pdf/index.js";
import {
	CleanOptionsSchema,
	type ResolvedCleanOptions,
} from "../src/report.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/pdf/", import.meta.url));

const SENTINELS = {
	author: "SENTINEL_AUTHOR_PDF",
	title: "SENTINEL_TITLE",
	subject: "SENTINEL_SUBJECT",
	keyword: "SENTINEL_KEYWORD",
	creator: "SENTINEL_CREATOR_APP",
	producer: "SENTINEL_PRODUCER",
	xmp: "SENTINEL_XMP_PDF",
	xmpTitle: "SENTINEL_XMP_TITLE",
};

/** Resolve a CLI binary: known locations first, then PATH. */
function findBinary(name: string, candidates: string[]): string | undefined {
	for (const c of candidates) {
		if (existsSync(c)) {
			return c;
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

const EXIFTOOL = findBinary("exiftool", [
	"/usr/bin/vendor_perl/exiftool",
	"/usr/bin/exiftool",
]);
const QPDF = findBinary("qpdf", ["/usr/bin/qpdf", "/usr/local/bin/qpdf"]);
const HAS_EXIFTOOL = EXIFTOOL !== undefined;
const HAS_QPDF = QPDF !== undefined;

if (!HAS_EXIFTOOL) {
	console.warn("[oracle] exiftool not found — skipping PDF ExifTool checks");
}
if (!HAS_QPDF) {
	console.warn("[oracle] qpdf not found — skipping PDF qpdf page-count checks");
}

function fixture(name: string): Uint8Array {
	return new Uint8Array(readFileSync(join(FIXTURES, name)));
}

function resolveOptions(
	partial: Partial<ResolvedCleanOptions> = {},
): ResolvedCleanOptions {
	return CleanOptionsSchema.parse(partial);
}

/** Contiguous ASCII search over raw bytes. */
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

/**
 * pdf-lib stores Info-dictionary strings as UTF-16BE hex (`<FEFF0053...>`), so a
 * plain ASCII search never finds them. XMP text, by contrast, is literal ASCII.
 * A sentinel is "present" if either encoding appears; "gone" means neither does.
 */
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

let tmpDir: string | undefined;

function writeTmp(bytes: Uint8Array, name = "cleaned.pdf"): string {
	if (!tmpDir) {
		tmpDir = mkdtempSync(join(tmpdir(), "maralys-pdf-"));
	}
	const p = join(tmpDir, name);
	writeFileSync(p, bytes);
	return p;
}

/** Independent oracle (a): exiftool -json -G on a file. */
function exiftoolJson(path: string): Record<string, unknown> {
	if (!EXIFTOOL) {
		throw new Error("exiftool binary is not available");
	}
	const out = execFileSync(EXIFTOOL, ["-json", "-G", path], {
		encoding: "utf8",
	});
	const parsed = JSON.parse(out) as Record<string, unknown>[];
	return parsed[0] ?? {};
}

/** Independent oracle (b): qpdf --show-npages. */
function qpdfNpages(path: string): number {
	if (!QPDF) {
		throw new Error("qpdf binary is not available");
	}
	const out = execFileSync(QPDF, ["--show-npages", path], { encoding: "utf8" });
	return Number.parseInt(out.trim(), 10);
}

/**
 * Assert the exiftool view of cleaned bytes carries no privacy metadata: only
 * structural PDF:* keys (PDFVersion, PageCount, Linearized), File:*, ExifTool:*
 * and SourceFile are permitted. Any Author/Creator/Title/Subject/Keywords, a
 * non-empty Producer, or any XMP:* identity is a leak.
 */
function assertExiftoolClean(path: string): void {
	const meta = exiftoolJson(path);
	const allowedPdf = new Set([
		"PDF:PDFVersion",
		"PDF:PageCount",
		"PDF:Linearized",
	]);
	for (const [key, value] of Object.entries(meta)) {
		if (
			key === "SourceFile" ||
			key.startsWith("File:") ||
			key.startsWith("ExifTool:")
		) {
			continue;
		}
		if (key.startsWith("PDF:")) {
			expect(
				allowedPdf.has(key),
				`unexpected PDF metadata ${key}=${value}`,
			).toBe(true);
			continue;
		}
		if (key.startsWith("XMP:") || key.startsWith("XMP-")) {
			expect.fail(`residual XMP metadata ${key}=${value}`);
		}
		// Any other group (IPTC, etc.) should not appear on a cleaned PDF.
		expect.fail(`unexpected metadata group ${key}=${value}`);
	}
}

afterEach(() => {
	if (tmpDir) {
		rmSync(tmpDir, { recursive: true, force: true });
		tmpDir = undefined;
	}
});

describe("pdf detect", () => {
	it("recognizes the %PDF- signature", () => {
		expect(pdfModule.detect(fixture("info-only.pdf"))).toBe(true);
	});

	it("rejects non-PDF bytes without throwing", () => {
		expect(pdfModule.detect(fixture("malformed/garbage.bin"))).toBe(false);
		expect(pdfModule.detect(new Uint8Array([0xff, 0xd8, 0xff]))).toBe(false);
		expect(pdfModule.detect(new Uint8Array())).toBe(false);
	});
});

describe("pdf inspect", () => {
	it("surfaces every Info-dictionary sentinel", async () => {
		const { entries } = await pdfModule.inspect(fixture("info-only.pdf"));
		const byKey = new Map(entries.map((e) => [e.id, e]));
		expect(byKey.get("author.name")?.value).toBe(SENTINELS.author);
		expect(byKey.get("author.name")?.risk?.code).toBe("AUTHOR_IDENTITY");
		expect(byKey.get("title")?.value).toBe(SENTINELS.title);
		expect(byKey.get("subject")?.value).toBe(SENTINELS.subject);
		expect(byKey.get("keywords")?.value).toContain(SENTINELS.keyword);
		expect(byKey.get("software.creator")?.value).toBe(SENTINELS.creator);
		expect(byKey.get("software.producer")?.value).toBe(SENTINELS.producer);
		expect(byKey.has("timestamp.creation")).toBe(true);
		expect(byKey.has("timestamp.modification")).toBe(true);
	});

	it("detects and parses the XMP packet", async () => {
		const { entries } = await pdfModule.inspect(fixture("xmp.pdf"));
		const xmp = entries.find((e) => e.key === "xmp");
		expect(xmp?.category).toBe("privacy");
		const xmpAuthor = entries.find((e) => e.id === "author.xmp");
		expect(xmpAuthor?.value).toBe(SENTINELS.xmp);
		expect(xmpAuthor?.risk?.code).toBe("AUTHOR_IDENTITY");
		const xmpTitle = entries.find((e) => e.id === "title.xmp");
		expect(xmpTitle?.value).toBe(SENTINELS.xmpTitle);
	});

	it("surfaces both Info and XMP on a multi-page document", async () => {
		const { entries } = await pdfModule.inspect(fixture("everything.pdf"));
		expect(entries.find((e) => e.id === "author.name")?.value).toBe(
			SENTINELS.author,
		);
		expect(entries.find((e) => e.id === "author.xmp")?.value).toBe(
			SENTINELS.xmp,
		);
	});

	it("reports a digital signature as provenance", async () => {
		const { entries } = await pdfModule.inspect(fixture("signed.pdf"));
		const sig = entries.find((e) => e.key === "signature");
		expect(sig?.category).toBe("provenance");
	});

	it("finds no privacy metadata in a clean PDF", async () => {
		const { entries } = await pdfModule.inspect(fixture("clean.pdf"));
		expect(entries.filter((e) => e.category === "privacy")).toHaveLength(0);
	});

	it("throws CoreError ENCRYPTED for an encrypted PDF", async () => {
		await expect(pdfModule.inspect(fixture("encrypted.pdf"))).rejects.toThrow(
			CoreError,
		);
		try {
			await pdfModule.inspect(fixture("encrypted.pdf"));
			expect.unreachable("should have thrown");
		} catch (e) {
			expect((e as CoreError).code).toBe("ENCRYPTED");
		}
	});

	it("throws CoreError for a truncated PDF", async () => {
		await expect(
			pdfModule.inspect(fixture("malformed/truncated.pdf")),
		).rejects.toThrow(CoreError);
	});
});

describe("pdf strip", () => {
	it("erases every Info sentinel", async () => {
		const input = fixture("info-only.pdf");
		expect(pdfContainsSentinel(input, SENTINELS.author)).toBe(true);

		const result = await pdfModule.strip(input, resolveOptions());

		for (const s of [
			SENTINELS.author,
			SENTINELS.title,
			SENTINELS.subject,
			SENTINELS.keyword,
			SENTINELS.creator,
			SENTINELS.producer,
		]) {
			expect(
				pdfContainsSentinel(result.bytes, s),
				`sentinel ${s} still present`,
			).toBe(false);
		}
		// pdf-lib must not re-inject its own Producer.
		expect(bufferContains(result.bytes, "pdf-lib")).toBe(false);

		const verify = await pdfModule.verify(result.bytes);
		expect(verify.verified).toBe(true);
		expect(verify.leftovers).toHaveLength(0);
		expect(result.removed.some((e) => e.id === "author.name")).toBe(true);
	});

	it("removes the XMP packet entirely", async () => {
		const input = fixture("xmp.pdf");
		expect(bufferContains(input, SENTINELS.xmp)).toBe(true);

		const result = await pdfModule.strip(input, resolveOptions());
		expect(bufferContains(result.bytes, SENTINELS.xmp)).toBe(false);
		expect(bufferContains(result.bytes, SENTINELS.xmpTitle)).toBe(false);
		expect(bufferContains(result.bytes, "xpacket")).toBe(false);

		const verify = await pdfModule.verify(result.bytes);
		expect(verify.verified).toBe(true);
	});

	it("cleans Info + XMP on a multi-page PDF", async () => {
		const input = fixture("everything.pdf");
		const result = await pdfModule.strip(input, resolveOptions());
		for (const s of [SENTINELS.author, SENTINELS.xmp, SENTINELS.producer]) {
			expect(pdfContainsSentinel(result.bytes, s)).toBe(false);
		}

		const verify = await pdfModule.verify(result.bytes);
		expect(verify.verified).toBe(true);
	});

	it("warns that signatures are invalidated", async () => {
		const result = await pdfModule.strip(
			fixture("signed.pdf"),
			resolveOptions(),
		);
		expect(result.warnings).toContain("SIGNATURES_INVALIDATED");
		expect(pdfContainsSentinel(result.bytes, SENTINELS.author)).toBe(false);
		// The signature object stays in the file (only invalidated), so the
		// receipt must list it as retained provenance, never as removed.
		const sigRetained = result.retained.find((e) => e.id === "signature");
		expect(sigRetained?.retainReason).toBe("provenance-kept");
		expect(result.removed.some((e) => e.id === "signature")).toBe(false);
	});

	it("warns that embedded images are not processed", async () => {
		const input = fixture("image.pdf");
		const result = await pdfModule.strip(input, resolveOptions());
		expect(result.warnings).toContain("EMBEDDED_IMAGES_NOT_PROCESSED");
		expect(pdfContainsSentinel(result.bytes, SENTINELS.author)).toBe(false);
	});

	it("retains timestamps when keepTimestamps is set", async () => {
		const input = fixture("info-only.pdf");
		const result = await pdfModule.strip(
			input,
			resolveOptions({ keepTimestamps: true }),
		);
		const kept = result.retained.filter((e) => e.key.startsWith("timestamp."));
		expect(kept.length).toBeGreaterThanOrEqual(1);
		expect(kept.every((e) => e.retainReason === "user-choice")).toBe(true);
		expect(pdfContainsSentinel(result.bytes, SENTINELS.author)).toBe(false);

		// keepTimestamps preserves dates -> they are not privacy leftovers here,
		// but the module still reports them as retained, not removed.
		expect(result.removed.some((e) => e.key.startsWith("timestamp."))).toBe(
			false,
		);
	});

	it("produces a still-valid PDF that reloads", async () => {
		const result = await pdfModule.strip(
			fixture("everything.pdf"),
			resolveOptions(),
		);
		expect(pdfModule.detect(result.bytes)).toBe(true);
		// Reloading through inspect must not throw.
		await expect(pdfModule.inspect(result.bytes)).resolves.toBeDefined();
	});
});

describe("pdf external oracles", () => {
	it.skipIf(!HAS_QPDF)(
		"qpdf confirms page counts are preserved on cleaned PDFs",
		async () => {
			for (const [name, expectedPages] of [
				["info-only.pdf", undefined],
				["everything.pdf", 3],
				["image.pdf", 1],
			] as const) {
				const input = fixture(name);
				const beforePages = qpdfNpages(writeTmp(input, `before-${name}`));
				if (expectedPages !== undefined) {
					expect(beforePages).toBe(expectedPages);
				}
				const result = await pdfModule.strip(input, resolveOptions());
				expect(qpdfNpages(writeTmp(result.bytes, `after-${name}`))).toBe(
					beforePages,
				);
			}
		},
	);

	it.skipIf(!HAS_EXIFTOOL)(
		"exiftool confirms cleaned PDFs carry no privacy metadata",
		async () => {
			for (const name of ["info-only.pdf", "xmp.pdf", "everything.pdf"]) {
				const result = await pdfModule.strip(fixture(name), resolveOptions());
				assertExiftoolClean(writeTmp(result.bytes, `clean-${name}`));
			}
		},
	);

	it.skipIf(!HAS_EXIFTOOL)(
		"exiftool confirms keepTimestamps preserves dates without author",
		async () => {
			const result = await pdfModule.strip(
				fixture("info-only.pdf"),
				resolveOptions({ keepTimestamps: true }),
			);
			const meta = exiftoolJson(writeTmp(result.bytes, "timestamps.pdf"));
			expect(meta["PDF:CreateDate"]).toBeDefined();
			expect(meta["PDF:Author"]).toBeUndefined();
		},
	);
});

describe("pdf verify", () => {
	it("passes on cleaned output and fails on the dirty original", async () => {
		const dirty = fixture("everything.pdf");
		const dirtyVerify = await pdfModule.verify(dirty);
		expect(dirtyVerify.verified).toBe(false);
		expect(dirtyVerify.leftovers.length).toBeGreaterThan(0);

		const { bytes } = await pdfModule.strip(dirty, resolveOptions());
		const ok = await pdfModule.verify(bytes);
		expect(ok.verified).toBe(true);
		expect(ok.leftovers).toHaveLength(0);
	});
});
