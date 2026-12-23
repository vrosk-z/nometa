import type { EditableKey, Format } from "@nometa/core";

const IMAGE_EDITABLE_KEYS: readonly EditableKey[] = [
	"author.name",
	"author.copyright",
	"description",
	"timestamp.original",
	"timestamp.modified",
	"gps.position",
];

const DOCUMENT_EDITABLE_KEYS: readonly EditableKey[] = [
	"author.name",
	"title",
	"subject",
	"keywords",
	"description",
	"timestamp.original",
	"timestamp.modified",
];

export const EDITABLE_KEYS: readonly EditableKey[] = [
	...new Set<EditableKey>([...IMAGE_EDITABLE_KEYS, ...DOCUMENT_EDITABLE_KEYS]),
];

/** Reader-emitted keys that map onto a canonical {@link EditableKey}. */
const FORMAT_ALIASES: Partial<
	Record<Format, Readonly<Record<string, EditableKey>>>
> = {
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
	return format === "jpeg" || format === "png" || format === "webp"
		? IMAGE_EDITABLE_KEYS
		: DOCUMENT_EDITABLE_KEYS;
}

export function isEditableKey(key: string): key is EditableKey {
	return EDITABLE_KEYS.some((candidate) => candidate === key);
}

/**
 * Resolve a reader entry key for `format` to the canonical key accepted by
 * `@nometa/core` `edit()`, or null when the field is not editable.
 */
export function resolveEditableKey(
	format: Format,
	key: string,
): EditableKey | null {
	const alias = FORMAT_ALIASES[format]?.[key];
	const candidate: string = alias ?? key;
	if (!isEditableKey(candidate)) return null;
	return editableFields(format).includes(candidate) ? candidate : null;
}
