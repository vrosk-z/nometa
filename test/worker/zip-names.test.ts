import { describe, expect, it } from "vitest";
import { uniqueZipEntryNames } from "../../src/lib/worker/zip-names";

describe("uniqueZipEntryNames", () => {
	it("keeps unique names unchanged in input order", () => {
		expect(
			uniqueZipEntryNames(["b.cleaned.jpg", "a.cleaned.png", "notes.txt"]),
		).toEqual(["b.cleaned.jpg", "a.cleaned.png", "notes.txt"]);
	});

	it("suffixes duplicate basenames before the extension", () => {
		expect(
			uniqueZipEntryNames([
				"IMG_0001.cleaned.jpg",
				"IMG_0001.cleaned.jpg",
				"IMG_0001.cleaned.jpg",
			]),
		).toEqual([
			"IMG_0001.cleaned.jpg",
			"IMG_0001.cleaned-2.jpg",
			"IMG_0001.cleaned-3.jpg",
		]);
	});

	it("handles names without an extension and multiple dots", () => {
		expect(
			uniqueZipEntryNames([
				"README",
				"README",
				"archive.tar.gz",
				"archive.tar.gz",
			]),
		).toEqual(["README", "README-2", "archive.tar.gz", "archive.tar-2.gz"]);
	});

	it("avoids colliding with an existing suffixed-looking name", () => {
		expect(uniqueZipEntryNames(["a.jpg", "a.jpg", "a-2.jpg"])).toEqual([
			"a.jpg",
			"a-2.jpg",
			"a-2-2.jpg",
		]);
	});

	it("is deterministic across repeated calls", () => {
		const input = ["x.jpg", "x.jpg", "y.jpg", "x.jpg"];
		expect(uniqueZipEntryNames(input)).toEqual(uniqueZipEntryNames(input));
		expect(new Set(uniqueZipEntryNames(input)).size).toBe(input.length);
	});
});
