"use client";

import { FileScan, Moon, Sun } from "lucide-react";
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
		<header className="bg-bg">
			<div className="mx-auto flex min-h-17 w-[min(1200px,calc(100vw-48px))] flex-wrap items-center justify-between gap-x-5 gap-y-2 py-2.5 sm:flex-nowrap">
				<Link
					href="/"
					className="flex shrink-0 items-center gap-2.5 rounded-small text-[15px] font-medium tracking-[-0.01em] text-text"
				>
					<span className="flex size-8 items-center justify-center rounded-compact bg-surface">
						<FileScan aria-hidden="true" className="size-4 text-accent" />
					</span>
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
					<button
						type="button"
						onClick={toggleTheme}
						aria-label={t(
							nextTheme === "dark" ? "themeToggleDark" : "themeToggleLight",
						)}
						className="flex size-8 cursor-pointer items-center justify-center rounded-small text-muted hover:bg-surface hover:text-text"
					>
						{theme === "dark" ? (
							<Sun aria-hidden="true" className="size-4" />
						) : (
							<Moon aria-hidden="true" className="size-4" />
						)}
					</button>
				</div>
			</div>
		</header>
	);
}
