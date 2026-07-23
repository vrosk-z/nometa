import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CoreError, clean, inspect } from "../src/index.js";
import { jpegModule } from "../src/jpeg/index.js";
import { parseJpeg } from "../src/jpeg/segments.js";
import { MetadataReportSchema } from "../src/report.js";
import { bufferContains, buildJpeg } from "./helpers/jpeg.js";

function fixture(rel: string): Uint8Array {
	return new Uint8Array(
		readFileSync(new URL(`./fixtures/${rel}`, import.meta.url)),
	);
}

const SENTINEL_ARTIST = "SENTINEL_ARTIST";
const SENTINEL_SOFTWARE = "SENTINEL_SOFTWARE";
const SENTINEL_SERIAL = "SENTINEL_SERIAL_12345";
const SENTINEL_COMMENT = "SENTINEL_COMMENT_NOTE";

function scanTail(bytes: Uint8Array): Uint8Array {
	const { scanStart, scanEnd } = parseJpeg(bytes);
	return bytes.subarray(scanStart, scanEnd);
}

describe("inspect", () => {
	it("surfaces GPS, device, author, timestamp and orientation entries", async () => {
		const jpeg = buildJpeg({
			exif: {
				make: "Canon",
				model: "EOS 5D",
				software: SENTINEL_SOFTWARE,
				artist: SENTINEL_ARTIST,
				serial: SENTINEL_SERIAL,
				dateTimeOriginal: "2020:01:02 03:04:05",
				orientation: 6,
				gps: { latDeg: [55, 45, 0], lonDeg: [49, 6, 0] },
			},
		});
		const report = await inspect(jpeg);

		const keys = report.entries.map((e) => e.key);
		expect(keys).toContain("gps.position");
		expect(keys).toContain("device.make");
		expect(keys).toContain("device.model");
		expect(keys).toContain("author.name");
		expect(keys).toContain("device.serial");
		expect(keys).toContain("timestamp.original");
		expect(keys).toContain("orientation");

		const gps = report.entries.find((e) => e.key === "gps.position");
		expect(gps?.risk?.code).toBe("GPS_EXACT_LOCATION");
		expect(gps?.risk?.params?.latitude).toBe("55.750000");
		expect(gps?.risk?.params?.longitude).toBe("49.100000");

		const orientation = report.entries.find((e) => e.key === "orientation");
		expect(orientation?.category).toBe("rendering");
	});

	it("validates against its own zod schema", async () => {
		const jpeg = buildJpeg({
			exif: { make: "Nikon", artist: SENTINEL_ARTIST, orientation: 1 },
			icc: true,
			comment: SENTINEL_COMMENT,
		});
		const report = await inspect(jpeg);
		expect(() => MetadataReportSchema.parse(report)).not.toThrow();
		expect(report.riskSummary.high).toBeGreaterThanOrEqual(1);
	});
});

describe("clean", () => {
	it("removes all privacy entries and erases sentinel strings from output", async () => {
		const jpeg = buildJpeg({
			exif: {
				make: "Canon",
				artist: SENTINEL_ARTIST,
				software: SENTINEL_SOFTWARE,
				serial: SENTINEL_SERIAL,
				dateTimeOriginal: "2021:06:07 08:09:10",
				orientation: 1,
				gps: { latDeg: [55, 45, 0], lonDeg: [49, 6, 0] },
			},
			comment: SENTINEL_COMMENT,
		});

		expect(bufferContains(jpeg, SENTINEL_ARTIST)).toBe(true);

		const { bytes, receipt } = await clean(jpeg);
		const report = await inspect(bytes);

		expect(report.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
		expect(receipt.verified).toBe(true);

		for (const sentinel of [
			SENTINEL_ARTIST,
			SENTINEL_SOFTWARE,
			SENTINEL_SERIAL,
			SENTINEL_COMMENT,
		]) {
			expect(bufferContains(bytes, sentinel)).toBe(false);
		}
	});

	it("keeps the SOS-to-EOI scan bytes byte-identical", async () => {
		const scan = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0xff, 0x7f]);
		const jpeg = buildJpeg({
			exif: {
				artist: SENTINEL_ARTIST,
				gps: { latDeg: [1, 2, 3], lonDeg: [4, 5, 6] },
			},
			scan,
		});
		const before = scanTail(jpeg);
		const { bytes } = await clean(jpeg);
		const after = scanTail(bytes);
		expect(Array.from(after)).toEqual(Array.from(before));
	});

	it("writes a minimal orientation stub and reports it as retained/rendering", async () => {
		const jpeg = buildJpeg({
			exif: { artist: SENTINEL_ARTIST, orientation: 6 },
		});
		const before = await inspect(jpeg);
		const beforeOrientation = before.entries.find(
			(e) => e.key === "orientation",
		)?.value;

		const { bytes, receipt } = await clean(jpeg);

		const report = await inspect(bytes);
		const orientation = report.entries.find((e) => e.key === "orientation");
		expect(orientation).toBeDefined();
		expect(orientation?.category).toBe("rendering");
		// ExifReader reads the same orientation back out of the minimal stub.
		expect(orientation?.value).toBe(beforeOrientation);

		const retained = receipt.retained.find((e) => e.key === "orientation");
		expect(retained?.retainReason).toBe("rendering");

		// No privacy leftovers despite re-adding an EXIF block.
		expect(report.entries.filter((e) => e.category === "privacy")).toHaveLength(
			0,
		);
	});

	it("does not add an orientation stub when orientation is default (1)", async () => {
		const jpeg = buildJpeg({
			exif: { artist: SENTINEL_ARTIST, orientation: 1 },
		});
		const { bytes } = await clean(jpeg);
		const report = await inspect(bytes);
		expect(report.entries.some((e) => e.key === "orientation")).toBe(false);
	});

	it("preserves an ICC APP2 profile byte-identically", async () => {
		const jpeg = buildJpeg({ exif: { artist: SENTINEL_ARTIST }, icc: true });

		const srcStruct = parseJpeg(jpeg);
		const srcIcc = srcStruct.segments.find((s) => s.marker === 0xe2);
		expect(srcIcc).toBeDefined();
		const srcIccBytes = jpeg.subarray(
			(srcIcc as { start: number }).start,
			(srcIcc as { end: number }).end,
		);

		const { bytes, receipt } = await clean(jpeg);
		const outStruct = parseJpeg(bytes);
		const outIcc = outStruct.segments.find((s) => s.marker === 0xe2);
		expect(outIcc).toBeDefined();
		const outIccBytes = bytes.subarray(
			(outIcc as { start: number }).start,
			(outIcc as { end: number }).end,
		);

		expect(Array.from(outIccBytes)).toEqual(Array.from(srcIccBytes));
		expect(receipt.retained.some((e) => e.key === "icc")).toBe(true);
	});

	it("removes COM and unknown APPn and discloses them in the receipt", async () => {
		const jpeg = buildJpeg({
			exif: { artist: SENTINEL_ARTIST },
			comment: SENTINEL_COMMENT,
			unknownApp: { marker: 0xe5, payload: "CUSTOMDATA_XYZ" },
		});

		const beforeReport = await inspect(jpeg);
		expect(beforeReport.entries.some((e) => e.key === "segment.unknown")).toBe(
			true,
		);
		expect(beforeReport.entries.some((e) => e.key === "comment")).toBe(true);

		const { bytes, receipt } = await clean(jpeg);
		expect(bufferContains(bytes, "CUSTOMDATA_XYZ")).toBe(false);
		expect(bufferContains(bytes, SENTINEL_COMMENT)).toBe(false);

		expect(receipt.removed.some((e) => e.key === "segment.unknown")).toBe(true);
		expect(receipt.removed.some((e) => e.key === "comment")).toBe(true);

		const outStruct = parseJpeg(bytes);
		expect(outStruct.segments.some((s) => s.marker === 0xe5)).toBe(false);
		expect(outStruct.segments.some((s) => s.marker === 0xfe)).toBe(false);
	});

	it("keeps C2PA (APP11 JUMBF) by default and removes it on request", async () => {
		// APP11 JUMBF payload starts with "JP".
		const jpeg = buildJpeg({
			exif: { artist: SENTINEL_ARTIST },
			unknownApp: { marker: 0xeb, payload: "JP_C2PA_PROVENANCE" },
		});

		const kept = await clean(jpeg);
		expect(parseJpeg(kept.bytes).segments.some((s) => s.marker === 0xeb)).toBe(
			true,
		);
		expect(kept.receipt.retained.some((e) => e.key === "c2pa")).toBe(true);
		expect(kept.receipt.warnings).toContain("C2PA_KEPT");

		const dropped = await clean(jpeg, { removeC2pa: true });
		expect(
			parseJpeg(dropped.bytes).segments.some((s) => s.marker === 0xeb),
		).toBe(false);
		expect(dropped.receipt.removed.some((e) => e.key === "c2pa")).toBe(true);
	});

	it("produces a JPEG that still parses (valid SOI + SOS structure)", async () => {
		const jpeg = buildJpeg({
			exif: { artist: SENTINEL_ARTIST, orientation: 8 },
			icc: true,
		});
		const { bytes } = await clean(jpeg);
		expect(() => parseJpeg(bytes)).not.toThrow();
		expect(bytes[0]).toBe(0xff);
		expect(bytes[1]).toBe(0xd8);
	});
});

describe("verify", () => {
	it("passes on cleaned output and fails on the dirty original", async () => {
		const jpeg = buildJpeg({
			exif: {
				make: "Canon",
				artist: SENTINEL_ARTIST,
				gps: { latDeg: [55, 45, 0], lonDeg: [49, 6, 0] },
			},
		});
		const dirty = await jpegModule.verify(jpeg);
		expect(dirty.verified).toBe(false);
		expect(dirty.leftovers.length).toBeGreaterThan(0);

		const { bytes } = await clean(jpeg);
		const ok = await jpegModule.verify(bytes);
		expect(ok.verified).toBe(true);
		expect(ok.leftovers).toHaveLength(0);
	});
});

describe("riskSummary counts", () => {
	it("counts exact severities on a mixed-severity fixture", async () => {
		const report = await inspect(fixture("jpeg/generated/everything.jpg"));
		expect(report.riskSummary).toEqual({ high: 6, medium: 4, low: 6 });
	});
});

describe("malformed input", () => {
	it("throws CoreError NO_SOI for non-JPEG bytes", () => {
		const garbage = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]);
		expect(() => parseJpeg(garbage)).toThrowError(CoreError);
		try {
			parseJpeg(garbage);
		} catch (e) {
			expect((e as CoreError).code).toBe("NO_SOI");
		}
	});

	it("throws CoreError for a truncated segment", () => {
		// SOI + APP1 marker with a length that runs past EOF.
		const truncated = new Uint8Array([
			0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x00,
		]);
		expect(() => parseJpeg(truncated)).toThrowError(CoreError);
		try {
			parseJpeg(truncated);
		} catch (e) {
			expect((e as CoreError).code).toBe("TRUNCATED_SEGMENT");
		}
	});

	it("throws CoreError when no SOS/EOI is ever reached", () => {
		// SOI then a valid but content-less DQT, then EOF (no SOS).
		const noScan = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x02]);
		expect(() => parseJpeg(noScan)).toThrowError(CoreError);
	});

	it("clean rejects garbage input with CoreError, not a generic throw", async () => {
		const garbage = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
		await expect(clean(garbage)).rejects.toBeInstanceOf(CoreError);
	});
});
