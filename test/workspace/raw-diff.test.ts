import type { RawTag } from "@nometa/core";
import { describe, expect, it } from "vitest";
import { diffRawTags } from "../../src/lib/workspace/raw-diff";

function tag(group: string, key: string, value: string): RawTag {
	return { group, key, label: key, value };
}

describe("diffRawTags", () => {
	it("marks removed, kept, and added tags with distinct ids", () => {
		const before = [
			tag("xmp", "creator", "Alice"),
			tag("File", "FileType", "JPEG"),
		];
		const after = [tag("File", "FileType", "JPEG"), tag("File", "New", "1")];
		const diff = diffRawTags(before, after);
		expect(diff.before.map((item) => [item.tag.key, item.state])).toEqual([
			["creator", "removed"],
			["FileType", "kept"],
		]);
		expect(diff.after.map((item) => [item.tag.key, item.state])).toEqual([
			["FileType", "kept"],
			["New", "added"],
		]);
		expect(new Set([...diff.before, ...diff.after].map((i) => i.id)).size).toBe(
			4,
		);
	});

	it("matches duplicate identical tags one-for-one and leaves extras added", () => {
		const duplicate = tag("pngText", "Comment", "same");
		const before = [duplicate, duplicate];
		const after = [duplicate, duplicate, duplicate];
		const diff = diffRawTags(before, after);
		expect(diff.before.map((item) => item.state)).toEqual(["kept", "kept"]);
		expect(diff.after.map((item) => item.state)).toEqual([
			"kept",
			"kept",
			"added",
		]);

		const reduced = diffRawTags(after, before);
		expect(reduced.before.map((item) => item.state)).toEqual([
			"kept",
			"kept",
			"removed",
		]);
		expect(reduced.after.map((item) => item.state)).toEqual(["kept", "kept"]);
	});

	it("handles missing inventories", () => {
		expect(diffRawTags(undefined, undefined)).toEqual({
			before: [],
			after: [],
		});
		expect(diffRawTags([tag("g", "k", "v")], undefined).before[0]?.state).toBe(
			"removed",
		);
		expect(diffRawTags(undefined, [tag("g", "k", "v")]).after[0]?.state).toBe(
			"added",
		);
	});
});
