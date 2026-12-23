import { defineRouting } from "next-intl/routing";

export const routing = defineRouting({
	locales: ["en", "ru"],
	defaultLocale: "en",
	localePrefix: "never",
});

export type Locale = (typeof routing.locales)[number];

export const LOCALE_COOKIE_NAME = "NEXT_LOCALE";
export const LOCALE_STORAGE_KEY = "vrosk.locale.v1";

export function isLocale(value: string): value is Locale {
	return value === "en" || value === "ru";
}
