import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { FaqContent } from "@/components/pages/faq-content";
import { getRequestLocale } from "@/i18n/server";
import { localizedMetadata } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
	const locale = await getRequestLocale();
	const t = await getTranslations({ locale, namespace: "Metadata.faq" });
	return localizedMetadata(locale, "/faq", t("title"), t("description"));
}

export default function FaqPage() {
	return <FaqContent />;
}
