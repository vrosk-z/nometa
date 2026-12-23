import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CoreError } from "../src/errors.js";
import { buildTiff } from "../src/exif-writer.js";
import { clean, edit, inspect } from "../src/index.js";
import { CleanReceiptSchema, MetadataReportSchema } from "../src/report.js";
import { buildChunk, parseWebp } from "../src/webp/chunks.js";

/**
 * WebP chunk-accounting hardening regressions: unknown chunks are reported
 * and removed, C2PA/JUMBF provenance chunks honor removeC2pa like JPEG, and
 * malformed image/header errors stay typed CoreErrors.
 */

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

function bufferContains(haystack: Uint8Array, needle: string): boolean {
	const n = latin1(needle);
	if (n.length === 0) return true;
	outer: for (let i = 0; i + n.length <= haystack.length; i += 1) {
		for (let j = 0; j < n.length; j += 1) {
			if (haystack[i + j] !== n[j]) continue outer;
		}
		return true;
	}
	return false;
}

const CLEAN_WEBP = new Uint8Array(
	readFileSync(new URL("./fixtures/webp/clean.webp", import.meta.url)),
);

function primaryVp8Chunk(): Uint8Array {
	const chunk = parseWebp(CLEAN_WEBP).chunks.find((c) => c.fourcc === "VP8 ");
	if (!chunk) {
		throw new Error("clean.webp has no VP8 chunk");
	}
	return Uint8Array.from(CLEAN_WEBP.subarray(chunk.start, chunk.end));
}

function buildWebp(chunks: Uint8Array[]): Uint8Array {
	const body = concat(chunks);
	const header = new Uint8Array(12);
	header.set(latin1("RIFF"), 0);
	new DataView(header.buffer).setUint32(4, body.length + 4, true);
	header.set(latin1("WEBP"), 8);
	return concat([header, body]);
}

function baseWebp(extraChunks: Uint8Array[]): Uint8Array {
	return buildWebp([primaryVp8Chunk(), ...extraChunks]);
}

function c2paPayload(sentinel: string): Uint8Array {
	const body = concat([latin1("jumb"), latin1(sentinel)]);
	const out = new Uint8Array(4 + body.length);
	new DataView(out.buffer).setUint32(0, out.length, false);
	out.set(body, 4);
	return out;
}

async function expectCoreError(action: () => Promise<unknown>): Promise<void> {
	let caught: unknown;
	try {
		await action();
	} catch (err) {
		caught = err;
	}
	expect(caught).toBeInstanceOf(CoreError);
	expect((caught as CoreError).code).toBe("INVALID_STRUCTURE");
}

describe("WebP unknown chunks", () => {
	it("reports each unknown FourCC chunk and removes it with a receipt", async () => {
		const first = "UNKNOWN_SENTINEL_ONE";
		const second = "UNKNOWN_SENTINEL_TWO";
		const src = baseWebp([
			buildChunk("JUNK", latin1(first)),
			buildChunk("JUNK", latin1(second)),
		]);

		const report = await inspect(src);
		expect(() => MetadataReportSchema.parse(report)).not.toThrow();
		const unknown = report.entries.filter(
			(entry) => entry.key === "chunk.unknown",
		);
		expect(unknown).toHaveLength(2);
		expect(new Set(unknown.map((entry) => entry.id)).size).toBe(2);
		expect(unknown.every((entry) => entry.category === "unknown")).toBe(true);
		expect(unknown.map((entry) => entry.label)).toEqual([
			"Unknown WebP chunk (JUNK)",
			"Unknown WebP chunk (JUNK)",
		]);
		expect(unknown.map((entry) => entry.value)).toEqual([
			`present (${first.length} bytes)`,
			`present (${second.length} bytes)`,
		]);

		const { bytes, receipt } = await clean(src);
		expect(receipt.verified).toBe(true);
		expect(() => CleanReceiptSchema.parse(receipt)).not.toThrow();
		expect(
			receipt.removed.filter((entry) => entry.key === "chunk.unknown"),
		).toHaveLength(2);
		expect(bufferContains(bytes, first)).toBe(false);
		expect(bufferContains(bytes, second)).toBe(false);
		expect(
			parseWebp(bytes).chunks.some((chunk) => chunk.fourcc === "JUNK"),
		).toBe(false);
		const outVp8 = parseWebp(bytes).chunks.find(
			(chunk) => chunk.fourcc === "VP8 ",
		);
		if (!outVp8) {
			throw new Error("cleaned WebP lost its VP8 chunk");
		}
		expect(Array.from(bytes.subarray(outVp8.start, outVp8.end))).toEqual(
			Array.from(primaryVp8Chunk()),
		);
		expect((await inspect(bytes)).entries).toHaveLength(0);
	});
});

describe("WebP C2PA provenance chunks", () => {
	it("keeps C2PA by default with provenance-kept and C2PA_KEPT warning", async () => {
		const payload = c2paPayload("C2PA_SENTINEL_KEEP");
		const src = baseWebp([buildChunk("C2PA", payload)]);

		const report = await inspect(src);
		expect(() => MetadataReportSchema.parse(report)).not.toThrow();
		const c2pa = report.entries.find((entry) => entry.key === "c2pa");
		expect(c2pa).toBeDefined();
		expect(c2pa?.category).toBe("provenance");
		expect(c2pa?.label).toBe("Content credentials (C2PA)");
		expect(c2pa?.value).toBe(`present (${payload.length} bytes)`);
		expect(report.entries.some((entry) => entry.key === "chunk.unknown")).toBe(
			false,
		);

		const { bytes, receipt } = await clean(src);
		expect(receipt.verified).toBe(true);
		expect(() => CleanReceiptSchema.parse(receipt)).not.toThrow();
		const retained = receipt.retained.find((entry) => entry.key === "c2pa");
		expect(retained?.retainReason).toBe("provenance-kept");
		expect(receipt.warnings).toContain("C2PA_KEPT");
		expect(receipt.removed.some((entry) => entry.key === "c2pa")).toBe(false);
		expect(bufferContains(bytes, "C2PA_SENTINEL_KEEP")).toBe(true);
		expect(
			parseWebp(bytes).chunks.some((chunk) => chunk.fourcc === "C2PA"),
		).toBe(true);

		const after = await inspect(bytes);
		expect(after.entries.find((entry) => entry.key === "c2pa")?.category).toBe(
			"provenance",
		);
		expect(
			after.entries.filter((entry) => entry.category === "privacy"),
		).toHaveLength(0);
	});

	it("removes C2PA when removeC2pa is true and reports it removed", async () => {
		const src = baseWebp([
			buildChunk("C2PA", c2paPayload("C2PA_SENTINEL_REMOVE")),
		]);
		const { bytes, receipt } = await clean(src, { removeC2pa: true });
		expect(receipt.verified).toBe(true);
		expect(receipt.removed.some((entry) => entry.key === "c2pa")).toBe(true);
		expect(receipt.retained.some((entry) => entry.key === "c2pa")).toBe(false);
		expect(receipt.warnings).not.toContain("C2PA_KEPT");
		expect(bufferContains(bytes, "C2PA_SENTINEL_REMOVE")).toBe(false);
		expect(
			parseWebp(bytes).chunks.some((chunk) => chunk.fourcc === "C2PA"),
		).toBe(false);
		const after = await inspect(bytes);
		expect(after.entries.some((entry) => entry.key === "c2pa")).toBe(false);
	});

	it("recognizes JUMBF-box payloads under another FourCC as provenance", async () => {
		const payload = concat([
			Uint8Array.of(0, 0, 0, 16),
			latin1("jumb"),
			latin1("JUMBF_MARKER_SENTINEL"),
		]);
		const src = baseWebp([buildChunk("JUNK", payload)]);
		const report = await inspect(src);
		expect(report.entries.some((entry) => entry.key === "c2pa")).toBe(true);
		expect(report.entries.some((entry) => entry.key === "chunk.unknown")).toBe(
			false,
		);

		const kept = await clean(src);
		expect(kept.receipt.verified).toBe(true);
		expect(kept.receipt.warnings).toContain("C2PA_KEPT");
		expect(bufferContains(kept.bytes, "JUMBF_MARKER_SENTINEL")).toBe(true);

		const removed = await clean(src, { removeC2pa: true });
		expect(removed.receipt.verified).toBe(true);
		expect(bufferContains(removed.bytes, "JUMBF_MARKER_SENTINEL")).toBe(false);
	});
});

describe("WebP error wrapping and decoder compatibility", () => {
	it("wraps a malformed VP8 header used for VP8X creation as CoreError", async () => {
		const shortVp8 = buildChunk("VP8 ", new Uint8Array(5));
		const exif = buildChunk("EXIF", buildTiff({}, 6));
		const src = buildWebp([shortVp8, exif]);
		await expectCoreError(() =>
			edit(src, [{ key: "author.name", value: "EDITED_SHORT_VP8" }]),
		);
		await expectCoreError(() => clean(src));
	});

	const IDENTIFY_CANDIDATES = ["/usr/bin/identify", "/usr/local/bin/identify"];
	const IDENTIFY = IDENTIFY_CANDIDATES.find((candidate) =>
		existsSync(candidate),
	);
	const tempFiles: string[] = [];

	afterEach(() => {
		while (tempFiles.length > 0) {
			const path = tempFiles.pop();
			if (path) {
				rmSync(path, { force: true });
			}
		}
	});

	it.skipIf(!IDENTIFY)(
		"cleaned WebP with dropped unknown chunk and kept C2PA still decodes",
		async () => {
			if (!IDENTIFY) {
				throw new Error("identify binary missing despite skipIf");
			}
			const withUnknown = await clean(
				baseWebp([buildChunk("JUNK", latin1("JUNK_SENTINEL"))]),
			);
			const withC2pa = await clean(
				baseWebp([buildChunk("C2PA", c2paPayload("C2PA_SENTINEL_DECODE"))]),
			);
			for (const [label, bytes] of [
				["unknown", withUnknown.bytes],
				["c2pa", withC2pa.bytes],
			] as const) {
				const path = join(
					tmpdir(),
					`nometa-webp-decode-${process.pid}-${label}-${Math.random()}.webp`,
				);
				tempFiles.push(path);
				writeFileSync(path, bytes);
				const out = execFileSync(IDENTIFY, [path], {
					encoding: "utf8",
				});
				expect(out, `${label} cleaned WebP should decode`).toMatch(
					/WEBP 64x64/,
				);
			}
		},
	);
});
