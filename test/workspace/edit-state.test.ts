import { describe, expect, it } from "vitest";
import { shouldAllowEdits } from "../../src/lib/workspace/edit-state";

describe("shouldAllowEdits", () => {
	it("allows report edits while the file is inspected", () => {
		expect(shouldAllowEdits("inspected")).toBe(true);
	});

	it("keeps reports read-only in every other status", () => {
		for (const status of [
			"queued",
			"reading",
			"applying",
			"edited",
			"cleaning",
			"cleaned",
			"error",
		] as const) {
			expect(shouldAllowEdits(status)).toBe(false);
		}
	});
});
