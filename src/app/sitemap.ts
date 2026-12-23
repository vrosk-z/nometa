import type { MetadataRoute } from "next";
import { PAGE_PATHS, pageUrl } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
	return PAGE_PATHS.map((path) => ({
		url: pageUrl(path),
		changeFrequency: path === "" ? ("weekly" as const) : ("monthly" as const),
		priority: path === "" ? 1 : 0.8,
		alternates: {
			languages: {
				en: pageUrl(path),
				ru: pageUrl(path),
			},
		},
	}));
}
