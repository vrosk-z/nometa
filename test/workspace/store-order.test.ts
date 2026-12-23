import { describe, expect, it } from "vitest";
import {
	createWorkspaceItems,
	getWorkspaceSnapshot,
} from "../../src/lib/workspace/store";

describe("workspace file ordering", () => {
	it("prepends fresh uploads above older items and preserves batch order", () => {
		createWorkspaceItems([new File(["old"], "old.jpg")]);
		createWorkspaceItems([
			new File(["new-1"], "new-1.jpg"),
			new File(["new-2"], "new-2.jpg"),
		]);
		expect(getWorkspaceSnapshot().items.map((item) => item.file.name)).toEqual([
			"new-1.jpg",
			"new-2.jpg",
			"old.jpg",
		]);

		createWorkspaceItems([new File(["latest"], "latest.png")]);
		expect(getWorkspaceSnapshot().items.map((item) => item.file.name)).toEqual([
			"latest.png",
			"new-1.jpg",
			"new-2.jpg",
			"old.jpg",
		]);
	});
});
