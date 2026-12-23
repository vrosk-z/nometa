import type { RawTag } from "@nometa/core";

export type RawTagDiffState = "kept" | "removed" | "added";

export interface RawTagDiffItem {
	id: string;
	tag: RawTag;
	state: RawTagDiffState;
}

export interface RawTagDiff {
	before: RawTagDiffItem[];
	after: RawTagDiffItem[];
}

function signature(tag: RawTag): string {
	return [tag.group, tag.key, tag.label, tag.value].join("\u0000");
}

function countTags(tags: readonly RawTag[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const tag of tags) {
		const key = signature(tag);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return counts;
}

/**
 * Match raw tags as a multiset so duplicate identical tags (e.g. repeated
 * keywords) are diffed one-for-one instead of collapsing.
 */
export function diffRawTags(
	beforeTags: readonly RawTag[] | undefined,
	afterTags: readonly RawTag[] | undefined,
): RawTagDiff {
	const before = beforeTags ?? [];
	const after = afterTags ?? [];
	const beforeCounts = countTags(before);
	const afterCounts = countTags(after);
	const remainingAfter = new Map(afterCounts);
	const remainingBefore = new Map(beforeCounts);

	const beforeItems = before.map((tag, index) => {
		const sig = signature(tag);
		const left = remainingAfter.get(sig) ?? 0;
		if (left > 0) {
			remainingAfter.set(sig, left - 1);
			return { id: `before-kept-${index}`, tag, state: "kept" as const };
		}
		return { id: `before-removed-${index}`, tag, state: "removed" as const };
	});

	const afterItems = after.map((tag, index) => {
		const sig = signature(tag);
		const left = remainingBefore.get(sig) ?? 0;
		if (left > 0) {
			remainingBefore.set(sig, left - 1);
			return { id: `after-kept-${index}`, tag, state: "kept" as const };
		}
		return { id: `after-added-${index}`, tag, state: "added" as const };
	});

	return { before: beforeItems, after: afterItems };
}
