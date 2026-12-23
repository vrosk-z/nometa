import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function collectLeafKeys(value: unknown, prefix: string, keys: string[]): void {
	if (typeof value === "string") {
		keys.push(prefix);
		return;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`Message ${prefix || "<root>"} must be a string or object`);
	}
	for (const [key, child] of Object.entries(value)) {
		collectLeafKeys(child, prefix === "" ? key : `${prefix}.${key}`, keys);
	}
}

function messageKeys(locale: string): string[] {
	const url = new URL(`../../messages/${locale}.json`, import.meta.url);
	const parsed: unknown = JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
	const keys: string[] = [];
	collectLeafKeys(parsed, "", keys);
	return keys.sort();
}

describe("i18n messages", () => {
	it("keeps English and Russian key parity", () => {
		expect(messageKeys("ru")).toEqual(messageKeys("en"));
	});

	it("defines the header color theme controls in both locales", () => {
		const required = [
			"Header.colorThemeGroup",
			"Header.colorThemeAria",
			"Header.colorOrange",
			"Header.colorBlue",
			"Header.colorGreen",
			"Header.themeToggleDark",
			"Header.themeToggleLight",
		];
		for (const locale of ["en", "ru"]) {
			expect(messageKeys(locale)).toEqual(expect.arrayContaining(required));
		}
	});
});
