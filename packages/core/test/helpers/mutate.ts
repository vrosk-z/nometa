import { readFileSync } from "node:fs";

export interface MutationFixture {
	name: string;
	format: "jpeg" | "png" | "webp" | "pdf" | "docx";
	bytes: Uint8Array;
}

/**
 * Small, metadata-rich valid fixture per supported format. Fuzz/property tests
 * mutate these so their magic bytes, pagination, animations, ICC profiles, etc.
 * exercise deep parser paths instead of failing at format detection.
 */
export const MUTATION_FIXTURES: readonly MutationFixture[] = [
	{
		name: "jpeg/generated/everything.jpg",
		format: "jpeg",
		bytes: new Uint8Array(
			readFileSync(
				new URL("../fixtures/jpeg/generated/everything.jpg", import.meta.url),
			),
		),
	},
	{
		name: "png/everything.png",
		format: "png",
		bytes: new Uint8Array(
			readFileSync(new URL("../fixtures/png/everything.png", import.meta.url)),
		),
	},
	{
		name: "webp/everything.webp",
		format: "webp",
		bytes: new Uint8Array(
			readFileSync(
				new URL("../fixtures/webp/everything.webp", import.meta.url),
			),
		),
	},
	{
		name: "pdf/everything.pdf",
		format: "pdf",
		bytes: new Uint8Array(
			readFileSync(new URL("../fixtures/pdf/everything.pdf", import.meta.url)),
		),
	},
	{
		name: "docx/everything.docx",
		format: "docx",
		bytes: new Uint8Array(
			readFileSync(
				new URL("../fixtures/docx/everything.docx", import.meta.url),
			),
		),
	},
];

export interface MutationResult {
	bytes: Uint8Array;
	ops: string[];
}

const INTERESTING_BYTES = [0x00, 0xff, 0x7f, 0x80, 0x0d, 0x0a];

function nextRandom(state: { value: number }): number {
	let x = state.value;
	x ^= x << 13;
	x ^= x >>> 17;
	x ^= x << 5;
	state.value = x >>> 0;
	return state.value;
}

function insertAt(base: Uint8Array, pos: number, inserted: Uint8Array) {
	const out = new Uint8Array(base.length + inserted.length);
	out.set(base.subarray(0, pos), 0);
	out.set(inserted, pos);
	out.set(base.subarray(pos), pos + inserted.length);
	return out;
}

/**
 * Deterministic structure-aware-ish byte mutator. Same `(input, seed)` always
 * yields the same bytes and op log, so a fast-check counterexample or fuzzer
 * seed is directly reproducible.
 */
export function mutateBytes(input: Uint8Array, seed: number): MutationResult {
	const state = { value: seed >>> 0 || 0x9e3779b9 };
	const rand = () => nextRandom(state);
	let bytes = input.slice();
	const ops: string[] = [];
	const rounds = 1 + (rand() % 3);

	for (let round = 0; round < rounds; round += 1) {
		const op = rand() % 7;
		if (op === 0 && bytes.length > 0) {
			const idx = rand() % bytes.length;
			bytes[idx] = (bytes[idx] as number) ^ (1 << (rand() % 8));
			ops.push(`flip@${idx}`);
		} else if (op === 1 && bytes.length > 0) {
			const count = 1 + (rand() % Math.min(4, bytes.length));
			const positions: number[] = [];
			for (let i = 0; i < count; i += 1) {
				const idx = rand() % bytes.length;
				bytes[idx] = INTERESTING_BYTES[rand() % INTERESTING_BYTES.length] ?? 0;
				positions.push(idx);
			}
			ops.push(`overwrite@${positions.join(".")}`);
		} else if (op === 2 && bytes.length > 8) {
			const cut = 1 + (rand() % (bytes.length - 1));
			bytes = bytes.slice(0, cut);
			ops.push(`truncate@${cut}`);
		} else if (op === 3) {
			const length = 1 + (rand() % 16);
			const inserted = new Uint8Array(length);
			for (let i = 0; i < length; i += 1) inserted[i] = rand() & 0xff;
			const pos = bytes.length === 0 ? 0 : rand() % (bytes.length + 1);
			bytes = insertAt(bytes, pos, inserted);
			ops.push(`insert@${pos}+${length}`);
		} else if (op === 4 && bytes.length > 8) {
			const pos = rand() % bytes.length;
			const length = 1 + (rand() % Math.min(16, bytes.length - pos));
			const out = new Uint8Array(bytes.length - length);
			out.set(bytes.subarray(0, pos), 0);
			out.set(bytes.subarray(pos + length), pos);
			bytes = out;
			ops.push(`delete@${pos}-${length}`);
		} else if (op === 5) {
			const length = 1 + (rand() % 24);
			const appended = new Uint8Array(length);
			for (let i = 0; i < length; i += 1) appended[i] = rand() & 0xff;
			bytes = insertAt(bytes, bytes.length, appended);
			ops.push(`append+${length}`);
		} else if (op === 6 && bytes.length > 0) {
			const start = rand() % bytes.length;
			const length = 1 + (rand() % Math.min(32, bytes.length - start));
			const slice = bytes.slice(start, start + length);
			const pos = rand() % (bytes.length + 1);
			bytes = insertAt(bytes, pos, slice);
			ops.push(`duplicate@${start}+${length}->${pos}`);
		}
	}

	return { bytes, ops };
}
