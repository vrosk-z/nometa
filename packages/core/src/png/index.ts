import type { FormatModule } from "../format";
import { startsWithBytes } from "../format";
import { PNG_SIGNATURE } from "./chunks";
import { inspectPng } from "./read";
import { stripPng } from "./strip";
import { verifyPng } from "./verify";
import { writePng } from "./write";

export const pngModule: FormatModule = {
	format: "png",
	detect: (bytes) => startsWithBytes(bytes, PNG_SIGNATURE),
	inspect: (bytes) => {
		const { entries, allTags } = inspectPng(bytes);
		return { entries, allTags };
	},
	strip: (bytes, options) =>
		stripPng(bytes, {
			keepTimestamps: options.keepTimestamps,
			orientationStub: true,
		}),
	write: (bytes, fields, options) => writePng(bytes, fields, options),
	verify: (bytes) => verifyPng(bytes),
};
