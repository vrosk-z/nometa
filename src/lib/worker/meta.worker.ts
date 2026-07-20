/// <reference lib="webworker" />

import { CoreError, clean, inspect } from "@maralys/core";
import { zipSync } from "fflate";
import type { WorkerRequest, WorkerResponse } from "./protocol";

const context: DedicatedWorkerGlobalScope = self as DedicatedWorkerGlobalScope;

function errorResponse(id: string, error: unknown): WorkerResponse {
	if (error instanceof CoreError) {
		return { kind: "error", id, code: error.code, message: error.message };
	}
	return {
		kind: "error",
		id,
		code: "PROCESSING_ERROR",
		message:
			error instanceof Error
				? error.message
				: "The file could not be processed.",
	};
}

context.addEventListener(
	"message",
	async (event: MessageEvent<WorkerRequest>) => {
		const request = event.data;
		try {
			if (request.kind === "inspect") {
				const bytes = new Uint8Array(await request.file.arrayBuffer());
				const report = await inspect(bytes, { filename: request.file.name });
				context.postMessage({
					kind: "inspected",
					id: request.id,
					report,
				} satisfies WorkerResponse);
				return;
			}

			if (request.kind === "clean") {
				const bytes = new Uint8Array(await request.file.arrayBuffer());
				const result = await clean(bytes, request.options);
				context.postMessage(
					{
						kind: "cleaned",
						id: request.id,
						bytes: result.bytes,
						receipt: result.receipt,
					} satisfies WorkerResponse,
					{ transfer: [result.bytes.buffer] },
				);
				return;
			}

			const archive = zipSync(
				Object.fromEntries(
					request.files.map((file) => [file.name, file.bytes]),
				),
				{ level: 0 },
			);
			context.postMessage(
				{
					kind: "zipped",
					id: request.id,
					bytes: archive,
				} satisfies WorkerResponse,
				{ transfer: [archive.buffer] },
			);
		} catch (error) {
			context.postMessage(errorResponse(request.id, error));
		}
	},
);
