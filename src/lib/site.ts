import type { Metadata } from "next";
import type { Locale } from "@/i18n/routing";

export const PAGE_PATHS = [
	"",
	"/what-is-exif",
	"/what-is-metadata",
	"/faq",
	"/developers",
] as const;
export type PagePath = (typeof PAGE_PATHS)[number];

export function baseUrl(): string {
	return (
		process.env.NEXT_PUBLIC_BASE_URL ?? "https://meta.maralys.com"
	).replace(/\/$/, "");
}

export function localizedUrl(locale: Locale, path: PagePath): string {
	return `${baseUrl()}/${locale}${path}`;
}

export function localizedMetadata(
	locale: Locale,
	path: PagePath,
	title: string,
	description: string,
): Metadata {
	const canonical = localizedUrl(locale, path);
	return {
		title,
		description,
		alternates: {
			canonical,
			languages: {
				en: localizedUrl("en", path),
				ru: localizedUrl("ru", path),
				"x-default": localizedUrl("en", path),
			},
		},
		openGraph: {
			title,
			description,
			type: "website",
			url: canonical,
			siteName: "Maralys Meta",
			locale: locale === "ru" ? "ru_RU" : "en_US",
		},
	};
}
