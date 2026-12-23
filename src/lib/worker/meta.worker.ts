/// <reference lib="webworker" />

import { CoreError, clean, edit, inspect } from "@nometa/core";
import type { WorkerRequest, WorkerResponse } from "./protocol";
import { buildZipArchive } from "./zip-archive";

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
				const report = await inspect(result.bytes, {
					filename: request.file.name,
				});
				context.postMessage(
					{
						kind: "cleaned",
						id: request.id,
						bytes: result.bytes,
						receipt: result.receipt,
						report,
					} satisfies WorkerResponse,
					{ transfer: [result.bytes.buffer] },
				);
				return;
			}

			if (request.kind === "edit") {
				const bytes = new Uint8Array(await request.file.arrayBuffer());
				const result = await edit(bytes, request.fields, request.options);
				const report = await inspect(result.bytes, {
					filename: request.file.name,
				});
				const editedBytes = result.bytes.slice().buffer;
				context.postMessage(
					{
						kind: "edited",
						id: request.id,
						bytes: editedBytes,
						receipt: result.receipt,
						report,
					} satisfies WorkerResponse,
					{ transfer: [editedBytes] },
				);
				return;
			}

			const archive = buildZipArchive(request.files);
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
