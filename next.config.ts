import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

export type SecurityHeader = { key: string; value: string };

// Pages are statically prerendered (generateStaticParams + dynamicParams =
// false), so per-request CSP nonces are not available without forcing dynamic
// rendering. 'unsafe-inline' covers the beforeInteractive theme bootstrap
// Script, Next's inline RSC payload, and inline style attributes; scripts
// still cannot load from other origins and object/embed/frame injection is
// blocked. Revisit nonces if the pages ever become dynamic.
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

export function securityHeaders(): SecurityHeader[] {
	return [
		{ key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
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
