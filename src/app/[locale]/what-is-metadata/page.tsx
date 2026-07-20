import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { ArticleShell, ProseSection } from "@/components/seo-page";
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

	return (
		<ArticleShell eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")}>
			<ProseSection title={t("sections.images.title")}>
				<p>{t("sections.images.body")}</p>
			</ProseSection>
			<ProseSection title={t("sections.documents.title")}>
				<p>{t("sections.documents.body")}</p>
			</ProseSection>
			<ProseSection title={t("sections.pdfs.title")}>
				<p>{t("sections.pdfs.body")}</p>
			</ProseSection>
			<ProseSection title={t("sections.sharing.title")}>
				<p>{t("sections.sharing.body")}</p>
				<div className="flex flex-wrap gap-3 pt-2">
					<Link
						href="/what-is-exif"
						className="rounded-control border border-line-strong bg-surface-2 px-4 py-2.5 text-sm font-medium text-text hover:bg-surface-hover"
					>
						{t("exifLink")}
					</Link>
					<Link
						href="/#file-panel"
						className="rounded-control bg-accent px-4 py-2.5 text-sm font-medium text-accent-text hover:bg-accent-hover"
					>
						{t("toolLink")}
					</Link>
				</div>
			</ProseSection>
		</ArticleShell>
	);
}
