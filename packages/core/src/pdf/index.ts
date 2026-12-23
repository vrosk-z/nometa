import type { FormatModule } from "../format";
import { startsWithBytes } from "../format";
import { inspectPdf } from "./read";
import { stripPdf } from "./strip";
import { verifyPdf } from "./verify";
import { writePdf } from "./write";

/** Every PDF begins with "%PDF-" (25 50 44 46 2D). */
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

export const pdfModule: FormatModule = {
	format: "pdf",
	detect: (bytes) => startsWithBytes(bytes, PDF_SIGNATURE),
	inspect: (bytes) => inspectPdf(bytes),
	strip: (bytes, options) => stripPdf(bytes, options),
	write: (bytes, fields, options) => writePdf(bytes, fields, options),
	verify: (bytes, options) => verifyPdf(bytes, options),
};
