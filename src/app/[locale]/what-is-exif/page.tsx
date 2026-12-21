import { redirect } from "@/i18n/navigation";
import type { Locale } from "@/i18n/routing";

type Props = { params: Promise<{ locale: Locale }> };

export default async function WhatIsExifRedirect({ params }: Props) {
	const { locale } = await params;
	redirect({ href: "/what-is-metadata", locale });
}
