import { describe, expect, it } from "vitest";
import { clean, edit, inspect } from "../src/index.js";
import { bufferContains, buildJpeg } from "./helpers/jpeg.js";

const SENTINEL_ARTIST = "SENTINEL_ARTIST";

/** Drop the synthetic JPEG's trailing FF D9 marker. */
function withoutEoi(bytes: Uint8Array): Uint8Array {
	expect(Array.from(bytes.subarray(bytes.length - 2))).toEqual([0xff, 0xd9]);
	return bytes.subarray(0, bytes.length - 2);
}

function withTrailingBytes(bytes: Uint8Array, trailing: number[]): Uint8Array {
	const out = new Uint8Array(bytes.length + trailing.length);
	out.set(bytes, 0);
	out.set(trailing, bytes.length);
	return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(
		parts.reduce((total, part) => total + part.length, 0),
	);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

/** A complete second scan (SOS header + entropy) for progressive tests. */
const SECOND_SOS = new Uint8Array([
	0xff, 0xda, 0x00, 0x08, 0x00, 0x01, 0x01, 0x00, 0x3f, 0x00,
]);
const EOI = new Uint8Array([0xff, 0xd9]);
/** DHT segment (length 4) whose payload is the bogus bytes FF D9. */
const DHT_WITH_FFD9_PAYLOAD = new Uint8Array([
	0xff, 0xc4, 0x00, 0x04, 0xff, 0xd9,
]);

describe("JPEG EOI warning", () => {
	it("emits no JPEG_NO_EOI warning for a normal file ending in EOI", async () => {
		const jpeg = buildJpeg({
			exif: { artist: SENTINEL_ARTIST },
			comment: "SENTINEL_COMMENT",
		});
		const { bytes, receipt } = await clean(jpeg);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings).not.toContain("JPEG_NO_EOI");
		expect(bufferContains(bytes, SENTINEL_ARTIST)).toBe(false);
	});

	it("tolerates trailing bytes after EOI without warning", async () => {
		const jpeg = withTrailingBytes(buildJpeg(), [0x00, 0xff, 0x01, 0x7f]);
		const { receipt } = await clean(jpeg);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings).not.toContain("JPEG_NO_EOI");
	});

	it("warns when FF D9 appears only inside a segment payload after SOS", async () => {
		const jpeg = concat(withoutEoi(buildJpeg()), DHT_WITH_FFD9_PAYLOAD);
		const { receipt } = await clean(jpeg);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings).toContain("JPEG_NO_EOI");
	});

	it("follows multiple SOS scans and recognizes a final EOI", async () => {
		const progressive = concat(
			withoutEoi(buildJpeg()),
			SECOND_SOS,
			new Uint8Array([0xaa, 0xbb]),
			EOI,
		);
		const { receipt } = await clean(progressive);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings).not.toContain("JPEG_NO_EOI");
	});

	it("warns when a progressive tail has no final EOI", async () => {
		const progressiveNoEoi = concat(
			withoutEoi(buildJpeg()),
			SECOND_SOS,
			new Uint8Array([0xaa, 0xbb]),
		);
		const { receipt } = await clean(progressiveNoEoi);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings).toContain("JPEG_NO_EOI");
	});

	it("warns JPEG_NO_EOI on clean() when the scan is cut before EOI", async () => {
		const truncatedMidScan = withoutEoi(
			buildJpeg({
				exif: { artist: SENTINEL_ARTIST },
				scan: new Uint8Array([0x12, 0x34, 0xff, 0x00, 0x56]),
			}),
		);
		const { bytes, receipt } = await clean(truncatedMidScan);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings).toContain("JPEG_NO_EOI");
		expect(bufferContains(bytes, SENTINEL_ARTIST)).toBe(false);
		// Still a structurally parseable JPEG: inspect tolerates the missing EOI.
		await expect(inspect(bytes)).resolves.toMatchObject({ format: "jpeg" });
	});

	it("propagates JPEG_NO_EOI through edit()", async () => {
		const noEoi = withoutEoi(buildJpeg({ exif: { artist: SENTINEL_ARTIST } }));
		const { bytes, receipt } = await edit(noEoi, [
			{ key: "author.name", value: "Edited Author" },
		]);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings).toContain("JPEG_NO_EOI");
		expect(bufferContains(bytes, "Edited Author")).toBe(true);
		expect(bufferContains(bytes, SENTINEL_ARTIST)).toBe(false);
	});

	it("does not warn on edit() when the source has EOI", async () => {
		const { receipt } = await edit(buildJpeg(), [
			{ key: "author.name", value: "Edited Author" },
		]);
		expect(receipt.verified).toBe(true);
		expect(receipt.warnings).not.toContain("JPEG_NO_EOI");
	});
});
