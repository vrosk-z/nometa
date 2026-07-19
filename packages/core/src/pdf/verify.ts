import type { VerifyResult } from "../format.js";
import { inspectPdf } from "./read.js";

/**
 * Re-inspect cleaned PDF bytes and assert no privacy metadata survived. Info
 * fields, the XMP packet, and any XMP-derived author/title all carry the
 * `privacy` category, so a zero privacy count means the Info dict was cleared,
 * `/Metadata` is gone, and no pdf-lib Producer was re-injected. Provenance
 * (signatures) is out of scope for the privacy assertion.
 */
export async function verifyPdf(cleaned: Uint8Array): Promise<VerifyResult> {
	const { entries } = await inspectPdf(cleaned);
	const leftovers = entries.filter((e) => e.category === "privacy");
	return { verified: leftovers.length === 0, leftovers };
}
