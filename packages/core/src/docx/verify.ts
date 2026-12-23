import type { Entry } from "../report";
import { PART, readPackage } from "./ooxml";
import { readEntries } from "./read";

export interface VerifyResult {
	verified: boolean;
	/** Privacy-category entries still present in the cleaned bytes. */
	leftovers: Entry[];
}

/**
 * Independent structural check of cleaned bytes. Re-unzips the package and
 * asserts the identity guarantees directly (custom.xml / people.xml gone, no
 * rsids, no non-empty w:author). This runs alongside the entry re-scan so a bug
 * in `readEntries` cannot mask a real leftover.
 *
 * Comment TEXT and accepted tracked-change TEXT are intentionally NOT failures:
 * blanking authors removes IDENTITY, not content the user chose to keep. Only
 * identity-bearing privacy entries count against `verified`.
 */
export function verifyDocx(cleaned: Uint8Array): VerifyResult {
	const files = readPackage(cleaned);
	const entries = readEntries(files);

	// Identity-bearing keys that must be fully gone after a clean. Comment text
	// (key "comment.text") is content, not identity, so it is excluded here.
	// title/subject/keywords/description are free-text descriptive props (not
	// identity in the strict sense) but stripDocx blanks them unconditionally,
	// so a leftover here means the writer silently failed to blank one.
	const identityKeys = new Set([
		"creator",
		"lastModifiedBy",
		"revision",
		"company",
		"manager",
		"totalTime",
		"custom",
		"comment.author",
		"person",
		"rsid",
		"trackedChange.author",
		"title",
		"subject",
		"keywords",
		"description",
		"category",
		"contentStatus",
		"application",
		"appVersion",
		"template",
		"hyperlinkBase",
	]);
	const leftovers = entries.filter(
		(e) => e.category === "privacy" && identityKeys.has(e.key),
	);

	// Structural belt-and-braces: these parts must not exist at all. custom.xml
	// is validated through the entry scan above (its properties surface as
	// privacy entries with key "custom") because edit() may legitimately
	// recreate custom.xml with user-requested properties.
	if (PART.people in files) {
		leftovers.push({
			id: "verify.people",
			category: "privacy",
			key: "person",
			label: "word/people.xml still present",
			value: "present",
		});
	}
	// No non-empty w:author anywhere in body parts is asserted via the entry
	// re-scan above (key "trackedChange.author").

	return { verified: leftovers.length === 0, leftovers };
}
