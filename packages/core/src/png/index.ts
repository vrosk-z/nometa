import type { FormatModule } from "../format.js";
import { startsWithBytes } from "../format.js";
import { PNG_SIGNATURE } from "./chunks.js";
import { inspectPng } from "./read.js";
import { stripPng } from "./strip.js";
import { verifyPng } from "./verify.js";

export const pngModule: FormatModule = {
	format: "png",
	detect: (bytes) => startsWithBytes(bytes, PNG_SIGNATURE),
	inspect: (bytes) => {
		const { entries } = inspectPng(bytes);
		return { entries };
	},
	strip: (bytes, options) =>
		stripPng(bytes, { keepTimestamps: options.keepTimestamps }),
	verify: (bytes) => verifyPng(bytes),
};
