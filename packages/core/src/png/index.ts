import type { FormatModule } from "../format";
import { startsWithBytes } from "../format";
import { PNG_SIGNATURE } from "./chunks";
import { inspectPng } from "./read";
import { stripPng } from "./strip";
import { verifyPng } from "./verify";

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
