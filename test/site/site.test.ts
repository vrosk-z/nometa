import { describe, expect, it } from "vitest";
import robots from "../../src/app/robots";
import sitemap from "../../src/app/sitemap";
import { PORTFOLIO_URL, portfolioUrl } from "../../src/lib/links";
import {
	baseUrl,
	localizedMetadata,
	localizedUrl,
	PAGE_PATHS,
	pageUrl,
} from "../../src/lib/site";
import { COLOR_THEMES, DEFAULT_COLOR_THEME } from "../../src/lib/theme";

const BASE = "https://nometa.vrosk.duckdns.org";

describe("clean site URLs", () => {
	it("uses the vrosk fallback origin", () => {
		expect(baseUrl()).toBe(BASE);
	});

	it("builds prefix-free page URLs shared across locales", () => {
		expect(pageUrl("")).toBe(BASE);
		expect(pageUrl("/faq")).toBe(`${BASE}/faq`);
		for (const locale of ["en", "ru"] as const) {
			for (const path of PAGE_PATHS) {
				expect(localizedUrl(locale, path)).toBe(pageUrl(path));
			}
		}
	});

	it("emits clean canonical, alternate, hreflang, and Open Graph URLs per locale", () => {
		for (const locale of ["en", "ru"] as const) {
			for (const path of PAGE_PATHS) {
				const metadata = localizedMetadata(
					locale,
					path,
					"Page title",
					"Page description",
				);
				const canonical = pageUrl(path);
				expect(metadata.alternates?.canonical).toBe(canonical);
				expect(metadata.alternates?.languages).toEqual({
					en: canonical,
					ru: canonical,
					"x-default": canonical,
				});
				expect(metadata.metadataBase?.toString()).toBe(`${BASE}/`);
				expect(JSON.stringify(metadata)).toContain(`"url":"${canonical}"`);
				expect(
					metadata.openGraph && !Array.isArray(metadata.openGraph)
						? metadata.openGraph.url
						: null,
				).toBe(canonical);
				expect(
					metadata.openGraph && !Array.isArray(metadata.openGraph)
						? metadata.openGraph.locale
						: null,
				).toBe(locale === "ru" ? "ru_RU" : "en_US");
				const serialized = JSON.stringify(metadata);
				expect(serialized).not.toContain(`${BASE}/en`);
				expect(serialized).not.toContain(`${BASE}/ru`);
			}
		}
	});

	it("lists each clean page once in the sitemap with clean alternates", () => {
		const entries = sitemap();
		const expectedUrls = PAGE_PATHS.map((path) => pageUrl(path));
		expect(entries.map((entry) => entry.url)).toEqual(expectedUrls);
		expect(new Set(entries.map((entry) => entry.url)).size).toBe(
			expectedUrls.length,
		);
		for (const entry of entries) {
			expect(entry.alternates?.languages).toEqual({
				en: entry.url,
				ru: entry.url,
			});
		}
		const serialized = JSON.stringify(entries);
		expect(serialized).not.toContain(`${BASE}/en`);
		expect(serialized).not.toContain(`${BASE}/ru`);
	});

	it("points robots.txt at the clean sitemap", () => {
		const result = robots();
		expect(result.sitemap).toBe(`${BASE}/sitemap.xml`);
		expect(result.rules).toEqual({ userAgent: "*", allow: "/" });
	});
});

describe("portfolio links", () => {
	it("carry the active color hash, falling back to blue", () => {
		expect(DEFAULT_COLOR_THEME).toBe("blue");
		expect(portfolioUrl(DEFAULT_COLOR_THEME)).toBe(
			"https://vrosk-z.github.io/#blue",
		);
		for (const color of COLOR_THEMES) {
			expect(portfolioUrl(color)).toBe(`${PORTFOLIO_URL}#${color}`);
		}
	});
});
