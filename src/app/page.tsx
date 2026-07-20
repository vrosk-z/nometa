import { MetadataWorkspace } from "@/components/workspace/metadata-workspace";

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

				<div className="relative overflow-hidden rounded-shell border border-line-strong bg-surface shadow-[var(--shadow-panel)]">
					<MetadataWorkspace />
				</div>
			</section>
		</main>
	);
}
