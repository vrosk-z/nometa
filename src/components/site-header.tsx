"use client";

import { Moon, Sun } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useSyncExternalStore } from "react";
import { Link, usePathname, useRouter } from "@/i18n/navigation";

type Theme = "dark" | "light";

const themeMediaQuery = "(prefers-color-scheme: dark)";

function readStoredTheme(): Theme | null {
	try {
		const stored = localStorage.getItem("theme");
		return stored === "dark" || stored === "light" ? stored : null;
	} catch {
		return null;
	}
}

function currentTheme(): Theme {
	return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function subscribeToTheme(onStoreChange: () => void): () => void {
	const media = window.matchMedia(themeMediaQuery);
	const expectedTheme = (): Theme =>
		readStoredTheme() ?? (media.matches ? "dark" : "light");
	const observer = new MutationObserver(() => {
		// Next.js re-applies the [locale] layout's default data-theme="dark" on
		// locale switches; restore the saved or OS theme before paint.
		const expected = expectedTheme();
		if (document.documentElement.dataset.theme !== expected) {
			document.documentElement.dataset.theme = expected;
			return;
		}
		onStoreChange();
	});
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["data-theme"],
	});
	const handleMediaChange = () => {
		const stored = readStoredTheme();
		if (!stored) {
			document.documentElement.dataset.theme = media.matches ? "dark" : "light";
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
		try {
			localStorage.setItem("theme", nextTheme);
		} catch {
			// Ignore storage errors in restricted contexts.
		}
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
