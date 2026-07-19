import { FileUp } from "lucide-react";

export default function Home() {
	return (
		<main className="flex-1">
			<section className="mx-auto w-[min(1280px,calc(100vw-48px))] py-16 sm:py-24 lg:py-28">
				<div className="max-w-4xl">
					<p className="font-mono text-[11px] uppercase tracking-[0.14em] text-accent">
						Local metadata tools
					</p>
					<h1 className="mt-5 text-[clamp(2.6rem,7vw,5.75rem)] font-medium leading-[0.98] tracking-[-0.055em] text-text">
						See what your files reveal.
						<br />
						<span className="text-muted">Remove it here.</span>
					</h1>
					<p className="mt-7 max-w-xl text-base leading-7 text-muted sm:text-lg">
						Inspect hidden metadata and make a clean copy without uploading the
						original.
					</p>
				</div>

				<div
					id="file-panel"
					className="relative mt-14 overflow-hidden rounded-shell border border-line-strong bg-surface shadow-[var(--shadow-panel)] sm:mt-18"
				>
					<div className="flex items-center justify-between border-line border-b px-5 py-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted sm:px-6">
						<span>Inspection field</span>
						<span>Local only</span>
					</div>
					<div className="m-3 flex min-h-72 flex-col items-center justify-center rounded-card border border-dashed border-line-strong bg-bg px-6 text-center sm:m-5 sm:min-h-88">
						<span className="flex size-12 items-center justify-center rounded-control border border-line-strong bg-surface-2 text-accent">
							<FileUp
								aria-hidden="true"
								className="size-5"
								strokeWidth={1.75}
							/>
						</span>
						<p className="mt-5 text-sm font-medium text-text">
							File inspection starts here
						</p>
						<p className="mt-2 text-sm text-muted">Dropzone coming next</p>
					</div>
				</div>
			</section>
		</main>
	);
}
