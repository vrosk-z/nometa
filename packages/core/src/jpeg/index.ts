import type { FormatModule } from "../format";
import { startsWithBytes } from "../format";
import { verifyJpeg } from "../verify";
import { inspectJpeg } from "./read";
import { stripJpeg } from "./strip";
import { writeJpeg } from "./write";

/** SOI marker: every JPEG starts with FF D8. */
const JPEG_SIGNATURE = [0xff, 0xd8] as const;

export const jpegModule: FormatModule = {
	format: "jpeg",
	detect: (bytes) => startsWithBytes(bytes, JPEG_SIGNATURE),
	inspect: (bytes) => inspectJpeg(bytes),
	strip: (bytes, options) => stripJpeg(bytes, options),
	write: (bytes, fields, options) => writeJpeg(bytes, fields, options),
	verify: (bytes) => verifyJpeg(bytes),
};
