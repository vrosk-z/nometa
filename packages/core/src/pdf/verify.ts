import type { VerifyResult } from "../format";
import type { ResolvedCleanOptions } from "../report";
import { inspectPdf } from "./read";

/**
 * Re-inspect cleaned PDF bytes and assert no privacy metadata survived. Every
 * Info field (standard or custom), every XMP metadata stream anywhere in the
 * object graph (including unkeyed `/Type /Metadata` streams), and any
 * XMP-derived author/title all carry the `privacy` category, so a zero privacy
 * count means the Info dict was cleared, every metadata stream is gone, and no
 * pdf-lib Producer was re-injected. Timestamps are intentionally retained when
 * keepTimestamps is set; provenance (signatures) is out of scope.
 */
export async function verifyPdf(
	cleaned: Uint8Array,
	options?: ResolvedCleanOptions,
): Promise<VerifyResult> {
	const { entries } = await inspectPdf(cleaned);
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
	return { verified: leftovers.length === 0, leftovers };
}
