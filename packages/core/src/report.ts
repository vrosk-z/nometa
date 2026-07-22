import { z } from "zod";

/**
 * Report and receipt schemas. This module is the project's versioned API
 * contract: the shapes here are what the web UI and the REST endpoints consume.
 * Risk *texts* live in the UI (i18n); core only emits locale-neutral codes and
 * params so any language can render them.
 */

export const SCHEMA_VERSION = "1" as const;
export const POLICY_VERSION = "1" as const;

export const CategorySchema = z.enum([
	"privacy",
	"rendering",
	"provenance",
	"unknown",
]);
export type Category = z.infer<typeof CategorySchema>;

export const SeveritySchema = z.enum(["high", "medium", "low"]);
export type Severity = z.infer<typeof SeveritySchema>;

/**
 * Locale-neutral risk descriptor. `code` maps to a UI string; `params` fills
 * placeholders in that string (e.g. coordinates, a device name). No prose here.
 */
export const RiskSchema = z.object({
	severity: SeveritySchema,
	code: z.string(),
	params: z.record(z.string(), z.string()).optional(),
});
export type Risk = z.infer<typeof RiskSchema>;

export const EntrySchema = z.object({
	/** Stable identifier, unique within a report (e.g. "gps.position"). */
	id: z.string(),
	category: CategorySchema,
	/** Machine name, e.g. "gps.position", "device.serial", "orientation". */
	key: z.string(),
	/** English human-readable key label (not a full translated sentence). */
	label: z.string(),
	/** Display value as a string; never a raw byte blob. */
	value: z.string(),
	risk: RiskSchema.optional(),
});
export type Entry = z.infer<typeof EntrySchema>;

export const RiskSummarySchema = z.object({
	high: z.number().int().nonnegative(),
	medium: z.number().int().nonnegative(),
	low: z.number().int().nonnegative(),
});
export type RiskSummary = z.infer<typeof RiskSummarySchema>;

export const FormatSchema = z.enum(["jpeg", "png", "webp", "pdf", "docx"]);
export type Format = z.infer<typeof FormatSchema>;

export const RawTagSchema = z.object({
	group: z.string(),
	key: z.string(),
	label: z.string(),
	value: z.string(),
});
export type RawTag = z.infer<typeof RawTagSchema>;

export const MetadataReportSchema = z.object({
	schemaVersion: z.literal(SCHEMA_VERSION),
	policyVersion: z.literal(POLICY_VERSION),
	format: FormatSchema,
	byteLength: z.number().int().nonnegative(),
	entries: z.array(EntrySchema),
	riskSummary: RiskSummarySchema,
	/** All tags from all ExifReader groups, including structural fields. */
	allTags: z.array(RawTagSchema).optional(),
});
export type MetadataReport = z.infer<typeof MetadataReportSchema>;

export const RetainReasonSchema = z.enum([
	"rendering",
	"user-choice",
	"provenance-kept",
	/** Present in the file but not cleanable by the current version. */
	"unsupported",
	/** Written back into the file by an `edit()` call. */
	"user-edit",
]);
export type RetainReason = z.infer<typeof RetainReasonSchema>;

export const RetainedEntrySchema = EntrySchema.extend({
	retainReason: RetainReasonSchema,
});
export type RetainedEntry = z.infer<typeof RetainedEntrySchema>;

export const CleanReceiptSchema = z.object({
	schemaVersion: z.literal(SCHEMA_VERSION),
	policyVersion: z.literal(POLICY_VERSION),
	removed: z.array(EntrySchema),
	retained: z.array(RetainedEntrySchema),
	/** Locale-neutral warning codes (e.g. "C2PA_KEPT"). */
	warnings: z.array(z.string()),
	verified: z.boolean(),
});
export type CleanReceipt = z.infer<typeof CleanReceiptSchema>;

export const CleanOptionsSchema = z.object({
	removeC2pa: z.boolean().default(false),
	keepTimestamps: z.boolean().default(false),
	/**
	 * DOCX/OOXML: comments and tracked changes are user *content*, not metadata.
	 * Removing them is a destructive editorial op that requires explicit consent;
	 * default false means author identities are stripped but the content stays.
	 */
	removeComments: z.boolean().default(false),
	acceptTrackedChanges: z.boolean().default(false),
});
export type CleanOptions = z.input<typeof CleanOptionsSchema>;
export type ResolvedCleanOptions = z.output<typeof CleanOptionsSchema>;

/** Build a riskSummary by counting entries per severity. */
export function summarizeRisks(entries: readonly Entry[]): RiskSummary {
	const summary: RiskSummary = { high: 0, medium: 0, low: 0 };
	for (const entry of entries) {
		if (entry.risk) {
			summary[entry.risk.severity] += 1;
		}
	}
	return summary;
}
