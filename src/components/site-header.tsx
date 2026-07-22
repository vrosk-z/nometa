"use client";

import { FileScan, Languages, Moon, Sun } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useSyncExternalStore } from "react";
import { Link, usePathname, useRouter } from "@/i18n/navigation";

type Theme = "dark" | "light";

const themeMediaQuery = "(prefers-color-scheme: dark)";

function currentTheme(): Theme {
	return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function subscribeToTheme(onStoreChange: () => void): () => void {
	const media = window.matchMedia(themeMediaQuery);
	const observer = new MutationObserver(onStoreChange);
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["data-theme"],
	});
	const handleMediaChange = (event: MediaQueryListEvent) => {
		// Keep the theme-init script's storage key/semantics: no valid
		// "theme" override means the OS preference should drive the UI live.
		const stored = localStorage.getItem("theme");
		if (stored !== "dark" && stored !== "light") {
			document.documentElement.dataset.theme = event.matches ? "dark" : "light";
		}
		onStoreChange();
	};
	media.addEventListener("change", handleMediaChange);
	return () => {
		observer.disconnect();
		media.removeEventListener("change", handleMediaChange);
	};
}

function serverTheme(): Theme {
	return "dark";
}

export function SiteHeader() {
	const t = useTranslations("Header");
	const locale = useLocale();
	const pathname = usePathname();
	const router = useRouter();
	const theme = useSyncExternalStore(
		subscribeToTheme,
		currentTheme,
		serverTheme,
	);
	const nextTheme: Theme = theme === "dark" ? "light" : "dark";

	function toggleTheme(): void {
		document.documentElement.dataset.theme = nextTheme;
		localStorage.setItem("theme", nextTheme);
	}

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
						onClick={toggleTheme}
						aria-label={t(
							nextTheme === "dark" ? "themeToggleDark" : "themeToggleLight",
						)}
						aria-pressed={theme === "light"}
						className="flex size-9 items-center justify-center rounded-control border border-line-strong bg-surface text-muted hover:bg-surface-hover hover:text-text"
					>
						{theme === "dark" ? (
							<Sun aria-hidden="true" className="size-4" />
						) : (
							<Moon aria-hidden="true" className="size-4" />
						)}
					</button>
					<label className="relative flex size-9 items-center justify-center rounded-control border border-line-strong bg-surface text-muted hover:bg-surface-hover hover:text-text focus-within:shadow-[var(--focus-ring)]">
						<span className="sr-only">{t("languageSelector")}</span>
						<Languages
							aria-hidden="true"
							className="pointer-events-none size-4"
						/>
						<select
							value={locale}
							aria-label={t("languageSelector")}
							className="absolute inset-0 cursor-pointer opacity-0"
							onChange={(event) => {
								const nextLocale = event.target.value === "ru" ? "ru" : "en";
								router.replace(pathname, { locale: nextLocale });
							}}
						>
							<option value="en">English</option>
							<option value="ru">Русский</option>
						</select>
					</label>
				</div>
			</div>
		</header>
	);
}
