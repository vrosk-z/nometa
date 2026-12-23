import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { DevelopersContent } from "@/components/pages/developers-content";
import { getRequestLocale } from "@/i18n/server";
import { localizedMetadata } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
	const locale = await getRequestLocale();
	const t = await getTranslations({ locale, namespace: "Metadata.developers" });
	return localizedMetadata(locale, "/developers", t("title"), t("description"));
}

export default function DevelopersPage() {
	return <DevelopersContent />;
}
