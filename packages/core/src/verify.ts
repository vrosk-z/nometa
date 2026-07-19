import { inspectJpeg } from "./jpeg/read.js";
import type { Entry } from "./report.js";

export interface VerifyResult {
	verified: boolean;
	/** Privacy-category entries still present in the cleaned bytes. */
	leftovers: Entry[];
}

/**
 * Re-inspect cleaned bytes and assert that no privacy-category metadata
 * survived. Rendering leftovers (the orientation stub, ICC profile) and kept
 * provenance (C2PA) are expected and do not count as failures.
 */
export function verifyJpeg(cleaned: Uint8Array): VerifyResult {
	const { entries } = inspectJpeg(cleaned);
	const leftovers = entries.filter((e) => e.category === "privacy");
	return { verified: leftovers.length === 0, leftovers };
}
