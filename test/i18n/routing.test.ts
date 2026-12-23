import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
	isLocale,
	LOCALE_COOKIE_NAME,
	LOCALE_STORAGE_KEY,
	routing,
} from "../../src/i18n/routing";
import proxy from "../../src/proxy";

function request(
	path: string,
	options: { acceptLanguage?: string; cookie?: string } = {},
): NextRequest {
	const headers = new Headers();
	if (options.acceptLanguage !== undefined) {
		headers.set("accept-language", options.acceptLanguage);
	}
	if (options.cookie !== undefined) {
		headers.set("cookie", options.cookie);
	}
	return new NextRequest(`http://localhost${path}`, { headers });
}

function redirectLocation(response: Response): {
	pathname: string;
	search: string;
} {
	const location = response.headers.get("location");
	if (location === null) throw new Error("Expected a redirect response");
	const url = new URL(location, "http://localhost");
	return { pathname: url.pathname, search: url.search };
}

describe("prefix-free locale routing", () => {
	it("configures unprefixed URLs with en as the default", () => {
		expect(routing.locales).toEqual(["en", "ru"]);
		expect(routing.defaultLocale).toBe("en");
		expect(routing.localePrefix).toBe("never");
		expect(isLocale("en")).toBe(true);
		expect(isLocale("ru")).toBe(true);
		expect(isLocale("de")).toBe(false);
		expect(LOCALE_COOKIE_NAME).toBe("NEXT_LOCALE");
		expect(LOCALE_STORAGE_KEY).toBe("vrosk.locale.v1");
	});

	it("passes clean paths through with the resolved locale header", () => {
		const russian = proxy(
			request("/faq?x=1", { acceptLanguage: "ru-RU,ru;q=0.9,en;q=0.5" }),
		);
		expect(russian.status).toBe(200);
		expect(russian.headers.get("location")).toBeNull();
		expect(russian.headers.get("x-middleware-rewrite")).toBeNull();
		expect(russian.headers.get("content-language")).toBe("ru");

		const english = proxy(
			request("/faq", { acceptLanguage: "en-US,en;q=0.9" }),
		);
		expect(english.headers.get("content-language")).toBe("en");

		const fallback = proxy(
			request("/faq", { acceptLanguage: "de-DE,de;q=0.9" }),
		);
		expect(fallback.headers.get("content-language")).toBe("en");

		const root = proxy(request("/", { acceptLanguage: "ru" }));
		expect(root.status).toBe(200);
		expect(root.headers.get("content-language")).toBe("ru");
	});

	it("lets the NEXT_LOCALE cookie override Accept-Language", () => {
		const fromCookie = proxy(
			request("/faq", {
				acceptLanguage: "ru-RU,ru;q=0.9",
				cookie: `${LOCALE_COOKIE_NAME}=en`,
			}),
		);
		expect(fromCookie.headers.get("content-language")).toBe("en");

		const invalidCookie = proxy(
			request("/faq", {
				acceptLanguage: "en-US,en;q=0.9",
				cookie: `${LOCALE_COOKIE_NAME}=de`,
			}),
		);
		expect(invalidCookie.headers.get("content-language")).toBe("en");
	});

	it("redirects legacy /en and /ru URLs to clean paths and preserves query", () => {
		const ruFaq = proxy(
			request("/ru/faq?x=1", { acceptLanguage: "en-US,en;q=0.9" }),
		);
		expect(ruFaq.status).toBe(307);
		expect(redirectLocation(ruFaq)).toEqual({
			pathname: "/faq",
			search: "?x=1",
		});
		expect(ruFaq.headers.get("set-cookie")).toContain(
			`${LOCALE_COOKIE_NAME}=ru`,
		);

		const enFaq = proxy(request("/en/faq", { acceptLanguage: "en" }));
		expect(enFaq.status).toBe(307);
		expect(redirectLocation(enFaq)).toEqual({ pathname: "/faq", search: "" });

		const ruRoot = proxy(request("/ru", { acceptLanguage: "en" }));
		expect(ruRoot.status).toBe(307);
		expect(redirectLocation(ruRoot)).toEqual({ pathname: "/", search: "" });

		const enRoot = proxy(request("/en", { acceptLanguage: "en" }));
		expect(enRoot.status).toBe(307);
		expect(redirectLocation(enRoot)).toEqual({ pathname: "/", search: "" });
	});
});
