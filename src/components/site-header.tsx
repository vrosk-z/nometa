import { FileScan, Languages, Moon } from "lucide-react";

export function SiteHeader() {
	return (
		<header className="border-line border-b bg-bg">
			<div className="mx-auto flex h-18 w-[min(1280px,calc(100vw-48px))] items-center justify-between">
				<a
					href="/"
					className="flex items-center gap-2.5 rounded-compact text-[15px] font-medium tracking-[-0.01em] text-text"
				>
					<span className="flex size-8 items-center justify-center rounded-compact border border-line-strong bg-surface">
						<FileScan aria-hidden="true" className="size-4 text-accent" />
					</span>
					Maralys Meta
				</a>

				<div className="flex items-center gap-2">
					<button
						type="button"
						disabled
						aria-label="Theme switcher coming soon"
						className="flex size-9 cursor-not-allowed items-center justify-center rounded-control border border-line-strong bg-surface text-muted opacity-70"
					>
						<Moon aria-hidden="true" className="size-4" />
					</button>
					<button
						type="button"
						disabled
						aria-label="Language switcher coming soon"
						className="flex size-9 cursor-not-allowed items-center justify-center rounded-control border border-line-strong bg-surface text-muted opacity-70"
					>
						<Languages aria-hidden="true" className="size-4" />
					</button>
				</div>
			</div>
		</header>
	);
}
