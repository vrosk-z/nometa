import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";

export async function SiteFooter() {
	const t = await getTranslations("Footer");
	const linkGroups = [
		{
			label: t("product"),
			links: [
				{ label: t("inspect"), href: "/#file-panel" as const },
				{ label: t("clean"), href: "/#file-panel" as const },
				{ label: t("developers"), href: "/developers" as const },
			],
		},
		{
			label: t("learn"),
			links: [
				{ label: t("exif"), href: "/what-is-exif" as const },
				{ label: t("metadata"), href: "/what-is-metadata" as const },
				{ label: t("faq"), href: "/faq" as const },
			],
		},
	] as const;

	return (
		<footer className="border-line border-t bg-surface">
			<div className="mx-auto grid w-[min(1280px,calc(100vw-48px))] gap-10 py-10 sm:grid-cols-[1fr_auto] sm:py-12">
				<div>
					<p className="text-sm font-medium text-text">{t("productName")}</p>
					<p className="mt-2 max-w-xs text-sm leading-6 text-muted">
						{t("tagline")}
					</p>
				</div>
				<nav className="grid grid-cols-2 gap-12" aria-label={t("navigation")}>
					{linkGroups.map((group) => (
						<div key={group.label}>
							<p className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
								{group.label}
							</p>
							<ul className="mt-3 space-y-2">
								{group.links.map((link) => (
									<li key={link.label}>
										<Link
											href={link.href}
											className="rounded-small text-sm text-muted hover:text-text"
										>
											{link.label}
										</Link>
									</li>
								))}
							</ul>
						</div>
					))}
				</nav>
			</div>
		</footer>
	);
}
