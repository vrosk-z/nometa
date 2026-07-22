import type * as ExifReader from "exifreader";
import type { RawTag } from "./report";

interface TagRecord {
	description?: unknown;
	value?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isBinary(value: unknown): boolean {
	return value instanceof Uint8Array || value instanceof ArrayBuffer;
}

function isHexString(value: string): boolean {
	return /^(?:[0-9a-fA-F]{2}[\s:]*)+$/.test(value);
}

function displayValue(tag: unknown): string | undefined {
	let description: unknown;
	let value: unknown;
	if (isRecord(tag) && ("description" in tag || "value" in tag)) {
		const record = tag as TagRecord;
		description = record.description;
		value = record.value;
	} else {
		value = tag;
	}

	if (isBinary(value)) {
		return undefined;
	}

	const text: string =
		typeof description === "string" && description.length > 0
			? description
			: value === undefined || value === null
				? ""
				: String(value);
	if (text.length === 0) {
		return undefined;
	}
	if (isHexString(text) && text.length > 200) {
		return `${text.slice(0, 200)}…`;
	}
	return text;
}

/** Build a display-safe inventory of every non-binary expanded ExifReader tag. */
export function buildAllTags(tags: ExifReader.ExpandedTags): RawTag[] {
	const result: RawTag[] = [];
	for (const [group, groupValue] of Object.entries(
		tags as unknown as Record<string, unknown>,
	)) {
		if (group === "Thumbnail" || group === "errors" || !isRecord(groupValue)) {
			continue;
		}
		for (const [key, tag] of Object.entries(groupValue)) {
			const value = displayValue(tag);
			if (value === undefined) {
				continue;
			}
			result.push({ group, key, label: key, value });
		}
	}
	return result;
}
