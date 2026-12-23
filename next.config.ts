import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

export type SecurityHeader = { key: string; value: string };

// Pages resolve the locale per request (cookie or Accept-Language), so
// per-request CSP nonces could be adopted later. 'unsafe-inline' covers the
// inline theme bootstrap script, Next's inline RSC payload, and inline style
// attributes; scripts still cannot load from other origins and
// object/embed/frame injection is blocked.
const CONTENT_SECURITY_POLICY = [
	"default-src 'self'",
	"script-src 'self' 'unsafe-inline'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob:",
	"font-src 'self'",
	"worker-src 'self' blob:",
	"connect-src 'self'",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'none'",
].join("; ");

function contentSecurityPolicy(dev: boolean): string {
	const scriptSrc = dev
		? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
		: "script-src 'self' 'unsafe-inline'";
	return CONTENT_SECURITY_POLICY.replace(
		"script-src 'self' 'unsafe-inline'",
		scriptSrc,
	);
}

export function securityHeaders(
	options: { dev?: boolean } = {},
): SecurityHeader[] {
	const dev = options.dev ?? process.env.NODE_ENV === "development";
	return [
		{ key: "Content-Security-Policy", value: contentSecurityPolicy(dev) },
		{ key: "X-Content-Type-Options", value: "nosniff" },
		{ key: "X-Frame-Options", value: "DENY" },
		{ key: "Referrer-Policy", value: "no-referrer" },
		{
			key: "Permissions-Policy",
			value: "camera=(), microphone=(), geolocation=()",
		},
	];
}

const nextConfig: NextConfig = {
	output: "standalone",
	poweredByHeader: false,
	transpilePackages: ["@nometa/core"],
	async headers() {
		return [
			{
				source: "/:path*",
				headers: securityHeaders(),
			},
		];
	},
};

export default withNextIntl(nextConfig);
