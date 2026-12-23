import type { FileStatus } from "./store";

/** Pending edits are accepted only while the inspected file awaits action. */
export function shouldAllowEdits(status: FileStatus): boolean {
	return status === "inspected";
}
