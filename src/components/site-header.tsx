"use client";

import { useLocale, useTranslations } from "next-intl";
import { useLocaleControl } from "@/components/locale-provider";
import { Link } from "@/i18n/navigation";
import {
	applyColor,
	applyTheme,
	useAppearanceColor,
	useAppearanceTheme,
} from "@/lib/appearance-store";
import { COLOR_THEMES, type ColorTheme, type Polarity } from "@/lib/theme";

const COLOR_LABEL_KEYS: Record<
	ColorTheme,
	"colorOrange" | "colorBlue" | "colorGreen"
> = {
	orange: "colorOrange",
	blue: "colorBlue",
	green: "colorGreen",
};

function nextColorTheme(color: ColorTheme): ColorTheme {
	switch (color) {
		case "orange":
			return "blue";
		case "blue":
			return "green";
		case "green":
			return "orange";
	}
}

export function SiteHeader() {
	const t = useTranslations("Header");
	const locale = useLocale();
	const { setLocale } = useLocaleControl();
	const theme = useAppearanceTheme();
	const color = useAppearanceColor();
	const nextTheme: Polarity = theme === "dark" ? "light" : "dark";
	const nextColor = nextColorTheme(color);

	return (
		<header className="bg-bg">
			<div className="mx-auto flex min-h-17 w-[min(1200px,calc(100vw-48px))] flex-wrap items-center justify-between gap-x-5 gap-y-2 py-2.5 sm:flex-nowrap">
				<Link
					href="/"
					className="flex shrink-0 items-center gap-2.5 rounded-small text-[15px] font-medium tracking-[-0.01em] text-text"
				>
					<svg
						viewBox="0 0 5 5"
						width="16"
						height="16"
						aria-hidden="true"
						shapeRendering="crispEdges"
						className="size-4 text-accent"
					>
						<rect x="0" y="0" width="1" height="5" fill="currentColor" />
						<rect x="4" y="0" width="1" height="5" fill="currentColor" />
						<rect x="1" y="1" width="1" height="1" fill="currentColor" />
						<rect x="2" y="2" width="1" height="1" fill="currentColor" />
						<rect x="3" y="1" width="1" height="1" fill="currentColor" />
					</svg>
					{t("productName")}
				</Link>

				<nav
					className="order-3 flex w-full items-center justify-between gap-2 text-xs text-muted sm:order-none sm:w-auto sm:justify-start sm:gap-1 sm:text-sm"
					aria-label={t("productName")}
				>
					<Link
						className="whitespace-nowrap rounded-small px-1 py-1 hover:bg-surface hover:text-text sm:px-3 sm:py-1.5"
						href="/"
					>
						{t("tool")}
					</Link>
					<Link
						className="whitespace-nowrap rounded-small px-1 py-1 hover:bg-surface hover:text-text sm:px-3 sm:py-1.5"
						href="/what-is-metadata"
					>
						{t("metadata")}
					</Link>
					<Link
						className="whitespace-nowrap rounded-small px-1 py-1 hover:bg-surface hover:text-text sm:px-3 sm:py-1.5"
						href="/faq"
					>
						{t("faq")}
					</Link>
					<Link
						className="whitespace-nowrap rounded-small px-1 py-1 hover:bg-surface hover:text-text sm:px-3 sm:py-1.5"
						href="/developers"
					>
						API
					</Link>
				</nav>

				<div className="flex shrink-0 items-center gap-3">
					<fieldset
						className="m-0 inline-flex items-center gap-2 border-0 p-0"
						aria-label={t("languageSelector")}
					>
						{(["en", "ru"] as const).map((loc) => (
							<button
								key={loc}
								type="button"
								aria-pressed={locale === loc}
								onClick={() => setLocale(loc)}
								className={`cursor-pointer border-b-[1.5px] px-0.5 py-1 font-mono text-xs uppercase ${
									locale === loc
										? "border-accent text-text"
										: "border-transparent text-muted hover:text-text"
								}`}
							>
								{loc}
							</button>
						))}
					</fieldset>
					{/* biome-ignore lint/a11y/useSemanticElements: canonical header color switcher is a role=group div */}
					<div
						className="color-switch"
						role="group"
						aria-label={t("colorThemeGroup")}
					>
						{COLOR_THEMES.map((option) => (
							<button
								key={option}
								type="button"
								className="color-swatch"
								data-color={option}
								aria-pressed={color === option}
								aria-label={t("colorThemeAria", {
									color: t(COLOR_LABEL_KEYS[option]),
								})}
								title={t(COLOR_LABEL_KEYS[option])}
								onClick={() => applyColor(option)}
							>
								<span className="color-dot" aria-hidden="true" />
							</button>
						))}
					</div>
					<div className="appearance-controls">
						<button
							type="button"
							className="color-swatch color-cycle"
							data-color={color}
							aria-label={t("colorThemeAria", {
								color: t(COLOR_LABEL_KEYS[nextColor]),
							})}
							title={t(COLOR_LABEL_KEYS[nextColor])}
							onClick={() => applyColor(nextColor)}
						>
							<span className="color-dot" aria-hidden="true" />
						</button>
						<button
							type="button"
							className="color-swatch theme-toggle"
							aria-label={t(
								nextTheme === "dark" ? "themeToggleDark" : "themeToggleLight",
							)}
							title={t(
								nextTheme === "dark" ? "themeToggleDark" : "themeToggleLight",
							)}
							onClick={() => applyTheme(nextTheme)}
						>
							<span className="color-dot theme-dot" aria-hidden="true" />
						</button>
					</div>
				</div>
			</div>
		</header>
	);
}
