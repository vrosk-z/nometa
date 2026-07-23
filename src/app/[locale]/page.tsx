import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { MetadataWorkspace } from "@/components/workspace/metadata-workspace";
import type { Locale } from "@/i18n/routing";
import { localizedMetadata } from "@/lib/site";

type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { locale } = await params;
	const t = await getTranslations({ locale, namespace: "Metadata.home" });
	return localizedMetadata(locale, "", t("title"), t("description"));
}

export default async function Home({ params }: Props) {
	const { locale } = await params;
	setRequestLocale(locale);
	const t = await getTranslations("Landing");

	return (
		<main className="flex-1">
			<section className="mx-auto w-[min(1280px,calc(100vw-48px))] py-16 sm:py-24 lg:py-28">
				<div className="max-w-4xl">
					<p className="font-mono text-[11px] uppercase tracking-[0.14em] text-accent-readable">
						{t("eyebrow")}
					</p>
					<h1 className="mt-5 text-[clamp(2.6rem,7vw,5.75rem)] font-medium leading-[0.98] tracking-[-0.055em] text-text">
						{t("headline")}
						<br />
						<span className="text-muted">{t("headlineMuted")}</span>
					</h1>
					<p className="mt-7 max-w-xl text-base leading-7 text-muted sm:text-lg">
						{t("subtext")}
					</p>
				</div>

				<div className="relative mt-14 overflow-hidden rounded-shell border border-line-strong bg-surface shadow-[var(--shadow-panel)] sm:mt-18">
					<MetadataWorkspace />
				</div>
			</section>
		</main>
	);
}
