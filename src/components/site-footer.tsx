"use client";

import { useTranslations } from "next-intl";
import { PortfolioLink } from "@/components/portfolio-link";

export function SiteFooter() {
	const t = useTranslations("Footer");

	return (
		<footer className="mt-auto bg-bg text-[13px] text-faint">
			<div className="mx-auto flex w-[min(1200px,calc(100vw-48px))] flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-line py-6">
				<p className="text-muted">
					<span className="font-medium text-text">{t("productName")}</span>
					<span className="mx-2 text-faint" aria-hidden="true">
						·
					</span>
					<span>{t("tagline")}</span>
				</p>
				<div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
					<PortfolioLink className="text-muted transition-colors hover:text-text">
						{t("portfolio")}
					</PortfolioLink>
					<a
						href="https://github.com/vrosk-z/nometa"
						target="_blank"
						rel="noopener noreferrer"
						className="text-muted transition-colors hover:text-text"
					>
						{t("github")}
					</a>
					<a
						href="https://t.me/vrosk"
						target="_blank"
						rel="noopener noreferrer"
						className="text-muted transition-colors hover:text-text"
					>
						Telegram
					</a>
					<p>{t("demoNotice")}</p>
				</div>
			</div>
		</footer>
	);
}
