"use client";

import { FileScan, Languages, Moon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Link, usePathname } from "@/i18n/navigation";

export function SiteHeader() {
	const t = useTranslations("Header");
	const locale = useLocale();
	const pathname = usePathname();
	const nextLocale = locale === "en" ? "ru" : "en";

	return (
		<header className="border-line border-b bg-bg">
			<div className="mx-auto flex min-h-18 w-[min(1280px,calc(100vw-48px))] items-center justify-between gap-4 py-3">
				<Link
					href="/"
					className="flex shrink-0 items-center gap-2.5 rounded-compact text-[15px] font-medium tracking-[-0.01em] text-text"
				>
					<span className="flex size-8 items-center justify-center rounded-compact border border-line-strong bg-surface">
						<FileScan aria-hidden="true" className="size-4 text-accent" />
					</span>
					{t("productName")}
				</Link>

				<nav
					className="hidden items-center gap-5 text-xs text-muted lg:flex"
					aria-label={t("productName")}
				>
					<Link className="rounded-small hover:text-text" href="/">
						{t("tool")}
					</Link>
					<Link className="rounded-small hover:text-text" href="/what-is-exif">
						{t("exif")}
					</Link>
					<Link
						className="rounded-small hover:text-text"
						href="/what-is-metadata"
					>
						{t("metadata")}
					</Link>
					<Link className="rounded-small hover:text-text" href="/faq">
						{t("faq")}
					</Link>
				</nav>

				<div className="flex items-center gap-2">
					<button
						type="button"
						disabled
						aria-label={t("themeSoon")}
						className="flex size-9 cursor-not-allowed items-center justify-center rounded-control border border-line-strong bg-surface text-muted opacity-70"
					>
						<Moon aria-hidden="true" className="size-4" />
					</button>
					<Link
						href={pathname}
						locale={nextLocale}
						hrefLang={nextLocale}
						aria-label={t("languageSwitch")}
						className="flex size-9 items-center justify-center rounded-control border border-line-strong bg-surface text-muted hover:bg-surface-hover hover:text-text"
					>
						<Languages aria-hidden="true" className="size-4" />
					</Link>
				</div>
			</div>
		</header>
	);
}
