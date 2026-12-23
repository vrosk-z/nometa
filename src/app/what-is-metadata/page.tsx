import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { WhatIsMetadataContent } from "@/components/pages/what-is-metadata-content";
import { getRequestLocale } from "@/i18n/server";
import { localizedMetadata } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
	const locale = await getRequestLocale();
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

export default function WhatIsMetadataPage() {
	return <WhatIsMetadataContent />;
}
