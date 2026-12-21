import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import {
	ArticleShell,
	FaqJsonLd,
	FaqSection,
	ProseSection,
} from "@/components/seo-page";
import { Link } from "@/i18n/navigation";
import type { Locale } from "@/i18n/routing";
import { localizedMetadata } from "@/lib/site";

type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { locale } = await params;
	const t = await getTranslations({
		locale,
		namespace: "Metadata.fileMetadata",
	});
	return localizedMetadata(
		locale,
		"/what-is-metadata",
		t("title"),
		t("description"),
	);
}

export default async function WhatIsMetadataPage({ params }: Props) {
	const { locale } = await params;
	setRequestLocale(locale);
	const t = await getTranslations("FileMetadataPage");
	const tExif = await getTranslations("ExifPage");
	const exifFaq = [1, 2, 3, 4].map((number) => ({
		question: tExif(`faq.q${number}`),
		answer: tExif(`faq.a${number}`),
	}));

	return (
		<ArticleShell title={t("title")} lead={t("lead")}>
			<FaqJsonLd items={exifFaq} />
			<ProseSection title={t("sections.images.title")}>
				<p>{t("sections.images.body")}</p>
			</ProseSection>
			<ProseSection title={t("sections.documents.title")}>
				<p>{t("sections.documents.body")}</p>
			</ProseSection>
			<ProseSection title={t("sections.pdfs.title")}>
				<p>{t("sections.pdfs.body")}</p>
			</ProseSection>
			<ProseSection title={tExif("sections.definition.title")}>
				<p>{tExif("sections.definition.p1")}</p>
				<p>{tExif("sections.definition.p2")}</p>
			</ProseSection>
			<ProseSection title={tExif("sections.privacy.title")}>
				<p>{tExif("sections.privacy.p1")}</p>
				<p>{tExif("sections.privacy.p2")}</p>
			</ProseSection>
			<ProseSection title={tExif("sections.remove.title")}>
				<p>{tExif("sections.remove.p1")}</p>
				<p>{tExif("sections.remove.p2")}</p>
			</ProseSection>
			<FaqSection title={tExif("faqTitle")} items={exifFaq} />
			<ProseSection title={t("sections.sharing.title")}>
				<p>{t("sections.sharing.body")}</p>
				<div className="pt-2">
					<Link
						href="/#file-panel"
						className="inline-flex rounded-control bg-accent px-5 py-2.5 text-sm font-medium text-accent-text hover:bg-accent-hover"
					>
						{t("toolLink")}
					</Link>
				</div>
			</ProseSection>
		</ArticleShell>
	);
}
