import { zlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { CoreError } from "../src/errors.js";
import { buildTiff } from "../src/exif-writer.js";
import { clean, edit, inspect } from "../src/index.js";
import {
	buildChunk,
	buildExifChunk,
	PNG_SIGNATURE,
	type PngChunk,
	parsePng,
} from "../src/png/chunks.js";
import { pngModule } from "../src/png/index.js";
import { CleanOptionsSchema, MetadataReportSchema } from "../src/report.js";

/**
 * PNG structural hardening regressions: CRC-32 validation, required final
 * empty IEND with no trailing bytes, validated clean/edit output, rendering
 * chunk preservation under CRC checks, and typed CoreError wrapping for
 * malformed compressed text and XMP payloads.
 */

const encoder = new TextEncoder();
const utf8 = (text: string): Uint8Array => encoder.encode(text);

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

function ihdrChunk(): Uint8Array {
	const ihdr = new Uint8Array(13);
	const dv = new DataView(ihdr.buffer);
	dv.setUint32(0, 1, false);
	dv.setUint32(4, 1, false);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 2; // RGB
	return buildChunk("IHDR", ihdr);
}

function idatChunk(): Uint8Array {
	return buildChunk("IDAT", zlibSync(Uint8Array.of(0, 0x40, 0x80, 0xc0)));
}

function iendChunk(): Uint8Array {
	return buildChunk("IEND", new Uint8Array(0));
}

function buildPng(
	chunks: Uint8Array[],
	options: { includeIend?: boolean; trailing?: Uint8Array } = {},
): Uint8Array {
	const parts: Uint8Array[] = [
		Uint8Array.from(PNG_SIGNATURE),
		ihdrChunk(),
		...chunks,
		idatChunk(),
	];
	if (options.includeIend !== false) {
		parts.push(iendChunk());
	}
	if (options.trailing) {
		parts.push(options.trailing);
	}
	return concat(parts);
}

function textChunk(keyword: string, value: string): Uint8Array {
	return buildChunk(
		"tEXt",
		concat([latin1(keyword), Uint8Array.of(0), latin1(value)]),
	);
}

function itxtChunk(keyword: string, value: string): Uint8Array {
	return buildChunk(
		"iTXt",
		concat([latin1(keyword), new Uint8Array(5), utf8(value)]),
	);
}

function iccpChunk(): Uint8Array {
	const profile = new Uint8Array(132);
	new DataView(profile.buffer).setUint32(0, profile.length, false);
	profile.set(latin1("acsp"), 36);
	return buildChunk(
		"iCCP",
		concat([latin1("icc"), Uint8Array.of(0, 0), zlibSync(profile)]),
	);
}

function requireChunk(bytes: Uint8Array, type: string): PngChunk {
	const chunk = parsePng(bytes).chunks.find((c) => c.type === type);
	if (!chunk) {
		throw new Error(`missing chunk ${type}`);
	}
	return chunk;
}

async function expectCoreError(
	action: () => Promise<unknown>,
	code: string,
	pattern?: RegExp,
): Promise<void> {
	let caught: unknown;
	try {
		await action();
	} catch (err) {
		caught = err;
	}
	expect(caught).toBeInstanceOf(CoreError);
	expect((caught as CoreError).code).toBe(code);
	if (pattern) {
		expect((caught as CoreError).message).toMatch(pattern);
	}
}

const RESOLVED = CleanOptionsSchema.parse({});

describe("PNG structural validation", () => {
	it("rejects a missing IEND, trailing bytes after IEND, and a non-empty IEND", async () => {
		const missing = buildPng([], { includeIend: false });
		await expectCoreError(
			async () => parsePng(missing),
			"INVALID_STRUCTURE",
			/IEND/,
		);
		await expectCoreError(() => inspect(missing), "INVALID_STRUCTURE", /IEND/);
		await expectCoreError(() => clean(missing), "INVALID_STRUCTURE", /IEND/);

		const trailing = buildPng([], { trailing: Uint8Array.of(1, 2, 3) });
		await expectCoreError(
			async () => parsePng(trailing),
			"INVALID_STRUCTURE",
			/trailing/,
		);
		await expectCoreError(
			() => clean(trailing),
			"INVALID_STRUCTURE",
			/trailing/,
		);

		const nonEmptyIend = concat([
			Uint8Array.from(PNG_SIGNATURE),
			ihdrChunk(),
			idatChunk(),
			buildChunk("IEND", Uint8Array.of(0)),
		]);
		await expectCoreError(
			async () => parsePng(nonEmptyIend),
			"INVALID_STRUCTURE",
			/IEND chunk at offset \d+ must be empty/,
		);
	});

	it("rejects a flipped CRC on IHDR, tEXt, eXIf, iCCP and IEND", async () => {
		const src = buildPng([
			textChunk("Author", "CRC_AUTHOR_SENTINEL"),
			buildExifChunk(buildTiff({ artist: "CRC_EXIF_AUTHOR" }, 6)),
			iccpChunk(),
		]);
		expect(() => parsePng(src)).not.toThrow();

		for (const type of ["IHDR", "tEXt", "eXIf", "iCCP", "IEND"]) {
			const chunk = requireChunk(src, type);
			const corrupt = Uint8Array.from(src);
			corrupt[chunk.end - 1] = (corrupt[chunk.end - 1] as number) ^ 0xff;
			await expectCoreError(
				async () => parsePng(corrupt),
				"INVALID_STRUCTURE",
				/CRC/,
			);
			await expectCoreError(() => inspect(corrupt), "INVALID_STRUCTURE", /CRC/);
			await expectCoreError(() => clean(corrupt), "INVALID_STRUCTURE", /CRC/);
		}

		// A corrupted payload byte is caught the same way.
		const text = requireChunk(src, "tEXt");
		const corruptData = Uint8Array.from(src);
		corruptData[text.dataStart] = (corruptData[text.dataStart] as number) ^ 1;
		await expectCoreError(
			async () => parsePng(corruptData),
			"INVALID_STRUCTURE",
			/CRC/,
		);
		await expectCoreError(
			() => edit(corruptData, [{ key: "author.name", value: "EDITED_AUTHOR" }]),
			"INVALID_STRUCTURE",
			/CRC/,
		);
	});

	it("clean and edit always emit CRC-valid PNGs ending in IEND", async () => {
		const src = buildPng([
			textChunk("Author", "VALIDATION_AUTHOR"),
			buildExifChunk(buildTiff({ artist: "EXIF_AUTHOR_VALIDATION" }, 6)),
		]);

		const cleaned = await clean(src);
		expect(cleaned.receipt.verified).toBe(true);
		expect(() => parsePng(cleaned.bytes)).not.toThrow();
		const cleanedChunks = parsePng(cleaned.bytes).chunks;
		expect(cleanedChunks[0]?.type).toBe("IHDR");
		expect(cleanedChunks.at(-1)?.type).toBe("IEND");
		const cleanedReport = await inspect(cleaned.bytes);
		expect(() => MetadataReportSchema.parse(cleanedReport)).not.toThrow();

		const edited = await edit(src, [
			{ key: "author.name", value: "EDITED_AUTHOR_VALIDATION" },
		]);
		expect(edited.receipt.verified).toBe(true);
		expect(() => parsePng(edited.bytes)).not.toThrow();
		expect(parsePng(edited.bytes).chunks.at(-1)?.type).toBe("IEND");
		const report = await inspect(edited.bytes);
		expect(() => MetadataReportSchema.parse(report)).not.toThrow();
		expect(
			report.entries.find((entry) => entry.key === "orientation")?.value,
		).toBe("right-top");
	});
});

describe("PNG rendering/animation chunks under CRC validation", () => {
	it("keeps APNG, HDR, ICC and tRNS chunks byte-identically while removing metadata", async () => {
		const keptChunks = [
			buildChunk("acTL", new Uint8Array(8)),
			buildChunk("fcTL", new Uint8Array(26)),
			buildChunk("fdAT", new Uint8Array(12)),
			buildChunk("cICP", Uint8Array.of(1, 13, 0, 1)),
			buildChunk("mDCv", new Uint8Array(24).fill(7)),
			buildChunk("cLLi", Uint8Array.of(0, 0, 0, 10, 0, 0, 0, 20)),
			buildChunk("sPLT", concat([latin1("palette"), Uint8Array.of(0, 8)])),
			buildChunk("tRNS", Uint8Array.of(0)),
			iccpChunk(),
		];
		const src = buildPng([
			...keptChunks,
			textChunk("Author", "HARDENING_AUTHOR_SENTINEL"),
		]);

		const { bytes, receipt } = await clean(src);
		expect(receipt.verified).toBe(true);
		expect(() => parsePng(bytes)).not.toThrow();
		const outTypes = parsePng(bytes).chunks.map((chunk) => chunk.type);
		for (const type of [
			"acTL",
			"fcTL",
			"fdAT",
			"cICP",
			"mDCv",
			"cLLi",
			"sPLT",
			"tRNS",
			"iCCP",
		]) {
			expect(outTypes).toContain(type);
		}
		expect(outTypes).not.toContain("tEXt");
		for (const type of [
			"acTL",
			"fcTL",
			"fdAT",
			"cICP",
			"mDCv",
			"cLLi",
			"sPLT",
			"tRNS",
			"iCCP",
		]) {
			const before = requireChunk(src, type);
			const after = requireChunk(bytes, type);
			expect(Array.from(bytes.subarray(after.start, after.end))).toEqual(
				Array.from(src.subarray(before.start, before.end)),
			);
		}
		expect(receipt.retained.some((entry) => entry.key === "icc")).toBe(true);
	});
});

describe("PNG raw parser error wrapping", () => {
	it("wraps malformed zTXt and compressed iTXt payloads as typed CoreErrors", async () => {
		const badZlib = Uint8Array.of(0xff, 0xff, 0xff);

		const badZtxt = buildPng([
			buildChunk(
				"zTXt",
				concat([latin1("Comment"), Uint8Array.of(0, 0), badZlib]),
			),
		]);
		await expectCoreError(
			() => inspect(badZtxt),
			"INVALID_STRUCTURE",
			/Malformed compressed zTXt/,
		);
		await expectCoreError(
			() => clean(badZtxt),
			"INVALID_STRUCTURE",
			/Malformed compressed zTXt/,
		);

		const badItxt = buildPng([
			buildChunk(
				"iTXt",
				concat([latin1("Comment"), Uint8Array.of(0, 1, 0, 0, 0), badZlib]),
			),
		]);
		await expectCoreError(
			() => inspect(badItxt),
			"INVALID_STRUCTURE",
			/Malformed compressed iTXt/,
		);
		await expectCoreError(
			() => clean(badItxt),
			"INVALID_STRUCTURE",
			/Malformed compressed iTXt/,
		);

		const unsupportedZtxt = buildPng([
			buildChunk(
				"zTXt",
				concat([latin1("Comment"), Uint8Array.of(0, 1), badZlib]),
			),
		]);
		await expectCoreError(
			() => inspect(unsupportedZtxt),
			"INVALID_STRUCTURE",
			/unsupported compression method/,
		);

		const badUtf8Itxt = buildPng([
			buildChunk(
				"iTXt",
				concat([
					latin1("Comment"),
					Uint8Array.of(0, 0, 0, 0, 0),
					Uint8Array.of(0xff, 0xfe, 0xff),
				]),
			),
		]);
		await expectCoreError(
			() => inspect(badUtf8Itxt),
			"INVALID_STRUCTURE",
			/Failed to decode PNG iTXt/,
		);
		await expectCoreError(
			() => clean(badUtf8Itxt),
			"INVALID_STRUCTURE",
			/Failed to decode PNG iTXt/,
		);
	});

	it("reports malformed XMP XML safely as a generic entry and cleans it", async () => {
		const src = buildPng([
			itxtChunk("XML:com.adobe.xmp", "<x:xmpmeta><broken"),
		]);
		const report = await inspect(src);
		expect(() => MetadataReportSchema.parse(report)).not.toThrow();
		const xmp = report.entries.find((entry) => entry.key === "xmp");
		expect(xmp?.category).toBe("privacy");
		expect(xmp?.risk?.code).toBe("XMP_METADATA");

		const { bytes, receipt } = await clean(src);
		expect(receipt.verified).toBe(true);
		expect(() => parsePng(bytes)).not.toThrow();
		expect(parsePng(bytes).chunks.some((chunk) => chunk.type === "iTXt")).toBe(
			false,
		);
	});

	it("pngModule.strip rejects invalid structure through typed CoreError", async () => {
		const missing = buildPng([], { includeIend: false });
		await expectCoreError(
			async () => pngModule.strip(missing, RESOLVED),
			"INVALID_STRUCTURE",
			/IEND/,
		);
	});
});
