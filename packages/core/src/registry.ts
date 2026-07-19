import { docxModule } from "./docx/index.js";
import { CoreError } from "./errors.js";
import type { FormatModule } from "./format.js";
import { jpegModule } from "./jpeg/index.js";
import { pdfModule } from "./pdf/index.js";
import { pngModule } from "./png/index.js";
import { webpModule } from "./webp/index.js";

/**
 * Every supported format module, in detection order. Additional formats
 * (png, webp, pdf, docx) register here — one line each — and get inspect/clean
 * routing for free. Detection is by magic bytes, never by filename or MIME, so
 * a mislabeled upload is still handled correctly.
 */
const MODULES: readonly FormatModule[] = [
	jpegModule,
	pngModule,
	webpModule,
	pdfModule,
	docxModule,
];

/** Find the module that recognizes these bytes, or throw UNSUPPORTED_FORMAT. */
export function resolveModule(bytes: Uint8Array): FormatModule {
	for (const module of MODULES) {
		if (module.detect(bytes)) {
			return module;
		}
	}
	throw new CoreError(
		"UNSUPPORTED_FORMAT",
		"No format module recognizes this file signature.",
	);
}

/** The formats the registry currently supports, for UI/capability display. */
export function supportedFormats(): string[] {
	return MODULES.map((m) => m.format);
}
