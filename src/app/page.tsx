import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { HomeContent } from "@/components/pages/home-content";
import { getRequestLocale } from "@/i18n/server";
import { localizedMetadata } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
	const locale = await getRequestLocale();
	const t = await getTranslations({ locale, namespace: "Metadata.home" });
	return localizedMetadata(locale, "", t("title"), t("description"));
}

export default function Home() {
	return <HomeContent />;
}
