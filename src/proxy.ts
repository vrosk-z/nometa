import { type NextRequest, NextResponse } from "next/server";
import { resolveRequestLocale } from "@/i18n/locale";
import { isLocale, LOCALE_COOKIE_NAME, type Locale } from "@/i18n/routing";

const LEGACY_PREFIX = /^\/(en|ru)(?=\/|$)/i;

function cleanLegacyPath(pathname: string, prefixLength: number): string {
	const rest = pathname.slice(prefixLength);
	if (rest === "" || rest === "/") return "/";
	return rest.startsWith("/") ? rest : `/${rest}`;
}

function redirectLegacyPrefix(
	request: NextRequest,
	locale: Locale,
	prefixLength: number,
): NextResponse {
	const target = request.nextUrl.clone();
	target.pathname = cleanLegacyPath(request.nextUrl.pathname, prefixLength);
	const response = NextResponse.redirect(target);
	response.cookies.set(LOCALE_COOKIE_NAME, locale, {
		path: "/",
		maxAge: 60 * 60 * 24 * 365,
		sameSite: "lax",
	});
	return response;
}

export default function proxy(request: NextRequest): NextResponse {
	const legacyMatch = LEGACY_PREFIX.exec(request.nextUrl.pathname);
	if (legacyMatch) {
		const locale = legacyMatch[1].toLowerCase();
		if (isLocale(locale)) {
			return redirectLegacyPrefix(request, locale, legacyMatch[0].length);
		}
	}

	const locale = resolveRequestLocale(
		request.cookies.get(LOCALE_COOKIE_NAME)?.value,
		request.headers.get("accept-language"),
	);
	const response = NextResponse.next();
	response.headers.set("Content-Language", locale);
	return response;
}

export const config = {
	matcher: "/((?!api|_next|_vercel|.*\\..*).*)",
};
