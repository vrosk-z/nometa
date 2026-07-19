import type { Metadata } from "next";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import "./globals.css";

export const metadata: Metadata = {
	title: "Maralys Meta — see and remove file metadata",
	description:
		"Inspect and clean metadata from your files locally in your browser.",
};

export default function RootLayout({
	children,
}: Readonly<{
	children: React.ReactNode;
}>) {
	return (
		<html lang="en" data-theme="dark">
			<body className="flex min-h-dvh flex-col bg-bg text-text antialiased">
				<SiteHeader />
				{children}
				<SiteFooter />
			</body>
		</html>
	);
}
