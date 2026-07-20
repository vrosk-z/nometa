import type { VerifyResult } from "../format";
import { inspectPng } from "./read";

/**
 * Re-inspect cleaned bytes and assert that no privacy-category metadata
 * survived. Rendering leftovers (iCCP) do not count as failures.
 */
export function verifyPng(cleaned: Uint8Array): VerifyResult {
	const { entries } = inspectPng(cleaned);
	const leftovers = entries.filter((e) => e.category === "privacy");
	return { verified: leftovers.length === 0, leftovers };
}
