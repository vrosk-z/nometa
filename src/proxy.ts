import { type NextRequest, NextResponse } from "next/server";
import { resolveRequestLocale } from "@/i18n/locale";
import { LOCALE_COOKIE_NAME } from "@/i18n/routing";

export default function proxy(request: NextRequest): NextResponse {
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
