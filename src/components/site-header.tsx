"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useSyncExternalStore } from "react";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import {
	COLOR_STORAGE_KEY,
	COLOR_THEMES,
	type ColorTheme,
	DEFAULT_COLOR_THEME,
	isColorTheme,
	isPolarity,
	type Polarity,
	THEME_STORAGE_KEY,
} from "@/lib/theme";

const themeMediaQuery = "(prefers-color-scheme: dark)";

const COLOR_LABEL_KEYS: Record<
	ColorTheme,
	"colorOrange" | "colorBlue" | "colorGreen"
> = {
	orange: "colorOrange",
	blue: "colorBlue",
	green: "colorGreen",
};

function readStoredTheme(): Polarity | null {
	try {
		const stored = localStorage.getItem(THEME_STORAGE_KEY);
		return stored !== null && isPolarity(stored) ? stored : null;
	} catch {
		return null;
	}
}

function readStoredColor(): ColorTheme | null {
	try {
		const stored = localStorage.getItem(COLOR_STORAGE_KEY);
		return stored !== null && isColorTheme(stored) ? stored : null;
	} catch {
		return null;
	}
}

function currentTheme(): Polarity {
	return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function currentColor(): ColorTheme {
	const color = document.documentElement.dataset.color;
	return color !== undefined && isColorTheme(color)
		? color
		: DEFAULT_COLOR_THEME;
}

function setStoredTheme(theme: Polarity): void {
	try {
		localStorage.setItem(THEME_STORAGE_KEY, theme);
	} catch {
		// Storage can be unavailable in restricted contexts.
	}
}

function setStoredColor(color: ColorTheme): void {
	try {
		localStorage.setItem(COLOR_STORAGE_KEY, color);
	} catch {
		// Storage can be unavailable in restricted contexts.
	}
}

function applyColor(color: ColorTheme): void {
	setStoredColor(color);
	document.documentElement.dataset.color = color;
}

function subscribeToAppearance(onStoreChange: () => void): () => void {
	const root = document.documentElement;
	const media = window.matchMedia(themeMediaQuery);
	const syncAttributes = (): boolean => {
		let repaired = false;
		const nextTheme = readStoredTheme() ?? (media.matches ? "dark" : "light");
		if (root.dataset.theme !== nextTheme) {
			root.dataset.theme = nextTheme;
			repaired = true;
		}
		const nextColor = readStoredColor() ?? DEFAULT_COLOR_THEME;
		if (root.dataset.color !== nextColor) {
			root.dataset.color = nextColor;
			repaired = true;
		}
		return repaired;
	};
	const observer = new MutationObserver(() => {
		// Next.js re-applies the [locale] layout defaults on locale switches;
		// restore the saved or OS appearance before notifying subscribers.
		if (syncAttributes()) return;
		onStoreChange();
	});
	observer.observe(root, {
		attributes: true,
		attributeFilter: ["data-theme", "data-color"],
	});
	syncAttributes();
	const handleMediaChange = () => {
		if (readStoredTheme() === null) {
			root.dataset.theme = media.matches ? "dark" : "light";
		}
		onStoreChange();
	};
	media.addEventListener("change", handleMediaChange);
	return () => {
		observer.disconnect();
		media.removeEventListener("change", handleMediaChange);
	};
}

function serverTheme(): Polarity {
	return "dark";
}

function serverColor(): ColorTheme {
	return DEFAULT_COLOR_THEME;
}

export function SiteHeader() {
	const t = useTranslations("Header");
	const locale = useLocale();
	const pathname = usePathname();
	const router = useRouter();
	const theme = useSyncExternalStore(
		subscribeToAppearance,
		currentTheme,
		serverTheme,
	);
	const color = useSyncExternalStore(
		subscribeToAppearance,
		currentColor,
		serverColor,
	);
	const nextTheme: Polarity = theme === "dark" ? "light" : "dark";

	useEffect(() => {
		const root = document.documentElement;
		const syncThemeColor = () => {
			const canvas = getComputedStyle(root).getPropertyValue("--canvas").trim();
			if (!canvas) return;
			const existing = document.querySelector('meta[name="theme-color"]');
			const meta =
				existing instanceof HTMLMetaElement
					? existing
					: document.createElement("meta");
			if (!(existing instanceof HTMLMetaElement)) {
				meta.name = "theme-color";
				document.head.append(meta);
			}
			meta.content = canvas;
		};
		syncThemeColor();
		const observer = new MutationObserver(syncThemeColor);
		observer.observe(root, {
			attributes: true,
			attributeFilter: ["data-theme", "data-color"],
		});
		return () => observer.disconnect();
	}, []);

	function toggleTheme(): void {
		setStoredTheme(nextTheme);
		document.documentElement.dataset.theme = nextTheme;
	}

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
								onClick={() => {
									const search = window.location.search;
									const hash = window.location.hash;
									router.replace(`${pathname}${search}${hash}`, {
										locale: loc,
										scroll: false,
									});
								}}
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
					<button
						type="button"
						className="color-swatch theme-toggle"
						aria-label={t(
							nextTheme === "dark" ? "themeToggleDark" : "themeToggleLight",
						)}
						title={t(
							nextTheme === "dark" ? "themeToggleDark" : "themeToggleLight",
						)}
						onClick={toggleTheme}
					>
						<span className="color-dot theme-dot" aria-hidden="true" />
					</button>
				</div>
			</div>
		</header>
	);
}
