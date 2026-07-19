import type { FormatModule } from "../format.js";
import { startsWithBytes } from "../format.js";
import { verifyJpeg } from "../verify.js";
import { inspectJpeg } from "./read.js";
import { stripJpeg } from "./strip.js";

/** SOI marker: every JPEG starts with FF D8. */
const JPEG_SIGNATURE = [0xff, 0xd8] as const;

export const jpegModule: FormatModule = {
	format: "jpeg",
	detect: (bytes) => startsWithBytes(bytes, JPEG_SIGNATURE),
	inspect: (bytes) => inspectJpeg(bytes),
	strip: (bytes, options) => stripJpeg(bytes, options),
	verify: (bytes) => verifyJpeg(bytes),
};
