import { cookies, headers } from "next/headers";
import { cache } from "react";
import { resolveRequestLocale } from "./locale";
import { LOCALE_COOKIE_NAME, type Locale } from "./routing";

export const getRequestLocale = cache(async (): Promise<Locale> => {
	const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
	return resolveRequestLocale(
		cookieStore.get(LOCALE_COOKIE_NAME)?.value,
		headerStore.get("accept-language"),
	);
});
