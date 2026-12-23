"use client";

import { ArrowLeft } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Link } from "@/i18n/navigation";

type FaqItem = { question: string; answer: string };

export function Breadcrumb() {
	const t = useTranslations("Common");
	return (
		<nav aria-label={t("breadcrumbLabel")}>
			<Link
				href="/"
				className="inline-flex items-center gap-2 rounded-small text-sm text-muted hover:text-text"
			>
				<ArrowLeft aria-hidden="true" className="size-3.5" />
				{t("home")}
			</Link>
		</nav>
	);
}

export function ArticleShell({
	title,
	lead,
	children,
}: {
	title: string;
	lead: string;
	children: ReactNode;
}) {
	return (
		<main className="flex-1">
			<article className="mx-auto w-[min(760px,calc(100vw-48px))] py-14 sm:py-20">
				<Breadcrumb />
				<header className="mt-8 pb-6 sm:pb-8">
					<h1 className="font-display text-[clamp(2.2rem,5vw,3.4rem)] font-medium leading-[1.09] tracking-[-0.015em] text-text">
						{title}
					</h1>
					<p className="mt-5 max-w-2xl text-lg leading-8 text-muted">{lead}</p>
				</header>
				<div className="mt-4 space-y-12 sm:mt-6 sm:space-y-14">{children}</div>
			</article>
		</main>
	);
}

export function ProseSection({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	return (
		<section>
			<h2 className="font-display text-2xl font-medium tracking-[-0.012em] text-text">
				{title}
			</h2>
			<div className="mt-4 space-y-4 text-base leading-7 text-muted">
				{children}
			</div>
		</section>
	);
}

export function FaqSection({
	title,
	items,
}: {
	// Optional: the FAQ page's h1 already names the list, so it skips the
	// section heading instead of repeating the same text twice.
	title?: string;
	items: FaqItem[];
}) {
	return (
		<section className="pt-4 first:pt-0">
			{title ? (
				<h2 className="mb-6 font-display text-2xl font-medium tracking-[-0.012em] text-text">
					{title}
				</h2>
			) : null}
			<div className="space-y-3">
				{items.map((item) => (
					<details
						name="faq"
						className="group rounded-card bg-surface px-6 py-5 transition-colors open:bg-surface-2"
						key={item.question}
					>
						<summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-medium text-text [&::-webkit-details-marker]:hidden">
							<span>{item.question}</span>
							<span
								aria-hidden="true"
								className="shrink-0 text-lg font-normal text-muted transition-transform group-open:rotate-45"
							>
								+
							</span>
						</summary>
						<p className="mt-3 max-w-2xl text-[15px] leading-7 text-muted">
							{item.answer}
						</p>
					</details>
				))}
			</div>
		</section>
	);
}

export function FaqJsonLd({ items }: { items: FaqItem[] }) {
	const schema = {
		"@context": "https://schema.org",
		"@type": "FAQPage",
		mainEntity: items.map((item) => ({
			"@type": "Question",
			name: item.question,
			acceptedAnswer: { "@type": "Answer", text: item.answer },
		})),
	};
	return <script type="application/ld+json">{JSON.stringify(schema)}</script>;
}
