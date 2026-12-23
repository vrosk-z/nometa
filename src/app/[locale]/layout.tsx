import { notFound } from "next/navigation";
import { hasLocale, NextIntlClientProvider } from "next-intl";
import { setRequestLocale } from "next-intl/server";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { routing } from "@/i18n/routing";
import { DEFAULT_COLOR_THEME, themeBootstrapScript } from "@/lib/theme";
import "@fontsource/golos-text/cyrillic-400.css";
import "@fontsource/golos-text/cyrillic-500.css";
import "@fontsource/golos-text/latin-400.css";
import "@fontsource/golos-text/latin-500.css";
import "@fontsource/jetbrains-mono/cyrillic-400.css";
import "@fontsource/jetbrains-mono/cyrillic-500.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/spectral/cyrillic-400.css";
import "@fontsource/spectral/cyrillic-500.css";
import "@fontsource/spectral/latin-400.css";
import "@fontsource/spectral/latin-500.css";
import "../globals.css";

export function generateStaticParams() {
	return routing.locales.map((locale) => ({ locale }));
}

export const dynamicParams = false;

const THEME_BOOTSTRAP_SCRIPT = themeBootstrapScript();

export default async function LocaleLayout({
	children,
	params,
}: Readonly<{
	children: React.ReactNode;
	params: Promise<{ locale: string }>;
}>) {
	const { locale } = await params;
	if (!hasLocale(routing.locales, locale)) notFound();

	setRequestLocale(locale);

	return (
		<html
			lang={locale}
			data-theme="dark"
			data-color={DEFAULT_COLOR_THEME}
			suppressHydrationWarning
		>
			<head>
				{/* Default Graphite Blue dark canvas; SiteHeader syncs it to --canvas. */}
				<meta name="theme-color" content="#0e1114" />
				{/* Parser-blocking inline script applies stored/hash appearance before paint. */}
				<script id="theme-init">{THEME_BOOTSTRAP_SCRIPT}</script>
			</head>
			<body className="flex min-h-dvh flex-col bg-bg text-text antialiased">
				<NextIntlClientProvider>
					<SiteHeader />
					{children}
					<SiteFooter />
				</NextIntlClientProvider>
			</body>
		</html>
	);
}
