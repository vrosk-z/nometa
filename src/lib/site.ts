import type { Metadata } from "next";
import type { Locale } from "@/i18n/routing";

export const PAGE_PATHS = [
	"",
	"/what-is-metadata",
	"/faq",
	"/developers",
] as const;
export type PagePath = (typeof PAGE_PATHS)[number];

export function baseUrl(): string {
	return (
		process.env.NEXT_PUBLIC_BASE_URL ?? "https://meta.vrosk.duckdns.org"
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
	const ogImage = `${baseUrl()}/og-image.png`;
	return {
		metadataBase: new URL(baseUrl()),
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
			siteName: "NoMeta by vrosk",
			locale: locale === "ru" ? "ru_RU" : "en_US",
			images: [
				{
					url: ogImage,
					width: 1200,
					height: 630,
					alt: "NoMeta by vrosk: inspect and clean file metadata",
				},
			],
		},
		twitter: {
			card: "summary_large_image",
			title,
			description,
			images: [ogImage],
		},
	};
}
