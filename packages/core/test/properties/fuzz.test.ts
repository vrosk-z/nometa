import { writeFileSync } from "node:fs";
import { it } from "vitest";
import type { FieldEdit } from "../../src/format.js";
import { assertInputContract } from "../helpers/contract.js";
import { MUTATION_FIXTURES, mutateBytes } from "../helpers/mutate.js";

const ITERATIONS = Number.parseInt(process.env.FUZZ_ITERATIONS ?? "120", 10);
const BASE_SEED = Number.parseInt(process.env.FUZZ_SEED ?? "1", 10);

it("mutational fuzz: typed errors, verified clean, sane edited output", async () => {
	if (!Number.isFinite(ITERATIONS) || ITERATIONS < 1) {
		throw new Error(`Invalid FUZZ_ITERATIONS: ${process.env.FUZZ_ITERATIONS}`);
	}
	if (!Number.isFinite(BASE_SEED)) {
		throw new Error(`Invalid FUZZ_SEED: ${process.env.FUZZ_SEED}`);
	}

	for (let i = 0; i < ITERATIONS; i += 1) {
		const fixture =
			MUTATION_FIXTURES[i % MUTATION_FIXTURES.length] ?? MUTATION_FIXTURES[0];
		if (!fixture) throw new Error("No mutation fixtures available.");
		const seed = ((BASE_SEED + i + 1) * 0x9e3779b1) >>> 0;
		const { bytes, ops } = mutateBytes(fixture.bytes, seed);
		const editFields: FieldEdit[] =
			fixture.format === "jpeg" ||
			fixture.format === "png" ||
			fixture.format === "webp"
				? [{ key: "author.name", value: "Fuzz Author" }]
				: [{ key: "title", value: "Fuzz Title" }];
		try {
			await assertInputContract(
				bytes,
				`${fixture.name} iteration=${i} seed=${seed} ops=${ops.join(",")}`,
				editFields,
			);
		} catch (error) {
			const dump = `/tmp/nometa-fuzz-failure-${seed}.bin`;
			writeFileSync(dump, bytes);
			throw new Error(
				`Fuzz failure at iteration=${i} fixture=${fixture.name} seed=${seed} ops=${ops.join(",")} input=${dump}\n${(error as Error).message}`,
				{ cause: error },
			);
		}
	}
}, 180_000);
