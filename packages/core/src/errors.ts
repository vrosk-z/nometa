export type CoreErrorCode =
	| "UNSUPPORTED_FORMAT"
	| "NO_SOI"
	| "MALFORMED_INPUT"
	| "UNEXPECTED_EOF"
	| "TRUNCATED_SEGMENT"
	| "INVALID_SEGMENT_LENGTH"
	// Container formats (PDF/DOCX):
	| "ENCRYPTED"
	| "ZIP_BOMB"
	| "INVALID_STRUCTURE"
	// Metadata editing:
	| "INVALID_EDIT_VALUE"
	| "EDIT_UNSUPPORTED";

/**
 * Typed error for all core failures. Every parser boundary throws this with a
 * machine-readable `code` instead of leaking a raw RangeError or TypeError, so
 * callers (UI, REST) can branch on a stable, locale-neutral identifier.
 */
export class CoreError extends Error {
	readonly code: CoreErrorCode;

	constructor(code: CoreErrorCode, message: string) {
		super(message);
		this.name = "CoreError";
		this.code = code;
	}
}
