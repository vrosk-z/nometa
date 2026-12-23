import { Zip, ZipPassThrough } from "fflate";
import { uniqueZipEntryNames } from "./zip-names";

export interface ZipFileInput {
	name: string;
	bytes: Uint8Array;
}

/**
 * Build a stored (uncompressed) ZIP with deterministic unique entry names.
 *
 * fflate's zipSync() walks its input dictionary through a plain `{}` internally,
 * so a filename like `__proto__` mutates that object instead of producing a
 * ZIP member. The streaming Zip API keeps entries in an array, so it preserves
 * every name; ZipPassThrough matches zipSync's level 0 (stored) mode.
 */
export function buildZipArchive(files: readonly ZipFileInput[]): Uint8Array {
	const names = uniqueZipEntryNames(files.map((file) => file.name));
	const chunks: Uint8Array[] = [];
	let failure: Error | null = null;
	const archive = new Zip((error, data) => {
		if (error) {
			failure = error;
			return;
		}
		chunks.push(data.slice());
	});

	files.forEach((file, index) => {
		const name = names[index];
		if (name === undefined) {
			throw new Error("ZIP entry name mapping is incomplete.");
		}
		const entry = new ZipPassThrough(name);
		archive.add(entry);
		entry.push(file.bytes, true);
	});
	archive.end();
	if (failure) {
		throw failure;
	}

	let total = 0;
	for (const chunk of chunks) {
		total += chunk.length;
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
}
