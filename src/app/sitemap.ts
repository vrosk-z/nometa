import type { MetadataRoute } from "next";
import { routing } from "@/i18n/routing";
import { localizedUrl, PAGE_PATHS } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
	return PAGE_PATHS.flatMap((path) =>
		routing.locales.map((locale) => ({
			url: localizedUrl(locale, path),
			changeFrequency: path === "" ? ("weekly" as const) : ("monthly" as const),
			priority: path === "" ? 1 : 0.8,
			alternates: {
				languages: Object.fromEntries(
					routing.locales.map((alternateLocale) => [
						alternateLocale,
						localizedUrl(alternateLocale, path),
					]),
				),
			},
		})),
	);
}
