"use client";

import { useEffect, useState } from "react";

export default function WorkerSpikePage() {
	const [result, setResult] = useState("waiting");

	useEffect(() => {
		const worker = new Worker(new URL("./echo.worker.ts", import.meta.url), {
			type: "module",
		});

		worker.addEventListener("message", (event: MessageEvent<string>) => {
			setResult(event.data);
		});
		worker.addEventListener("error", (event) => {
			setResult(`worker-error:${event.message}`);
		});
		worker.postMessage("ping");

		return () => worker.terminate();
	}, []);

	return (
		<main className="mx-auto flex w-[min(1280px,calc(100vw-48px))] flex-1 items-center justify-center py-24">
			<section className="rounded-card border border-line-strong bg-surface p-8">
				<h1 className="text-xl font-medium">Production worker spike</h1>
				<p className="mt-3 font-mono text-sm text-muted" id="worker-result">
					{result}
				</p>
			</section>
		</main>
	);
}
