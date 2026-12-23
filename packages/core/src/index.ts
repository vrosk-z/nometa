import { CoreError } from "./errors";
import type { FieldEdit } from "./format";
import { resolveModule } from "./registry";
import {
	type CleanOptions,
	CleanOptionsSchema,
	type CleanReceipt,
	type Entry,
	type MetadataReport,
	POLICY_VERSION,
	type RetainedEntry,
	SCHEMA_VERSION,
	summarizeRisks,
} from "./report";

export type { CoreErrorCode } from "./errors";
export { CoreError } from "./errors";
export type {
	EditableKey,
	FieldEdit,
	FormatModule,
	InspectResult,
	StripResult,
	VerifyResult,
} from "./format";
export { supportedFormats } from "./registry";
export type {
	Category,
	CleanOptions,
	CleanReceipt,
	Entry,
	Format,
	MetadataReport,
	RawTag,
	ResolvedCleanOptions,
	RetainedEntry,
	RetainReason,
	Risk,
	RiskSummary,
	Severity,
} from "./report";
export {
	CategorySchema,
	CleanOptionsSchema,
	CleanReceiptSchema,
	EntrySchema,
	FormatSchema,
	MetadataReportSchema,
	POLICY_VERSION,
	RawTagSchema,
	RetainedEntrySchema,
	RiskSchema,
	SCHEMA_VERSION,
	SeveritySchema,
	summarizeRisks,
} from "./report";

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
	const { entries, allTags } = await module.inspect(bytes);
	return {
		schemaVersion: SCHEMA_VERSION,
		policyVersion: POLICY_VERSION,
		format: module.format,
		byteLength: bytes.byteLength,
		entries,
		riskSummary: summarizeRisks(entries),
		...(allTags ? { allTags } : {}),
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
	const { verified, leftovers } = await module.verify(result.bytes, resolved);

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

/** GPS-value equality tolerance: readers emit toFixed(6), so ~1e-6 would be
 * exact, but the EXIF rational round-trip and cross-reader formatting allow a
 * slightly looser bound. 1e-4 degrees (~11 m) matches the exiftool oracle. */
const GPS_TOLERANCE = 1e-4;

/** Parse a "lat, lon" display value (reader form) into two decimals, or null. */
function parseGpsDisplay(value: string): [number, number] | null {
	const parts = value.split(",");
	if (parts.length !== 2) {
		return null;
	}
	const lat = Number.parseFloat((parts[0] ?? "").trim());
	const lon = Number.parseFloat((parts[1] ?? "").trim());
	if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
		return null;
	}
	return [lat, lon];
}

/**
 * True when a verify leftover is fully explained by a written field: same key,
 * and a matching value (GPS compared numerically within tolerance, everything
 * else by exact string). A leftover that matches is the edit landing, not a
 * leak.
 */
function isWrittenValue(leftover: Entry, written: RetainedEntry[]): boolean {
	for (const w of written) {
		if (w.key !== leftover.key) {
			continue;
		}
		if (w.key === "gps.position") {
			const a = parseGpsDisplay(leftover.value);
			const b = parseGpsDisplay(w.value);
			if (
				a &&
				b &&
				Math.abs(a[0] - b[0]) <= GPS_TOLERANCE &&
				Math.abs(a[1] - b[1]) <= GPS_TOLERANCE
			) {
				return true;
			}
		} else if (w.value === leftover.value) {
			return true;
		}
	}
	return false;
}

/**
 * Edit a file's metadata: clean it, then write back exactly the fields the
 * caller provides. The result is the cleaned file (rendering metadata preserved
 * by clean policy) plus precisely those fields: nothing else. An empty field
 * list is identical to {@link clean}.
 *
 * The receipt reuses {@link CleanReceipt}: written fields appear in `retained`
 * with reason `"user-edit"`; fields the underlying clean removed appear in
 * `removed`. Verification re-inspects the output and asserts every surviving
 * privacy entry corresponds to a written field with the exact value (GPS within
 * tolerance); anything else is a leftover and fails `verified` with a
 * `VERIFY_LEFTOVER` warning.
 *
 * Throws CoreError("EDIT_UNSUPPORTED") for formats without a writer, and
 * CoreError("INVALID_EDIT_VALUE") for an inapplicable key or unparseable value
 * (raised by the format writer, naming the offending key).
 */
export async function edit(
	bytes: Uint8Array,
	fields: FieldEdit[],
	options?: CleanOptions,
): Promise<{ bytes: Uint8Array; receipt: CleanReceipt }> {
	// An empty edit list is exactly a clean: route through the same path so the
	// bytes and receipt are byte-for-byte identical to clean().
	if (fields.length === 0) {
		return clean(bytes, options);
	}

	const resolved = CleanOptionsSchema.parse(options ?? {});
	const module = resolveModule(bytes);
	if (!module.write) {
		throw new CoreError(
			"EDIT_UNSUPPORTED",
			`Format "${module.format}" does not support metadata editing.`,
		);
	}

	const result = await module.write(bytes, fields, resolved);

	// The written fields, as the writer recorded them (user-edit retains).
	const written = result.retained.filter((e) => e.retainReason === "user-edit");

	// Independent verify: any surviving privacy entry must be an intended write.
	const { leftovers } = await module.verify(result.bytes, resolved);
	const realLeftovers = leftovers.filter((l) => !isWrittenValue(l, written));

	const warnings = [...result.warnings];
	for (const leftover of realLeftovers) {
		warnings.push(`VERIFY_LEFTOVER:${leftover.key}`);
	}

	const receipt: CleanReceipt = {
		schemaVersion: SCHEMA_VERSION,
		policyVersion: POLICY_VERSION,
		removed: result.removed,
		retained: result.retained,
		warnings,
		verified: realLeftovers.length === 0,
	};
	return { bytes: result.bytes, receipt };
}
