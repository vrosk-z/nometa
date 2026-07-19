import { resolveModule } from "./registry.js";
import {
	type CleanOptions,
	CleanOptionsSchema,
	type CleanReceipt,
	type MetadataReport,
	POLICY_VERSION,
	SCHEMA_VERSION,
	summarizeRisks,
} from "./report.js";

export type { CoreErrorCode } from "./errors.js";
export { CoreError } from "./errors.js";
export type {
	FormatModule,
	InspectResult,
	StripResult,
	VerifyResult,
} from "./format.js";
export { supportedFormats } from "./registry.js";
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

/**
 * Inspect a file buffer and return a versioned metadata report. The format is
 * detected from the bytes themselves (magic bytes), not a filename or MIME.
 * Throws CoreError("UNSUPPORTED_FORMAT") when no module recognizes the input.
 */
export async function inspect(
	bytes: Uint8Array,
	_opts?: { filename?: string },
): Promise<MetadataReport> {
	const module = resolveModule(bytes);
	const { entries } = await module.inspect(bytes);
	return {
		schemaVersion: SCHEMA_VERSION,
		policyVersion: POLICY_VERSION,
		format: module.format,
		byteLength: bytes.byteLength,
		entries,
		riskSummary: summarizeRisks(entries),
	};
}

/**
 * Strip privacy metadata per the sanitization policy, then verify the result by
 * re-inspecting the cleaned bytes. Returns the cleaned buffer and a schema-/
 * policy-versioned receipt. Format is detected from the bytes.
 */
export async function clean(
	bytes: Uint8Array,
	options?: CleanOptions,
): Promise<{ bytes: Uint8Array; receipt: CleanReceipt }> {
	const resolved = CleanOptionsSchema.parse(options ?? {});
	const module = resolveModule(bytes);
	const result = await module.strip(bytes, resolved);
	const { verified, leftovers } = await module.verify(result.bytes);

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
