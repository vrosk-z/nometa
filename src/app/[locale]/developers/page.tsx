import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { ArticleShell } from "@/components/seo-page";
import type { Locale } from "@/i18n/routing";
import { localizedMetadata } from "@/lib/site";

const INSPECT_EXAMPLE = `curl -X POST https://meta.maralys.com/api/v1/inspect \\
  -F "file=@photo.jpg"`;

const CLEAN_EXAMPLE = `curl -X POST https://meta.maralys.com/api/v1/clean \\
  -F "file=@photo.jpg" \\
  --output photo.cleaned.jpg`;

const REPORT_EXAMPLE = `{
  "schemaVersion": "1",
  "policyVersion": "1",
  "format": "jpeg",
  "byteLength": 2489012,
  "entries": [
    {
      "id": "gps.position",
      "category": "privacy",
      "key": "gps.position",
      "label": "GPS position",
      "value": "55.7558, 37.6173",
      "risk": {
        "severity": "high",
        "code": "GPS_EXACT_LOCATION"
      }
    }
  ],
  "riskSummary": { "high": 1, "medium": 0, "low": 0 }
}`;

type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { locale } = await params;
	const t = await getTranslations({ locale, namespace: "Metadata.developers" });
	return localizedMetadata(locale, "/developers", t("title"), t("description"));
}

export default async function DevelopersPage({ params }: Props) {
	const { locale } = await params;
	setRequestLocale(locale);
	const t = await getTranslations("DevelopersPage");

	const endpoints = [
		{
			path: "/api/v1/inspect",
			description: t("endpoints.inspect"),
			example: INSPECT_EXAMPLE,
		},
		{
			path: "/api/v1/clean",
			description: t("endpoints.clean"),
			example: CLEAN_EXAMPLE,
		},
	];

	const errors = [
		["FILE_TOO_LARGE", t("errors.FILE_TOO_LARGE")],
		["RATE_LIMITED", t("errors.RATE_LIMITED")],
		["UNSUPPORTED_FORMAT", t("errors.UNSUPPORTED_FORMAT")],
		["INTERNAL_ERROR", t("errors.INTERNAL_ERROR")],
	] as const;

	return (
		<ArticleShell eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")}>
			<section>
				<h2 className="text-2xl font-medium tracking-[-0.025em] text-text">
					{t("limits.title")}
				</h2>
				<div className="mt-5 rounded-card border border-warning/30 bg-warning/10 p-5 text-sm leading-7 text-muted sm:p-6">
					<p>{t("limits.hosted")}</p>
					<p className="mt-3">{t("limits.reset")}</p>
					<p className="mt-3">{t("limits.single")}</p>
					<a
						href="https://github.com/vrosk-z/maralys-meta-demo"
						className="mt-5 inline-flex rounded-small font-medium text-warning underline decoration-warning/50 underline-offset-4 hover:text-text"
					>
						{t("limits.selfHost")}
					</a>
				</div>
			</section>

			<section>
				<h2 className="text-2xl font-medium tracking-[-0.025em] text-text">
					{t("endpoints.title")}
				</h2>
				<div className="mt-6 space-y-6">
					{endpoints.map((endpoint) => (
						<article
							className="overflow-hidden rounded-card border border-line-strong bg-surface"
							key={endpoint.path}
						>
							<header className="flex flex-wrap items-center gap-3 border-line border-b px-4 py-3 sm:px-5">
								<span className="rounded-pill bg-accent px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-accent-text">
									POST
								</span>
								<code className="font-mono text-sm text-text">
									{endpoint.path}
								</code>
							</header>
							<div className="p-4 sm:p-5">
								<p className="text-sm leading-7 text-muted">
									{endpoint.description}
								</p>
								<p className="mt-5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
									{t("endpoints.curl")}
								</p>
								<pre className="mt-2 overflow-x-auto rounded-compact border border-line-strong bg-code-surface p-4 font-mono text-[12px] leading-6 text-code-text">
									<code>{endpoint.example}</code>
								</pre>
							</div>
						</article>
					))}
				</div>
				<h3 className="mt-8 text-lg font-medium text-text">
					{t("endpoints.reportShape")}
				</h3>
				<pre className="mt-3 overflow-x-auto rounded-card border border-line-strong bg-code-surface p-4 font-mono text-[12px] leading-6 text-code-text sm:p-5">
					<code>{REPORT_EXAMPLE}</code>
				</pre>
			</section>

			<section>
				<h2 className="text-2xl font-medium tracking-[-0.025em] text-text">
					{t("headers.title")}
				</h2>
				<dl className="mt-6 divide-y divide-line rounded-card border border-line-strong bg-surface px-5 sm:px-6">
					<div className="grid gap-2 py-5 sm:grid-cols-[15rem_1fr] sm:gap-6">
						<dt>
							<code className="font-mono text-sm text-code-text">
								X-Maralys-Verified
							</code>
						</dt>
						<dd className="text-sm leading-6 text-muted">
							{t("headers.verified")}
						</dd>
					</div>
					<div className="grid gap-2 py-5 sm:grid-cols-[15rem_1fr] sm:gap-6">
						<dt>
							<code className="font-mono text-sm text-code-text">
								X-Maralys-Removed-Count
							</code>
						</dt>
						<dd className="text-sm leading-6 text-muted">
							{t("headers.removed")}
						</dd>
					</div>
				</dl>
			</section>

			<section>
				<h2 className="text-2xl font-medium tracking-[-0.025em] text-text">
					{t("errors.title")}
				</h2>
				<dl className="mt-6 divide-y divide-line rounded-card border border-line-strong bg-surface px-5 sm:px-6">
					{errors.map(([code, description]) => (
						<div
							className="grid gap-2 py-5 sm:grid-cols-[13rem_1fr] sm:gap-6"
							key={code}
						>
							<dt>
								<code className="font-mono text-xs text-code-text">{code}</code>
							</dt>
							<dd className="text-sm leading-6 text-muted">{description}</dd>
						</div>
					))}
				</dl>
			</section>
		</ArticleShell>
	);
}
