import type {
	CleanOptions,
	CleanReceipt,
	FieldEdit,
	MetadataReport,
} from "@nometa/core";
import type { WorkerRequest, WorkerResponse } from "./protocol";

const MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_BATCH_BYTES = 1024 * 1024 * 1024;

export class WorkerTaskError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = "WorkerTaskError";
		this.code = code;
	}
}

type PendingTask = {
	request: WorkerRequest;
	ownerId: string;
	bytes: number;
	onStart?: () => void;
	resolve: (response: WorkerResponse) => void;
	reject: (error: unknown) => void;
};

type WorkerSlot = {
	worker: Worker;
	current?: PendingTask;
};

function workerCount(): number {
	if (typeof navigator === "undefined") {
		return 2;
	}
	return navigator.hardwareConcurrency >= 8 ? 4 : 2;
}

export class WorkerPool {
	private readonly queue: PendingTask[] = [];
	private readonly slots: WorkerSlot[] = [];
	private reservedBytes = 0;
	private sequence = 0;

	inspect(
		file: File,
		ownerId: string,
		onStart?: () => void,
	): Promise<MetadataReport> {
		return this.enqueue(
			{ kind: "inspect", id: this.nextId(), file },
			file.size,
			ownerId,
			onStart,
		).then((response) => {
			if (response.kind !== "inspected") {
				throw new WorkerTaskError(
					"PROCESSING_ERROR",
					"Unexpected worker response.",
				);
			}
			return response.report;
		});
	}

	clean(
		file: File,
		ownerId: string,
		options?: CleanOptions,
	): Promise<{
		bytes: Uint8Array;
		receipt: CleanReceipt;
		report: MetadataReport;
	}> {
		return this.enqueue(
			{ kind: "clean", id: this.nextId(), file, options },
			file.size,
			ownerId,
		).then((response) => {
			if (response.kind !== "cleaned") {
				throw new WorkerTaskError(
					"PROCESSING_ERROR",
					"Unexpected worker response.",
				);
			}
			return {
				bytes: response.bytes,
				receipt: response.receipt,
				report: response.report,
			};
		});
	}

	edit(
		file: File,
		fields: FieldEdit[],
		ownerId: string,
		options?: CleanOptions,
	): Promise<{
		bytes: Uint8Array;
		receipt: CleanReceipt;
		report: MetadataReport;
	}> {
		return this.enqueue(
			{ kind: "edit", id: this.nextId(), file, fields, options },
			file.size,
			ownerId,
		).then((response) => {
			if (response.kind !== "edited") {
				throw new WorkerTaskError(
					"PROCESSING_ERROR",
					"Unexpected worker response.",
				);
			}
			return {
				bytes: new Uint8Array(response.bytes),
				receipt: response.receipt,
				report: response.report,
			};
		});
	}

	zip(files: Array<{ name: string; bytes: Uint8Array }>): Promise<Uint8Array> {
		return this.enqueue(
			{ kind: "zip", id: this.nextId(), files },
			files.reduce((sum, file) => sum + file.bytes.byteLength, 0),
			"zip",
		).then((response) => {
			if (response.kind !== "zipped") {
				throw new WorkerTaskError(
					"PROCESSING_ERROR",
					"Unexpected worker response.",
				);
			}
			return response.bytes;
		});
	}

	remove(ownerId: string): boolean {
		let removed = false;

		const queueIndex = this.queue.findIndex((task) => task.ownerId === ownerId);
		if (queueIndex >= 0) {
			const [task] = this.queue.splice(queueIndex, 1);
			this.reservedBytes -= task.bytes;
			task.reject(
				new WorkerTaskError("CANCELLED", "Processing was cancelled."),
			);
			removed = true;
		}

		// A file can already be dispatched to a worker (not just queued); that
		// in-flight work must be cancelled too, or the slot stays occupied.
		const slotIndex = this.slots.findIndex(
			(slot) => slot.current?.ownerId === ownerId,
		);
		if (slotIndex >= 0) {
			const slot = this.slots[slotIndex];
			const task = slot.current;
			slot.worker.terminate();
			this.slots.splice(slotIndex, 1);
			if (task) {
				this.reservedBytes -= task.bytes;
				task.reject(
					new WorkerTaskError("CANCELLED", "Processing was cancelled."),
				);
			}
			removed = true;
		}

		if (removed) {
			this.ensureWorkers();
			this.pump();
		}
		return removed;
	}

	terminate(): void {
		for (const slot of this.slots) {
			slot.worker.terminate();
			if (slot.current) {
				slot.current.reject(
					new WorkerTaskError("CANCELLED", "Processing was cancelled."),
				);
			}
		}
		for (const task of this.queue.splice(0)) {
			task.reject(
				new WorkerTaskError("CANCELLED", "Processing was cancelled."),
			);
		}
		this.slots.length = 0;
		this.reservedBytes = 0;
	}

	private enqueue(
		request: WorkerRequest,
		bytes: number,
		ownerId: string,
		onStart?: () => void,
	): Promise<WorkerResponse> {
		if (bytes > MAX_FILE_BYTES && request.kind !== "zip") {
			return Promise.reject(
				new WorkerTaskError(
					"FILE_TOO_LARGE",
					"Files must be 256 MB or smaller.",
				),
			);
		}
		if (this.reservedBytes + bytes > MAX_BATCH_BYTES) {
			return Promise.reject(
				new WorkerTaskError(
					"BATCH_TOO_LARGE",
					"This batch exceeds the 1 GB memory limit.",
				),
			);
		}

		this.reservedBytes += bytes;
		return new Promise<WorkerResponse>((resolve, reject) => {
			this.queue.push({ request, ownerId, bytes, onStart, resolve, reject });
			this.ensureWorkers();
			this.pump();
		});
	}

	private ensureWorkers(): void {
		while (this.slots.length < workerCount()) {
			const worker = new Worker(new URL("./meta.worker.ts", import.meta.url), {
				type: "module",
			});
			const slot: WorkerSlot = { worker };
			worker.addEventListener(
				"message",
				(event: MessageEvent<WorkerResponse>) => {
					this.finish(slot, event.data);
				},
			);
			worker.addEventListener("error", (event) => {
				const current = slot.current;
				slot.worker.terminate();
				this.slots.splice(this.slots.indexOf(slot), 1);
				if (current) {
					this.reservedBytes -= current.bytes;
					slot.current = undefined;
					current.reject(
						new WorkerTaskError(
							"WORKER_ERROR",
							event.message || "A worker stopped unexpectedly.",
						),
					);
				}
				this.ensureWorkers();
				this.pump();
			});
			worker.addEventListener("messageerror", () => {
				if (slot.current) {
					this.reservedBytes -= slot.current.bytes;
					slot.current.reject(
						new WorkerTaskError(
							"WORKER_ERROR",
							"Worker message could not be deserialized.",
						),
					);
					slot.current = undefined;
					this.pump();
				}
			});
			this.slots.push(slot);
		}
	}

	private pump(): void {
		for (const slot of this.slots) {
			if (slot.current || this.queue.length === 0) {
				continue;
			}
			const task = this.queue.shift();
			if (!task) {
				continue;
			}
			slot.current = task;
			task.onStart?.();
			slot.worker.postMessage(task.request);
		}
	}

	private finish(slot: WorkerSlot, response: WorkerResponse): void {
		const task = slot.current;
		if (!task || task.request.id !== response.id) {
			return;
		}
		slot.current = undefined;
		this.reservedBytes -= task.bytes;
		if (response.kind === "error") {
			task.reject(new WorkerTaskError(response.code, response.message));
		} else {
			task.resolve(response);
		}
		this.pump();
	}

	private nextId(): string {
		this.sequence += 1;
		return `task-${this.sequence}`;
	}
}
