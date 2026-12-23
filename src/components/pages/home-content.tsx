"use client";

import { useTranslations } from "next-intl";
import { MetadataWorkspace } from "@/components/workspace/metadata-workspace";

export function HomeContent() {
	const t = useTranslations("Landing");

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
