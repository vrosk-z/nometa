import type { VerifyResult } from "../format";
import type { ResolvedCleanOptions } from "../report";
import { inspectPdf } from "./read";

/**
 * Re-inspect cleaned PDF bytes and assert no privacy metadata survived. Every
 * Info field (standard or custom), every XMP metadata stream anywhere in the
 * object graph (including unkeyed `/Type /Metadata` streams), annotation and
 * form-field metadata, and any XMP-derived author/title all carry the `privacy`
 * category. Unreachable indirect objects are also leftovers because they can
 * carry sensitive bytes without appearing in the parsed document graph.
 * Timestamps are intentionally retained when keepTimestamps is set; provenance
 * (signatures) is out of scope.
 */
export async function verifyPdf(
	cleaned: Uint8Array,
	options?: ResolvedCleanOptions,
): Promise<VerifyResult> {
	const { entries, unreachableObjects } = await inspectPdf(cleaned);
	const leftovers = entries.filter((e) => {
		if (e.category !== "privacy") {
			return false;
		}
		if (
			options?.keepTimestamps &&
			(e.key === "timestamp.creation" || e.key === "timestamp.modification")
		) {
			return false;
		}
		return true;
	});
	if (unreachableObjects > 0) {
		leftovers.push({
			id: "orphan.objects",
			category: "privacy",
			key: "orphan",
			label: "Unreferenced PDF object",
			value: `present (${unreachableObjects})`,
			risk: { severity: "medium", code: "CUSTOM_PROPERTY" },
		});
	}
	return { verified: leftovers.length === 0, leftovers };
}
