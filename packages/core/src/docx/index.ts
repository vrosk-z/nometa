import { unzipSync } from "fflate";
import type { FormatModule } from "../format.js";
import { hasZipMagic, PART } from "./ooxml.js";
import { inspectDocx } from "./read.js";
import { stripDocx } from "./strip.js";
import { verifyDocx } from "./verify.js";

/**
 * DOCX / OOXML format module. A DOCX is an OPC package (a ZIP) whose signature
 * is the ZIP local-file-header magic plus a `word/document.xml` member. Since
 * DOCX is the only ZIP format in the registry, that pair is a definitive match.
 */

/**
 * Cheap, throw-free detection: ZIP magic first, then a single central-directory
 * probe for `word/document.xml`. Any unzip failure means "not our format".
 */
function detectDocx(bytes: Uint8Array): boolean {
	if (!hasZipMagic(bytes)) {
		return false;
	}
	try {
		let found = false;
		unzipSync(bytes, {
			filter: (info) => {
				if (info.name === PART.document) {
					found = true;
				}
				// Never extract during detection: return false for every member.
				return false;
			},
		});
		return found;
	} catch {
		return false;
	}
}

export const docxModule: FormatModule = {
	format: "docx",
	detect: detectDocx,
	inspect: (bytes) => inspectDocx(bytes),
	strip: (bytes, options) => stripDocx(bytes, options),
	verify: (cleaned) => verifyDocx(cleaned),
};
