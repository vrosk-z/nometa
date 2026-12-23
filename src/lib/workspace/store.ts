import type { CleanReceipt, EditableKey, MetadataReport } from "@nometa/core";
import { WorkerPool } from "../worker/pool";

export type FileStatus =
	| "queued"
	| "reading"
	| "inspected"
	| "applying"
	| "edited"
	| "cleaning"
	| "cleaned"
	| "error";

export type FieldErrors = Partial<Record<string, string>>;

export type PendingEdit = {
	key: EditableKey;
	kind: "written" | "kept";
	value: string;
};

export type PendingEdits = Record<string, PendingEdit>;

export type FileItem = {
	id: string;
	file: File;
	status: FileStatus;
	report?: MetadataReport;
	receipt?: CleanReceipt;
	outputBytes?: Uint8Array;
	outputReport?: MetadataReport;
	pendingEdits?: PendingEdits;
	fieldErrors?: FieldErrors;
	error?: { code: string; message: string };
	expanded: boolean;
};

export type WorkspaceSnapshot = {
	readonly items: readonly FileItem[];
	readonly notice: string | null;
};

const SERVER_SNAPSHOT: WorkspaceSnapshot = {
	items: [],
	notice: null,
};

let snapshot: WorkspaceSnapshot = SERVER_SNAPSHOT;
let nextFileId = 0;
let pool: WorkerPool | null = null;
const listeners = new Set<() => void>();

function emit(next: WorkspaceSnapshot): void {
	snapshot = next;
	for (const listener of listeners) {
		listener();
	}
}

export function subscribeWorkspace(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function getWorkspaceSnapshot(): WorkspaceSnapshot {
	return snapshot;
}

export function getServerWorkspaceSnapshot(): WorkspaceSnapshot {
	return SERVER_SNAPSHOT;
}

export function getWorkspacePool(): WorkerPool {
	// Lazy so importing this module during SSR never instantiates Web Workers.
	if (!pool) {
		pool = new WorkerPool();
	}
	return pool;
}

export function createWorkspaceItems(files: File[]): FileItem[] {
	const created = files.map((file) => {
		nextFileId += 1;
		return {
			id: `file-${nextFileId}`,
			file,
			status: "queued" as const,
			expanded: false,
		};
	});
	// New uploads go on top; existing workspace items stay below in order.
	emit({ ...snapshot, items: [...created, ...snapshot.items] });
	return created;
}

export function updateWorkspaceItem(
	id: string,
	update: Partial<FileItem>,
): FileItem | undefined {
	let updated: FileItem | undefined;
	const items = snapshot.items.map((item) => {
		if (item.id !== id) return item;
		updated = { ...item, ...update };
		return updated;
	});
	if (updated) {
		emit({ ...snapshot, items });
	}
	return updated;
}

export function removeWorkspaceItem(id: string): void {
	getWorkspacePool().remove(id);
	emit({
		...snapshot,
		items: snapshot.items.filter((item) => item.id !== id),
	});
}

export function setWorkspacePendingEdit(
	id: string,
	entryId: string,
	edit: PendingEdit | undefined,
): void {
	let changed = false;
	const items = snapshot.items.map((item) => {
		if (item.id !== id || item.status !== "inspected") return item;
		changed = true;
		const pendingEdits = { ...item.pendingEdits };
		if (edit) {
			for (const [candidateId, candidate] of Object.entries(pendingEdits)) {
				if (candidate.key === edit.key) delete pendingEdits[candidateId];
			}
			pendingEdits[entryId] = edit;
		} else {
			delete pendingEdits[entryId];
		}
		const fieldErrors = { ...item.fieldErrors };
		delete fieldErrors[entryId];
		return {
			...item,
			pendingEdits:
				Object.keys(pendingEdits).length > 0 ? pendingEdits : undefined,
			fieldErrors:
				Object.keys(fieldErrors).length > 0 ? fieldErrors : undefined,
			error: undefined,
		};
	});
	if (changed) {
		emit({ ...snapshot, items });
	}
}

export function setWorkspaceNotice(notice: string | null): void {
	if (snapshot.notice === notice) return;
	emit({ ...snapshot, notice });
}
