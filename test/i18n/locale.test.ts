import { describe, expect, it } from "vitest";
import {
	parseAcceptLanguage,
	resolveRequestLocale,
} from "../../src/i18n/locale";

describe("parseAcceptLanguage", () => {
	it("matches supported primary language tags", () => {
		expect(parseAcceptLanguage("ru-RU,ru;q=0.9,en;q=0.5")).toBe("ru");
		expect(parseAcceptLanguage("en-US,en;q=0.9")).toBe("en");
		expect(parseAcceptLanguage("RU")).toBe("ru");
	});

	it("honors quality values and skips zero weights", () => {
		expect(parseAcceptLanguage("ru;q=0.4,en;q=0.8")).toBe("en");
		expect(parseAcceptLanguage("ru;q=0,en;q=0.2")).toBe("en");
		expect(parseAcceptLanguage("fr;q=1,ru;q=0.5")).toBe("ru");
		expect(parseAcceptLanguage("ru;q=0,en;q=0")).toBeNull();
	});

	it("ignores unsupported languages, wildcards, and missing headers", () => {
		expect(parseAcceptLanguage("de-DE,de;q=0.9")).toBeNull();
		expect(parseAcceptLanguage("*")).toBeNull();
		expect(parseAcceptLanguage("")).toBeNull();
		expect(parseAcceptLanguage(null)).toBeNull();
	});

	it("ignores malformed quality values", () => {
		expect(parseAcceptLanguage("ru;q=abc,en;q=0.5")).toBe("en");
		expect(parseAcceptLanguage("ru;q=")).toBeNull();
	});
});

describe("resolveRequestLocale", () => {
	it("prefers a valid cookie over Accept-Language", () => {
		expect(resolveRequestLocale("ru", "en-US,en;q=0.9")).toBe("ru");
		expect(resolveRequestLocale("en", "ru-RU,ru;q=0.9")).toBe("en");
	});

	it("falls back from invalid cookies to Accept-Language, then en", () => {
		expect(resolveRequestLocale("de", "ru-RU,ru;q=0.9")).toBe("ru");
		expect(resolveRequestLocale(undefined, "de-DE,de;q=0.9")).toBe("en");
		expect(resolveRequestLocale(undefined, null)).toBe("en");
	});
});
