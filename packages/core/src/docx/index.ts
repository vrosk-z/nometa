import { unzipSync } from "fflate";
import type { FormatModule } from "../format";
import { contentTypesIdentifyWordprocessing, hasZipMagic, PART } from "./ooxml";
import { inspectDocx } from "./read";
import { stripDocx } from "./strip";
import { verifyDocx } from "./verify";
import { writeDocx } from "./write";

/**
 * DOCX / OOXML format module. A DOCX is an OPC package (a ZIP) whose signature
 * is the ZIP local-file-header magic plus a `word/document.xml` member. Since
 * DOCX is the only ZIP format in the registry, that pair is a definitive match.
 */

/** Upper bound for the only member detection may inflate (`[Content_Types].xml`). */
const MAX_CONTENT_TYPES_BYTES = 1024 * 1024;

/**
 * Cheap, throw-free detection: ZIP magic first, then a central-directory probe
 * for `word/document.xml`. A ZIP lacking the document still counts as DOCX when
 * its content types declare a WordprocessingML part: inspect() then reports the
 * missing mandatory part as INVALID_STRUCTURE instead of UNSUPPORTED_FORMAT.
 * Any unzip failure means "not our format".
 */
function detectDocx(bytes: Uint8Array): boolean {
	if (!hasZipMagic(bytes)) {
		return false;
	}
	try {
		let found = false;
		const files = unzipSync(bytes, {
			filter: (info) => {
				if (info.name === PART.document) {
					found = true;
				}
				// Only the tiny content-types part is ever extracted, and only up
				// to a sane size; everything else stays compressed.
				return (
					info.name === PART.contentTypes &&
					info.originalSize <= MAX_CONTENT_TYPES_BYTES
				);
			},
		});
		if (found) {
			return true;
		}
		const contentTypes = files[PART.contentTypes];
		return (
			contentTypes !== undefined &&
			contentTypesIdentifyWordprocessing(contentTypes)
		);
	} catch {
		return false;
	}
}

export const docxModule: FormatModule = {
	format: "docx",
	detect: detectDocx,
	inspect: (bytes) => inspectDocx(bytes),
	strip: (bytes, options) => stripDocx(bytes, options),
	write: (bytes, fields, options) => writeDocx(bytes, fields, options),
	verify: (cleaned) => verifyDocx(cleaned),
};
