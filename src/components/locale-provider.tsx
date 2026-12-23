"use client";

import { NextIntlClientProvider, useLocale, useTranslations } from "next-intl";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import { MESSAGES_BY_LOCALE } from "@/i18n/messages";
import { usePathname } from "@/i18n/navigation";
import {
	isLocale,
	LOCALE_COOKIE_NAME,
	LOCALE_STORAGE_KEY,
	type Locale,
} from "@/i18n/routing";

type LocaleContextValue = { setLocale: (locale: Locale) => void };

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function useLocaleControl(): LocaleContextValue {
	const value = useContext(LocaleContext);
	if (value === null) {
		throw new Error("useLocaleControl must be used inside LocaleProvider");
	}
	return value;
}

function persistLocale(locale: Locale): void {
	try {
		localStorage.setItem(LOCALE_STORAGE_KEY, locale);
	} catch {
		// Storage can be unavailable in restricted contexts.
	}
	try {
		// biome-ignore lint/suspicious/noDocumentCookie: synchronous write keeps NEXT_LOCALE aligned before the next server request
		document.cookie = `${LOCALE_COOKIE_NAME}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax`;
	} catch {
		// Cookies can be blocked; the client still switches in place.
	}
}

function readLocaleCookie(): Locale | null {
	const pattern = new RegExp(`(?:^|; )${LOCALE_COOKIE_NAME}=([^;]*)`);
	const match = pattern.exec(document.cookie);
	if (!match) return null;
	let value: string;
	try {
		value = decodeURIComponent(match[1]);
	} catch {
		return null;
	}
	return isLocale(value) ? value : null;
}

type MetadataSegment = "home" | "fileMetadata" | "faq" | "developers";

function metadataSegmentForPath(pathname: string): MetadataSegment | null {
	switch (pathname) {
		case "/":
			return "home";
		case "/what-is-metadata":
			return "fileMetadata";
		case "/faq":
			return "faq";
		case "/developers":
			return "developers";
		default:
			return null;
	}
}

function upsertMeta(
	attribute: "name" | "property",
	key: string,
	content: string,
): void {
	const existing = document.head.querySelector(`meta[${attribute}="${key}"]`);
	const meta =
		existing instanceof HTMLMetaElement
			? existing
			: document.createElement("meta");
	if (!(existing instanceof HTMLMetaElement)) {
		meta.setAttribute(attribute, key);
		document.head.append(meta);
	}
	meta.content = content;
}

function LocaleDocumentSync(): null {
	const locale = useLocale();
	const pathname = usePathname();
	const t = useTranslations("Metadata");
	const segment = metadataSegmentForPath(pathname);

	useEffect(() => {
		document.documentElement.lang = locale;
	}, [locale]);

	useEffect(() => {
		if (segment === null) return;
		const title = t(`${segment}.title`);
		const description = t(`${segment}.description`);
		const applyTitle = () => {
			if (document.title !== title) document.title = title;
		};
		// Next's metadata hydration can restore the server <title> after an
		// initial client-side locale restore; re-assert it if that happens.
		applyTitle();
		const observer = new MutationObserver(applyTitle);
		observer.observe(document.head, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		upsertMeta("name", "description", description);
		upsertMeta("property", "og:title", title);
		upsertMeta("property", "og:description", description);
		upsertMeta("property", "og:locale", locale === "ru" ? "ru_RU" : "en_US");
		upsertMeta("name", "twitter:title", title);
		upsertMeta("name", "twitter:description", description);
		return () => observer.disconnect();
	}, [locale, segment, t]);

	return null;
}

export function LocaleProvider({
	initialLocale,
	children,
}: {
	initialLocale: Locale;
	children: ReactNode;
}) {
	const [locale, setLocaleState] = useState<Locale>(initialLocale);

	const setLocale = useCallback((next: Locale) => {
		setLocaleState(next);
		persistLocale(next);
	}, []);

	useEffect(() => {
		let stored: string | null = null;
		try {
			stored = localStorage.getItem(LOCALE_STORAGE_KEY);
		} catch {
			return;
		}
		if (stored === null || !isLocale(stored)) return;
		const cookieLocale = readLocaleCookie();
		if (cookieLocale !== null) {
			if (cookieLocale !== stored) {
				try {
					localStorage.setItem(LOCALE_STORAGE_KEY, cookieLocale);
				} catch {
					// Storage can be unavailable in restricted contexts.
				}
			}
			if (cookieLocale !== initialLocale) setLocale(cookieLocale);
			return;
		}
		if (stored !== initialLocale) setLocale(stored);
	}, [initialLocale, setLocale]);

	const contextValue = useMemo(() => ({ setLocale }), [setLocale]);

	return (
		<LocaleContext.Provider value={contextValue}>
			<NextIntlClientProvider
				locale={locale}
				messages={MESSAGES_BY_LOCALE[locale]}
				timeZone="UTC"
			>
				<LocaleDocumentSync />
				{children}
			</NextIntlClientProvider>
		</LocaleContext.Provider>
	);
}
