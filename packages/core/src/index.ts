import { inspectJpeg } from "./jpeg/read.js";
import { stripJpeg } from "./jpeg/strip.js";
import {
	type CleanOptions,
	CleanOptionsSchema,
	type CleanReceipt,
	type MetadataReport,
	POLICY_VERSION,
	SCHEMA_VERSION,
	summarizeRisks,
} from "./report.js";
import { verifyJpeg } from "./verify.js";

export type { CoreErrorCode } from "./errors.js";
export { CoreError } from "./errors.js";
export type {
	Category,
	CleanOptions,
	CleanReceipt,
	Entry,
	Format,
	MetadataReport,
	ResolvedCleanOptions,
	RetainedEntry,
	RetainReason,
	Risk,
	RiskSummary,
	Severity,
} from "./report.js";
export {
	CategorySchema,
	CleanOptionsSchema,
	CleanReceiptSchema,
	EntrySchema,
	FormatSchema,
	MetadataReportSchema,
	POLICY_VERSION,
	RetainedEntrySchema,
	RiskSchema,
	SCHEMA_VERSION,
	SeveritySchema,
	summarizeRisks,
} from "./report.js";
export type { VerifyResult } from "./verify.js";

/** Inspect a JPEG buffer and return a versioned metadata report. */
export async function inspect(
	bytes: Uint8Array,
	_opts?: { filename?: string },
): Promise<MetadataReport> {
	const { entries } = inspectJpeg(bytes);
	return {
		schemaVersion: SCHEMA_VERSION,
		policyVersion: POLICY_VERSION,
		format: "jpeg",
		byteLength: bytes.byteLength,
		entries,
		riskSummary: summarizeRisks(entries),
	};
}

/**
 * Strip privacy metadata from a JPEG per the sanitization policy, then verify
 * the result by re-inspecting the cleaned bytes. Returns the cleaned buffer and
 * a schema-/policy-versioned receipt.
 */
export async function clean(
	bytes: Uint8Array,
	options?: CleanOptions,
): Promise<{ bytes: Uint8Array; receipt: CleanReceipt }> {
	const resolved = CleanOptionsSchema.parse(options ?? {});
	const result = stripJpeg(bytes, resolved);
	const { verified, leftovers } = verifyJpeg(result.bytes);

	const warnings = [...result.warnings];
	for (const leftover of leftovers) {
		warnings.push(`VERIFY_LEFTOVER:${leftover.key}`);
	}

	const receipt: CleanReceipt = {
		schemaVersion: SCHEMA_VERSION,
		policyVersion: POLICY_VERSION,
		removed: result.removed,
		retained: result.retained,
		warnings,
		verified,
	};
	return { bytes: result.bytes, receipt };
}
