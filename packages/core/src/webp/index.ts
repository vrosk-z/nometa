import type { FormatModule } from "../format";
import { hasAsciiAt } from "../format";
import { inspectWebp } from "./read";
import { stripWebp } from "./strip";
import { verifyWebp } from "./verify";
import { writeWebp } from "./write";

/**
 * WebP detection: a RIFF container whose form type is WEBP. Bytes 0-3 are the
 * ASCII "RIFF" magic and bytes 8-11 are "WEBP" (bytes 4-7 are the RIFF size).
 * Must not throw on arbitrary input, so it is a pure byte test.
 */
function detectWebp(bytes: Uint8Array): boolean {
	return hasAsciiAt(bytes, 0, "RIFF") && hasAsciiAt(bytes, 8, "WEBP");
}

export const webpModule: FormatModule = {
	format: "webp",
	detect: detectWebp,
	inspect: (bytes) => inspectWebp(bytes),
	strip: (bytes, options) =>
		stripWebp(bytes, { ...options, orientationStub: true }),
	write: (bytes, fields, options) => writeWebp(bytes, fields, options),
	verify: (bytes) => verifyWebp(bytes),
};
