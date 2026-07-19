const linkGroups = [
	{
		label: "Product",
		links: ["Inspect metadata", "Clean files"],
	},
	{
		label: "About",
		links: ["Privacy", "File support"],
	},
] as const;

export function SiteFooter() {
	return (
		<footer className="border-line border-t bg-surface">
			<div className="mx-auto grid w-[min(1280px,calc(100vw-48px))] gap-10 py-10 sm:grid-cols-[1fr_auto] sm:py-12">
				<div>
					<p className="text-sm font-medium text-text">Maralys Meta</p>
					<p className="mt-2 max-w-xs text-sm leading-6 text-muted">
						Files never leave your browser.
					</p>
				</div>
				<nav className="grid grid-cols-2 gap-12" aria-label="Footer">
					{linkGroups.map((group) => (
						<div key={group.label}>
							<p className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
								{group.label}
							</p>
							<ul className="mt-3 space-y-2">
								{group.links.map((link) => (
									<li key={link}>
										<a
											href="#file-panel"
											className="rounded-small text-sm text-muted hover:text-text"
										>
											{link}
										</a>
									</li>
								))}
							</ul>
						</div>
					))}
				</nav>
			</div>
		</footer>
	);
}
