import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	CoreError,
	clean,
	edit,
	type FieldEdit,
	inspect,
} from "../../src/index.js";
import { assertInputContract } from "../helpers/contract.js";
import { MUTATION_FIXTURES, mutateBytes } from "../helpers/mutate.js";

function readFixture(rel: string): Uint8Array {
	return new Uint8Array(
		readFileSync(new URL(`../fixtures/${rel}`, import.meta.url)),
	);
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
	const out = new Uint8Array(a.length + b.length);
	out.set(a, 0);
	out.set(b, a.length);
	return out;
}

const MAGIC_PREFIXES: ReadonlyArray<readonly [string, Uint8Array]> = [
	["jpeg", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])],
	["png", Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
	["webp", new TextEncoder().encode("RIFF\x04\x00\x00\x00WEBP")],
	["pdf", new TextEncoder().encode("%PDF-1.7\n")],
	["docx", Uint8Array.from([0x50, 0x4b, 0x03, 0x04])],
];

const FORMAT_BASES = [
	["jpeg", "jpeg/generated/clean.jpg"],
	["png", "png/clean.png"],
	["webp", "webp/clean.webp"],
	["pdf", "pdf/clean.pdf"],
	["docx", "docx/clean.docx"],
] as const;

const ALNUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const TEXT_CHARS = `${ALNUM} .,_-:;/()!?@'+#=`;

const textArb = fc
	.tuple(
		fc.constantFrom(...ALNUM),
		fc.array(fc.constantFrom(...TEXT_CHARS), { maxLength: 28 }),
		fc.constantFrom(...ALNUM),
	)
	.map(([first, middle, last]) => `${first}${middle.join("")}${last}`);

function pad(value: number, width = 2): string {
	return String(value).padStart(width, "0");
}

function daysInMonth(year: number, month: number): number {
	return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function formatExifDate(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	second: number,
): string {
	return `${pad(year, 4)}:${pad(month)}:${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

const yearArb = fc.integer({ min: 1970, max: 2099 });
const monthArb = fc.integer({ min: 1, max: 12 });
const dayArb = fc.integer({ min: 1, max: 28 });
const hourArb = fc.integer({ min: 0, max: 23 });
const minuteArb = fc.integer({ min: 0, max: 59 });
const secondArb = fc.integer({ min: 0, max: 59 });

const validDateArb = fc
	.tuple(
		yearArb,
		monthArb,
		fc.integer({ min: 1, max: 31 }),
		hourArb,
		minuteArb,
		secondArb,
	)
	.filter(([year, month, day]) => day <= daysInMonth(year, month))
	.map(([year, month, day, hour, minute, second]) =>
		formatExifDate(year, month, day, hour, minute, second),
	);

const invalidDateArb = fc
	.oneof(
		fc
			.tuple(
				yearArb,
				fc.constantFrom(0, 13, 14, 99),
				dayArb,
				hourArb,
				minuteArb,
				secondArb,
			)
			.map(([year, month, day, hour, minute, second]) =>
				formatExifDate(year, month, day, hour, minute, second),
			),
		fc
			.tuple(
				yearArb,
				fc.constantFrom(2),
				fc.constantFrom(30, 31),
				hourArb,
				minuteArb,
				secondArb,
			)
			.map(([year, month, day, hour, minute, second]) =>
				formatExifDate(year, month, day, hour, minute, second),
			),
		fc
			.tuple(
				yearArb,
				monthArb,
				fc.constantFrom(0, 32, 99),
				hourArb,
				minuteArb,
				secondArb,
			)
			.map(([year, month, day, hour, minute, second]) =>
				formatExifDate(year, month, day, hour, minute, second),
			),
		fc
			.tuple(
				yearArb,
				monthArb,
				dayArb,
				fc.constantFrom(24, 25, 99),
				minuteArb,
				secondArb,
			)
			.map(([year, month, day, hour, minute, second]) =>
				formatExifDate(year, month, day, hour, minute, second),
			),
		fc
			.tuple(
				yearArb,
				monthArb,
				dayArb,
				hourArb,
				fc.constantFrom(60, 99),
				secondArb,
			)
			.map(([year, month, day, hour, minute, second]) =>
				formatExifDate(year, month, day, hour, minute, second),
			),
		fc
			.tuple(
				yearArb,
				monthArb,
				dayArb,
				hourArb,
				minuteArb,
				fc.constantFrom(60, 99),
			)
			.map(([year, month, day, hour, minute, second]) =>
				formatExifDate(year, month, day, hour, minute, second),
			),
	)
	.filter((value) => {
		// Filter out accidentally valid combinations from oneof branches that
		// only vary a non-invalid coordinate (keeps the oracle strict).
		const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(
			value,
		);
		if (!match) return true;
		const [year, month, day, hour, minute, second] = match
			.slice(1)
			.map(Number) as [number, number, number, number, number, number];
		const invalid =
			month < 1 ||
			month > 12 ||
			day < 1 ||
			day > daysInMonth(year, month) ||
			hour > 23 ||
			minute > 59 ||
			second > 59;
		return invalid;
	});

describe("property-based parser and edit contracts", () => {
	it("arbitrary magic-prefixed bytes only yield schema-valid results or CoreError", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom(...MAGIC_PREFIXES),
				fc.uint8Array({ maxLength: 256 }),
				async ([name, prefix], tail) => {
					await assertInputContract(
						concatBytes(prefix, tail),
						`${name} random bytes`,
					);
				},
			),
			{ numRuns: 120 },
		);
	}, 60_000);

	it("mutated real fixtures keep the typed-error and verify-clean contract", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom(...MUTATION_FIXTURES),
				fc.integer({ min: 1, max: 0x7fffffff }),
				async (fixture, seed) => {
					const { bytes, ops } = mutateBytes(fixture.bytes, seed);
					const editFields: FieldEdit[] =
						fixture.format === "jpeg" ||
						fixture.format === "png" ||
						fixture.format === "webp"
							? [{ key: "author.name", value: "Fuzz Author" }]
							: [{ key: "title", value: "Fuzz Title" }];
					await assertInputContract(
						bytes,
						`${fixture.name} seed=${seed} ops=${ops.join(",")}`,
						editFields,
					);
				},
			),
			{ numRuns: 120 },
		);
	}, 60_000);

	it("editing image metadata round-trips random fields and GPS coordinates", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom("jpeg", "png", "webp"),
				fc.record({
					author: textArb,
					copyright: textArb,
					description: textArb,
					date: validDateArb,
					lat: fc.integer({ min: -900000, max: 900000 }).map((n) => n / 10000),
					lon: fc
						.integer({ min: -1800000, max: 1800000 })
						.map((n) => n / 10000),
				}),
				async (format, fields) => {
					const base = readFixture(
						format === "jpeg"
							? "jpeg/generated/clean.jpg"
							: format === "png"
								? "png/clean.png"
								: "webp/clean.webp",
					);
					const edits: FieldEdit[] = [
						{ key: "author.name", value: fields.author },
						{ key: "author.copyright", value: fields.copyright },
						{ key: "description", value: fields.description },
						{ key: "timestamp.original", value: fields.date },
						{
							key: "gps.position",
							value: `${fields.lat.toFixed(4)}, ${fields.lon.toFixed(4)}`,
						},
					];
					const result = await edit(base, edits);
					expect(result.receipt.verified).toBe(true);
					const after = await inspect(result.bytes);
					const byKey = new Map(after.entries.map((e) => [e.key, e]));
					expect(byKey.get("author.name")?.value).toBe(fields.author);
					expect(byKey.get("author.copyright")?.value).toBe(fields.copyright);
					expect(byKey.get("description")?.value).toBe(fields.description);
					expect(byKey.get("timestamp.original")?.value).toBe(fields.date);
					const gps = byKey.get("gps.position")?.value ?? "";
					const [latRaw, lonRaw] = gps.split(",").map((part) => part.trim());
					expect(Number(latRaw)).toBeCloseTo(fields.lat, 4);
					expect(Number(lonRaw)).toBeCloseTo(fields.lon, 4);
					expect(
						after.entries
							.filter((e) => e.category === "privacy")
							.map((e) => e.key)
							.sort(),
					).toEqual(
						[
							"author.name",
							"author.copyright",
							"description",
							"gps.position",
							"timestamp.original",
						].sort(),
					);
				},
			),
			{ numRuns: 45 },
		);
	}, 60_000);

	it("invalid calendar dates are rejected by every format with INVALID_EDIT_VALUE", async () => {
		await fc.assert(
			fc.asyncProperty(invalidDateArb, async (badDate) => {
				for (const [format, rel] of FORMAT_BASES) {
					let caught: unknown;
					try {
						await edit(readFixture(rel), [
							{ key: "timestamp.original", value: badDate },
						]);
					} catch (error) {
						caught = error;
					}
					if (!(caught instanceof CoreError)) {
						throw new Error(
							`${format} accepted or mis-threw for invalid date ${badDate}: ${String(caught)}`,
						);
					}
					if (caught.code !== "INVALID_EDIT_VALUE") {
						throw new Error(
							`${format} wrong code for invalid date ${badDate}: ${caught.code}`,
						);
					}
				}
			}),
			{ numRuns: 30 },
		);
	}, 60_000);

	it("clean is idempotent on valid fixtures (second clean verified, zero privacy)", async () => {
		for (const [, rel] of FORMAT_BASES) {
			const first = await clean(readFixture(rel));
			expect(first.receipt.verified).toBe(true);
			const second = await clean(first.bytes);
			expect(second.receipt.verified).toBe(true);
			const report = await inspect(second.bytes);
			expect(report.entries.filter((e) => e.category === "privacy")).toEqual(
				[],
			);
		}
	}, 30_000);
});
