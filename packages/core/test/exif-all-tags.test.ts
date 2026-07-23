import { readFileSync } from "node:fs";
import type * as ExifReader from "exifreader";
import { describe, expect, it } from "vitest";
import { buildAllTags } from "../src/exif-all-tags.js";
import { inspect } from "../src/index.js";

function fixture(rel: string): Uint8Array {
	return new Uint8Array(
		readFileSync(new URL(`./fixtures/${rel}`, import.meta.url)),
	);
}

describe("buildAllTags — real fixture", () => {
	it("surfaces every expected group and a known structural tag, but never Thumbnail", async () => {
		const report = await inspect(fixture("jpeg/generated/everything.jpg"));
		expect(report.allTags).toBeDefined();
		const allTags = report.allTags ?? [];

		const groups = new Set(allTags.map((t) => t.group));
		for (const expected of [
			"file",
			"jfif",
			"exif",
			"iptc",
			"xmp",
			"icc",
			"gps",
		]) {
			expect(groups.has(expected), `missing group ${expected}`).toBe(true);
		}
		expect(groups.has("Thumbnail")).toBe(false);
		expect(groups.has("errors")).toBe(false);

		const bitsPerSample = allTags.find(
			(t) => t.group === "file" && t.key === "Bits Per Sample",
		);
		expect(bitsPerSample?.value).toBe("8");
	});
});

describe("buildAllTags — synthetic unit", () => {
	it("filters binary values and skips Thumbnail/errors groups", () => {
		const fake = {
			file: {
				"Bits Per Sample": { value: 8, description: "8" },
			},
			exif: {
				Make: { value: "Canon", description: "Canon" },
				// A raw binary tag (no description) must be filtered out entirely.
				MakerNote: { value: new Uint8Array([1, 2, 3]) },
			},
			Thumbnail: {
				// Even a well-formed text tag here must never surface.
				Make: { value: "Canon", description: "Canon" },
			},
			errors: {
				// Non-tag-shaped junk; the whole group is skipped regardless of shape.
				whatever: "not a tag",
			},
			// A group with an empty description AND no usable value is dropped too.
			iptc: {
				Empty: { value: "", description: "" },
			},
		} as unknown as ExifReader.ExpandedTags;

		const tags = buildAllTags(fake);
		const byGroup = new Map(tags.map((t) => [`${t.group}:${t.key}`, t.value]));

		expect(byGroup.get("file:Bits Per Sample")).toBe("8");
		expect(byGroup.get("exif:Make")).toBe("Canon");
		expect(byGroup.has("exif:MakerNote")).toBe(false);
		expect(tags.some((t) => t.group === "Thumbnail")).toBe(false);
		expect(tags.some((t) => t.group === "errors")).toBe(false);
		expect(byGroup.has("iptc:Empty")).toBe(false);
	});
});
