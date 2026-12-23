import { Unzip, UnzipPassThrough, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildZipArchive } from "../../src/lib/worker/zip-archive";

/** Extract every archive entry via fflate's streaming API, keyed by raw name. */
function extractAll(archive: Uint8Array): Map<string, Uint8Array> {
	const files = new Map<string, Uint8Array>();
	const unzip = new Unzip((file) => {
		const parts: Uint8Array[] = [];
		file.ondata = (error, data, final) => {
			if (error) {
				throw error;
			}
			parts.push(data.slice());
			if (final) {
				const total = parts.reduce((sum, part) => sum + part.length, 0);
				const bytes = new Uint8Array(total);
				let offset = 0;
				for (const part of parts) {
					bytes.set(part, offset);
					offset += part.length;
				}
				files.set(file.name, bytes);
			}
		};
		file.start();
	});
	unzip.register(UnzipPassThrough);
	unzip.push(archive, true);
	return files;
}

describe("buildZipArchive", () => {
	it("preserves __proto__ entries instead of mutating a prototype", () => {
		const first = new Uint8Array([1, 2, 3]);
		const second = new Uint8Array([4, 5]);
		const third = new Uint8Array([6]);
		const archive = buildZipArchive([
			{ name: "__proto__", bytes: first },
			{ name: "__proto__", bytes: second },
			{ name: "normal.txt", bytes: third },
		]);

		const extracted = extractAll(archive);
		expect(Array.from(extracted.keys())).toEqual([
			"__proto__",
			"__proto__-2",
			"normal.txt",
		]);
		expect(Array.from(extracted.get("__proto__") ?? [])).toEqual([1, 2, 3]);
		expect(Array.from(extracted.get("__proto__-2") ?? [])).toEqual([4, 5]);
		expect(Array.from(extracted.get("normal.txt") ?? [])).toEqual([6]);

		// fflate's unzipSync also builds its result with a plain object, so the
		// __proto__ payload lands on the result prototype instead of an own key.
		// Accept either layout (upstream fix) while verifying the payload and that
		// no bogus inherited index entries (0/, 1/) leaked into the archive.
		const unzipped = unzipSync(archive);
		const ownProto = Object.getOwnPropertyDescriptor(
			unzipped,
			"__proto__",
		)?.value;
		const protoPayload = ownProto ?? Object.getPrototypeOf(unzipped);
		expect(protoPayload).toBeInstanceOf(Uint8Array);
		if (protoPayload instanceof Uint8Array) {
			expect(Array.from(protoPayload)).toEqual([1, 2, 3]);
		}
		expect(Array.from(unzipped["__proto__-2"] ?? [])).toEqual([4, 5]);
		const keys = Object.keys(unzipped);
		expect(keys).toContain("__proto__-2");
		expect(keys).toContain("normal.txt");
		expect(keys.some((key) => key === "0/" || key === "1/")).toBe(false);
	});

	it("keeps unique names byte-identical and handles an empty batch", () => {
		const payload = new Uint8Array([9, 8, 7]);
		const archive = buildZipArchive([
			{ name: "a.jpg", bytes: payload },
			{ name: "b.jpg", bytes: new Uint8Array([1]) },
		]);
		const extracted = extractAll(archive);
		expect(Array.from(extracted.keys())).toEqual(["a.jpg", "b.jpg"]);
		expect(Array.from(extracted.get("a.jpg") ?? [])).toEqual([9, 8, 7]);

		const empty = extractAll(buildZipArchive([]));
		expect(empty.size).toBe(0);
	});
});
