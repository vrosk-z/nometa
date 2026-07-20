import "../globals.css";

export default function SpikeLayout({
	children,
}: Readonly<{ children: React.ReactNode }>) {
	return (
		<html lang="en" data-theme="dark">
			<body className="flex min-h-dvh flex-col bg-bg text-text antialiased">
				{children}
			</body>
		</html>
	);
}
