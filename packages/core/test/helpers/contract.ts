import type { FieldEdit } from "../../src/format.js";
import { CoreError, clean, edit, inspect } from "../../src/index.js";
import { CleanReceiptSchema, MetadataReportSchema } from "../../src/report.js";

function describeError(error: unknown): string {
	if (error instanceof Error) {
		return `${error.name}: ${error.message}`;
	}
	return String(error);
}

function assertTypedFailure(
	error: unknown,
	label: string,
	stage: string,
): void {
	if (error instanceof CoreError) {
		return;
	}
	throw new Error(
		`${label}: ${stage} threw non-CoreError ${describeError(error)}`,
		{ cause: error },
	);
}

/**
 * Shared contract checked by property-based and fuzz tests for ANY input bytes:
 *  - inspect either returns a schema-valid report or throws CoreError;
 *  - clean either returns a schema-valid verified receipt or throws CoreError;
 *  - a successful clean output must be inspectable, schema-valid, and carry no
 *    privacy entries;
 *  - optional edit succeeds with verified receipt and only requested privacy
 *    keys remaining, or throws CoreError.
 * Raw TypeError/RangeError/ZodError/etc. always fail the contract.
 */
export async function assertInputContract(
	bytes: Uint8Array,
	label: string,
	editFields?: readonly FieldEdit[],
): Promise<void> {
	let report: Awaited<ReturnType<typeof inspect>>;
	try {
		report = await inspect(bytes);
	} catch (error) {
		assertTypedFailure(error, label, "inspect");
		return;
	}
	MetadataReportSchema.parse(report);

	let cleaned: Awaited<ReturnType<typeof clean>>;
	try {
		cleaned = await clean(bytes);
	} catch (error) {
		assertTypedFailure(error, label, "clean");
		return;
	}
	CleanReceiptSchema.parse(cleaned.receipt);
	if (!cleaned.receipt.verified) {
		throw new Error(
			`${label}: clean succeeded with verified=false; warnings=${cleaned.receipt.warnings.join(",")}`,
		);
	}

	let after: Awaited<ReturnType<typeof inspect>>;
	try {
		after = await inspect(cleaned.bytes);
	} catch (error) {
		throw new Error(
			`${label}: clean output is not inspectable: ${describeError(error)}`,
			{ cause: error },
		);
	}
	MetadataReportSchema.parse(after);
	// Clean may legitimately retain disclosed entries (DOCX comments content
	// user-choice, embedded-image metadata unsupported, etc.); anything else
	// privacy-category is an undeclared leftover.
	const disclosedAfterClean = new Set(
		cleaned.receipt.retained.map((r) => `${r.key}\u0000${r.value}`),
	);
	const leftovers = after.entries.filter(
		(e) =>
			e.category === "privacy" &&
			!disclosedAfterClean.has(`${e.key}\u0000${e.value}`),
	);
	if (leftovers.length > 0) {
		throw new Error(
			`${label}: clean verified=true but undisclosed privacy entries remain: ${leftovers
				.map((e) => `${e.key}=${e.value}`)
				.join("; ")}`,
		);
	}

	if (editFields && editFields.length > 0) {
		let edited: Awaited<ReturnType<typeof edit>>;
		try {
			edited = await edit(bytes, [...editFields]);
		} catch (error) {
			assertTypedFailure(error, label, "edit");
			return;
		}
		CleanReceiptSchema.parse(edited.receipt);
		if (!edited.receipt.verified) {
			throw new Error(
				`${label}: edit succeeded with verified=false; warnings=${edited.receipt.warnings.join(",")}`,
			);
		}
		let afterEdit: Awaited<ReturnType<typeof inspect>>;
		try {
			afterEdit = await inspect(edited.bytes);
		} catch (error) {
			throw new Error(
				`${label}: edit output is not inspectable: ${describeError(error)}`,
				{ cause: error },
			);
		}
		MetadataReportSchema.parse(afterEdit);
		const allowedKeys = new Set<string>(editFields.map((f) => f.key));
		const disclosedAfterEdit = new Set(
			edited.receipt.retained.map((r) => `${r.key}\u0000${r.value}`),
		);
		const unexpected = afterEdit.entries.filter(
			(e) =>
				e.category === "privacy" &&
				!allowedKeys.has(e.key) &&
				!disclosedAfterEdit.has(`${e.key}\u0000${e.value}`),
		);
		if (unexpected.length > 0) {
			throw new Error(
				`${label}: edit left unexpected privacy entries: ${unexpected
					.map((e) => `${e.key}=${e.value}`)
					.join("; ")}`,
			);
		}
	}
}
