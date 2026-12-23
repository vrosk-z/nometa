import type { EditableKey, Format } from "@nometa/core";

const IMAGE_COMMON_EDITABLE_KEYS: readonly EditableKey[] = [
	"author.name",
	"author.title",
	"author.copyright",
	"description",
	"title",
	"subject",
	"headline",
	"credit",
	"source",
	"contact",
	"device.make",
	"device.model",
	"device.lens",
	"device.serial",
	"device.lensSerial",
	"software",
	"timestamp.original",
	"timestamp.digitized",
	"timestamp.modified",
	"timestamp.created",
	"gps.position",
	"location.city",
	"location.sublocation",
	"location.state",
	"location.country",
	"location.countryCode",
];

const IMAGE_EDITABLE_KEYS: Record<
	"jpeg" | "png" | "webp",
	readonly EditableKey[]
> = {
	jpeg: [...IMAGE_COMMON_EDITABLE_KEYS, "comment"],
	png: [...IMAGE_COMMON_EDITABLE_KEYS, "comment", "disclaimer"],
	webp: IMAGE_COMMON_EDITABLE_KEYS,
};

const PDF_EDITABLE_KEYS: readonly EditableKey[] = [
	"author.name",
	"title",
	"subject",
	"keywords",
	"software.creator",
	"software.producer",
	"timestamp.original",
	"timestamp.modified",
];

const DOCX_EDITABLE_KEYS: readonly EditableKey[] = [
	"author.name",
	"title",
	"subject",
	"keywords",
	"description",
	"timestamp.original",
	"timestamp.modified",
	"lastModifiedBy",
	"revision",
	"lastPrinted",
	"category",
	"contentStatus",
	"company",
	"manager",
	"application",
	"appVersion",
	"totalTime",
	"template",
	"hyperlinkBase",
];

export const EDITABLE_KEYS: readonly EditableKey[] = [
	...new Set<EditableKey>([
		...IMAGE_COMMON_EDITABLE_KEYS,
		"comment",
		"disclaimer",
		...PDF_EDITABLE_KEYS,
		...DOCX_EDITABLE_KEYS,
	]),
];

/** Reader-emitted keys that map onto a canonical {@link EditableKey}. */
const FORMAT_ALIASES: Partial<
	Record<Format, Readonly<Record<string, EditableKey>>>
> = {
	jpeg: { keywords: "subject" },
	png: { keywords: "subject" },
	webp: { keywords: "subject" },
	pdf: {
		"timestamp.creation": "timestamp.original",
		"timestamp.modification": "timestamp.modified",
	},
	docx: {
		creator: "author.name",
		created: "timestamp.original",
		modified: "timestamp.modified",
	},
};

export function editableFields(format: Format): readonly EditableKey[] {
	if (format === "jpeg" || format === "png" || format === "webp") {
		return IMAGE_EDITABLE_KEYS[format];
	}
	return format === "pdf" ? PDF_EDITABLE_KEYS : DOCX_EDITABLE_KEYS;
}

export function isEditableKey(key: string): key is EditableKey {
	if (key.startsWith("custom.") && key.length > "custom.".length) {
		return true;
	}
	return EDITABLE_KEYS.some((candidate) => candidate === key);
}

/**
 * Resolve a reader entry key for `format` to the canonical key accepted by
 * `@nometa/core` `edit()`, or null when the field is not editable.
 */
export function resolveEditableKey(
	format: Format,
	key: string,
	entryId?: string,
): EditableKey | null {
	if (
		key === "custom" &&
		(format === "pdf" || format === "docx") &&
		entryId?.startsWith("custom.") &&
		entryId.length > "custom.".length
	) {
		return entryId as EditableKey;
	}
	const alias = FORMAT_ALIASES[format]?.[key];
	const candidate: string = alias ?? key;
	if (!isEditableKey(candidate)) return null;
	return editableFields(format).includes(candidate) ? candidate : null;
}
