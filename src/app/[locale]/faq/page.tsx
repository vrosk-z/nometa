import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { ArticleShell, FaqJsonLd, FaqSection } from "@/components/seo-page";
import { Link } from "@/i18n/navigation";
import type { Locale } from "@/i18n/routing";
import { localizedMetadata } from "@/lib/site";

type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { locale } = await params;
	const t = await getTranslations({ locale, namespace: "Metadata.faq" });
	return localizedMetadata(locale, "/faq", t("title"), t("description"));
}

export default async function FaqPage({ params }: Props) {
	const { locale } = await params;
	setRequestLocale(locale);
	const t = await getTranslations("FaqPage");
	const faq = Array.from({ length: 8 }, (_, index) => index + 1).map(
		(number) => ({
			question: t(`questions.q${number}`),
			answer: t(`questions.a${number}`),
		}),
	);

	return (
		<ArticleShell eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")}>
			<FaqJsonLd items={faq} />
			<FaqSection title={t("title")} items={faq} />
			<div className="flex justify-center">
				<Link
					href="/#file-panel"
					className="rounded-control bg-accent px-5 py-3 text-sm font-medium text-accent-text hover:bg-accent-hover"
				>
					{t("cta")}
				</Link>
			</div>
		</ArticleShell>
	);
}
