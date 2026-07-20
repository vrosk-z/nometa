import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import {
	ArticleShell,
	FaqJsonLd,
	FaqSection,
	ProseSection,
} from "@/components/seo-page";
import type { Locale } from "@/i18n/routing";
import { localizedMetadata } from "@/lib/site";

type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { locale } = await params;
	const t = await getTranslations({ locale, namespace: "Metadata.exif" });
	return localizedMetadata(
		locale,
		"/what-is-exif",
		t("title"),
		t("description"),
	);
}

export default async function WhatIsExifPage({ params }: Props) {
	const { locale } = await params;
	setRequestLocale(locale);
	const t = await getTranslations("ExifPage");
	const faq = [1, 2, 3, 4].map((number) => ({
		question: t(`faq.q${number}`),
		answer: t(`faq.a${number}`),
	}));

	return (
		<ArticleShell eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")}>
			<FaqJsonLd items={faq} />
			<ProseSection title={t("sections.definition.title")}>
				<p>{t("sections.definition.p1")}</p>
				<p>{t("sections.definition.p2")}</p>
			</ProseSection>
			<ProseSection title={t("sections.privacy.title")}>
				<p>{t("sections.privacy.p1")}</p>
				<p>{t("sections.privacy.p2")}</p>
			</ProseSection>
			<ProseSection title={t("sections.remove.title")}>
				<p>{t("sections.remove.p1")}</p>
				<p>{t("sections.remove.p2")}</p>
			</ProseSection>
			<FaqSection title={t("faqTitle")} items={faq} />
		</ArticleShell>
	);
}
