import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";

type FaqItem = { question: string; answer: string };

export async function Breadcrumb() {
	const t = await getTranslations("Common");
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
	eyebrow,
	title,
	lead,
	children,
}: {
	eyebrow: string;
	title: string;
	lead: string;
	children: React.ReactNode;
}) {
	return (
		<main className="flex-1">
			<article className="mx-auto w-[min(800px,calc(100vw-48px))] py-14 sm:py-20 lg:py-24">
				<Breadcrumb />
				<header className="mt-12 border-line border-b pb-10 sm:pb-14">
					<p className="font-mono text-[11px] uppercase tracking-[0.14em] text-accent-readable">
						{eyebrow}
					</p>
					<h1 className="mt-5 text-[clamp(2.4rem,7vw,4.8rem)] font-medium leading-[1.02] tracking-[-0.05em] text-text">
						{title}
					</h1>
					<p className="mt-7 max-w-2xl text-lg leading-8 text-muted">{lead}</p>
				</header>
				<div className="mt-12 space-y-12 sm:mt-16 sm:space-y-16">
					{children}
				</div>
			</article>
		</main>
	);
}

export function ProseSection({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<section>
			<h2 className="text-2xl font-medium tracking-[-0.025em] text-text">
				{title}
			</h2>
			<div className="mt-5 space-y-5 text-base leading-8 text-muted">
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
		<section className="border-line border-t pt-12 first:border-t-0 first:pt-0 sm:pt-16">
			{title ? (
				<h2 className="text-2xl font-medium tracking-[-0.025em] text-text">
					{title}
				</h2>
			) : null}
			<div className="mt-6 divide-y divide-line rounded-card border border-line-strong bg-surface px-5 first:mt-0 sm:px-7">
				{items.map((item) => (
					<div className="py-6" key={item.question}>
						<h3 className="text-base font-medium text-text">{item.question}</h3>
						<p className="mt-3 text-sm leading-7 text-muted">{item.answer}</p>
					</div>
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
