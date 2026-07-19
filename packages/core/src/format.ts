import type { Entry, Format, RetainedEntry } from "./report.js";

/** A value that a format module may produce synchronously or asynchronously. */
export type Awaitable<T> = T | Promise<T>;

export interface InspectResult {
	entries: Entry[];
}

export interface StripResult {
	bytes: Uint8Array;
	removed: Entry[];
	retained: RetainedEntry[];
	warnings: string[];
}

export interface VerifyResult {
	verified: boolean;
	/** Privacy-category entries still present in the cleaned bytes. */
	leftovers: Entry[];
}

/**
 * The contract every format implementation fulfils. The registry owns a list of
 * these; the top-level `inspect`/`clean` in index.ts route to one by calling
 * `detect` in registry order. Methods may be async so container formats that
 * rely on async libraries (pdf-lib) fit the same interface as the synchronous
 * byte-surgery formats.
 */
export interface FormatModule {
	format: Format;
	/** Cheap structural/magic-byte test; must not throw on arbitrary input. */
	detect(bytes: Uint8Array): boolean;
	inspect(bytes: Uint8Array): Awaitable<InspectResult>;
	strip(
		bytes: Uint8Array,
		options: { removeC2pa: boolean; keepTimestamps: boolean },
	): Awaitable<StripResult>;
	verify(cleaned: Uint8Array): Awaitable<VerifyResult>;
}

/** True when `bytes` begins with the given byte signature. */
export function startsWithBytes(
	bytes: Uint8Array,
	signature: readonly number[],
): boolean {
	if (bytes.length < signature.length) {
		return false;
	}
	for (let i = 0; i < signature.length; i += 1) {
		if (bytes[i] !== signature[i]) {
			return false;
		}
	}
	return true;
}

/** True when the 4 bytes at `offset` equal the ASCII of `tag` (length 4). */
export function hasAsciiAt(
	bytes: Uint8Array,
	offset: number,
	tag: string,
): boolean {
	if (bytes.length < offset + tag.length) {
		return false;
	}
	for (let i = 0; i < tag.length; i += 1) {
		if (bytes[offset + i] !== tag.charCodeAt(i)) {
			return false;
		}
	}
	return true;
}
