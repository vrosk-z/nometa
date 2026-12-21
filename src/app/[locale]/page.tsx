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
			<section className="mx-auto w-[min(1200px,calc(100vw-48px))] py-10 sm:py-14 lg:py-16">
				<div className="max-w-3xl">
					<h1 className="font-display text-[clamp(2.35rem,5.5vw,4.25rem)] font-medium leading-[1.07] tracking-[-0.015em] text-text">
						{t("headline")}
						<br />
						<span className="text-muted">{t("headlineMuted")}</span>
					</h1>
					<p className="mt-5 max-w-xl text-base leading-7 text-muted sm:text-lg">
						{t("subtext")}
					</p>
				</div>

				<div className="relative mt-10 sm:mt-12">
					<MetadataWorkspace />
				</div>
			</section>
		</main>
	);
}
