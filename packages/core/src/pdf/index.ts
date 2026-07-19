import type { FormatModule } from "../format.js";
import { startsWithBytes } from "../format.js";
import { inspectPdf } from "./read.js";
import { stripPdf } from "./strip.js";
import { verifyPdf } from "./verify.js";

/** Every PDF begins with "%PDF-" (25 50 44 46 2D). */
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

export const pdfModule: FormatModule = {
	format: "pdf",
	detect: (bytes) => startsWithBytes(bytes, PDF_SIGNATURE),
	inspect: (bytes) => inspectPdf(bytes),
	strip: (bytes, options) => stripPdf(bytes, options),
	verify: (bytes) => verifyPdf(bytes),
};
