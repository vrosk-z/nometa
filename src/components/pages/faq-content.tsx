"use client";

import { useTranslations } from "next-intl";
import { PortfolioLink } from "@/components/portfolio-link";
import { ArticleShell, FaqJsonLd, FaqSection } from "@/components/seo-page";
import { Link } from "@/i18n/navigation";

const REPO_URL = "https://github.com/vrosk-z/nometa";

const STACK_TAGS = [
	"Next.js 16",
	"React 19",
	"TypeScript",
	"Tailwind CSS 4",
	"next-intl",
	"Web Workers",
	"ExifReader",
	"pdf-lib",
	"fflate",
	"@xmldom/xmldom",
	"zod",
	"Vitest",
	"Biome",
] as const;

export function FaqContent() {
	const t = useTranslations("FaqPage");
	const tFooter = useTranslations("Footer");
	const faq = Array.from({ length: 8 }, (_, index) => index + 1).map(
		(number) => ({
			question: t(`questions.q${number}`),
			answer: t(`questions.a${number}`),
		}),
	);

	return (
		<ArticleShell title={t("title")} lead={t("lead")}>
			<section className="rounded-card bg-surface p-5 sm:p-6">
				<h2 className="font-display text-2xl font-medium tracking-[-0.012em] text-text">
					{t("about.title")}
				</h2>
				<p className="mt-3 text-sm leading-7 text-muted">{t("about.body")}</p>
				<div className="mt-4 flex flex-wrap gap-1.5">
					{STACK_TAGS.map((tag) => (
						<span
							key={tag}
							className="rounded-small bg-surface-2 px-2 py-0.5 font-mono text-xs text-muted"
						>
							{tag}
						</span>
					))}
				</div>
				<div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-line border-t pt-4 text-sm">
					<span className="text-faint">{t("about.license")}</span>
					<div className="flex flex-wrap items-center gap-x-4 gap-y-1">
						<PortfolioLink className="text-muted hover:text-text">
							{tFooter("portfolio")}
						</PortfolioLink>
						<a
							href="https://t.me/vrosk"
							target="_blank"
							rel="noopener noreferrer"
							className="text-muted hover:text-text"
						>
							t.me/vrosk
						</a>
						<a
							href={REPO_URL}
							target="_blank"
							rel="noopener noreferrer"
							className="font-medium text-accent underline decoration-accent-soft underline-offset-4 hover:decoration-accent"
						>
							{t("about.github")}
						</a>
					</div>
				</div>
			</section>
			<FaqSection items={faq} />
			<FaqJsonLd items={faq} />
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
