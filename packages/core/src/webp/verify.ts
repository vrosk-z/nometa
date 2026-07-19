import type { VerifyResult } from "../format.js";
import { inspectWebp } from "./read.js";

/**
 * Re-inspect cleaned bytes and assert that no privacy-category metadata
 * survived. Rendering leftovers (the ICC profile) do not count as failures.
 * Mirrors the shared JPEG verifier; kept local because the shared verify.ts is
 * hard-wired to the JPEG inspector.
 */
export function verifyWebp(cleaned: Uint8Array): VerifyResult {
	const { entries } = inspectWebp(cleaned);
	const leftovers = entries.filter((e) => e.category === "privacy");
	return { verified: leftovers.length === 0, leftovers };
}
