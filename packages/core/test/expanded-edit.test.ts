import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FieldEdit } from "../src/format.js";
import { edit, inspect } from "../src/index.js";

function fixture(rel: string): Uint8Array {
	return new Uint8Array(
		readFileSync(new URL(`./fixtures/${rel}`, import.meta.url)),
	);
}

const IMAGE_BASE: Record<"jpeg" | "png" | "webp", string> = {
	jpeg: "jpeg/generated/clean.jpg",
	png: "png/clean.png",
	webp: "webp/clean.webp",
};

const IMAGE_FIELDS: FieldEdit[] = [
	{ key: "device.make", value: "Edited Make" },
	{ key: "device.model", value: "Edited Model" },
	{ key: "device.lens", value: "Edited Lens" },
	{ key: "device.serial", value: "BODY-SERIAL-EDIT" },
	{ key: "device.lensSerial", value: "LENS-SERIAL-EDIT" },
	{ key: "software", value: "Edited Software" },
	{ key: "author.name", value: "Edited Author" },
	{ key: "author.title", value: "Edited Position" },
	{ key: "author.copyright", value: "Edited Copyright" },
	{ key: "description", value: "Edited Description" },
	{ key: "title", value: "Edited Title" },
	{ key: "subject", value: "tag one, tag two" },
	{ key: "headline", value: "Edited Headline" },
	{ key: "credit", value: "Edited Credit" },
	{ key: "source", value: "Edited Source" },
	{ key: "contact", value: "Edited Contact" },
	{ key: "timestamp.original", value: "2021:05:06 07:08:09" },
	{ key: "timestamp.digitized", value: "2021:05:06 07:08:10" },
	{ key: "timestamp.modified", value: "2022:03:04 05:06:07" },
	{ key: "timestamp.created", value: "2023-01-02T03:04:05Z" },
	{ key: "gps.position", value: "55.7558,37.6173" },
	{ key: "location.city", value: "Edited City" },
	{ key: "location.sublocation", value: "Edited District" },
	{ key: "location.state", value: "Edited State" },
	{ key: "location.country", value: "Edited Country" },
	{ key: "location.countryCode", value: "EC" },
];

function byKey(
	entries: { key: string; value: string }[],
	key: string,
): string[] {
	return entries.filter((e) => e.key === key).map((e) => e.value);
}

describe("expanded image edit fields", () => {
	for (const format of ["jpeg", "png", "webp"] as const) {
		it(`${format}: edits every simple EXIF/XMP field and verifies`, async () => {
			const fields = [...IMAGE_FIELDS];
			if (format === "jpeg") {
				fields.push({ key: "comment", value: "Edited Comment" });
			}
			if (format === "png") {
				fields.push(
					{ key: "comment", value: "Edited Comment" },
					{ key: "disclaimer", value: "Edited Disclaimer" },
				);
			}
			const result = await edit(fixture(IMAGE_BASE[format]), fields);
			expect(result.receipt.verified).toBe(true);
			const report = await inspect(result.bytes);
			const entries = report.entries;
			expect(byKey(entries, "device.make")).toEqual(["Edited Make"]);
			expect(byKey(entries, "device.model")).toEqual(["Edited Model"]);
			expect(byKey(entries, "device.lens")).toEqual(["Edited Lens"]);
			expect(byKey(entries, "device.serial")).toEqual(["BODY-SERIAL-EDIT"]);
			expect(byKey(entries, "device.lensSerial")).toEqual(["LENS-SERIAL-EDIT"]);
			expect(byKey(entries, "software")).toEqual(["Edited Software"]);
			expect(byKey(entries, "author.name")).toEqual(["Edited Author"]);
			expect(byKey(entries, "author.title")).toEqual(["Edited Position"]);
			expect(byKey(entries, "author.copyright")).toEqual(["Edited Copyright"]);
			expect(byKey(entries, "description")).toEqual(["Edited Description"]);
			expect(byKey(entries, "title")).toEqual(["Edited Title"]);
			expect(byKey(entries, "subject")).toEqual(["tag one, tag two"]);
			expect(byKey(entries, "headline")).toEqual(["Edited Headline"]);
			expect(byKey(entries, "credit")).toEqual(["Edited Credit"]);
			expect(byKey(entries, "source")).toEqual(["Edited Source"]);
			expect(byKey(entries, "contact")).toEqual(["Edited Contact"]);
			expect(byKey(entries, "timestamp.original")).toEqual([
				"2021:05:06 07:08:09",
			]);
			expect(byKey(entries, "timestamp.digitized")).toEqual([
				"2021:05:06 07:08:10",
			]);
			expect(byKey(entries, "timestamp.modified")).toEqual([
				"2022:03:04 05:06:07",
			]);
			expect(byKey(entries, "timestamp.created")).toEqual([
				"2023-01-02T03:04:05Z",
			]);
			expect(byKey(entries, "location.city")).toEqual(["Edited City"]);
			expect(byKey(entries, "location.sublocation")).toEqual([
				"Edited District",
			]);
			expect(byKey(entries, "location.state")).toEqual(["Edited State"]);
			expect(byKey(entries, "location.country")).toEqual(["Edited Country"]);
			expect(byKey(entries, "location.countryCode")).toEqual(["EC"]);
			const gps = byKey(entries, "gps.position")[0] ?? "";
			expect(Number(gps.split(",")[0])).toBeCloseTo(55.7558, 4);
			expect(Number(gps.split(",")[1])).toBeCloseTo(37.6173, 4);
			if (format === "jpeg" || format === "png") {
				expect(byKey(entries, "comment")).toEqual(["Edited Comment"]);
			}
			if (format === "png") {
				expect(byKey(entries, "disclaimer")).toEqual(["Edited Disclaimer"]);
			}
		});
	}

	it("accepts the keywords alias for image subject", async () => {
		const result = await edit(fixture("jpeg/generated/clean.jpg"), [
			{ key: "keywords", value: "alpha, beta" },
		]);
		expect(result.receipt.verified).toBe(true);
		const report = await inspect(result.bytes);
		expect(byKey(report.entries, "subject")).toEqual(["alpha, beta"]);
	});

	it("rejects format-inapplicable text fields with INVALID_EDIT_VALUE", async () => {
		await expect(
			edit(fixture("jpeg/generated/clean.jpg"), [
				{ key: "disclaimer", value: "nope" },
			]),
		).rejects.toMatchObject({ code: "INVALID_EDIT_VALUE" });
		for (const key of ["comment", "disclaimer"] as const) {
			await expect(
				edit(fixture("webp/clean.webp"), [{ key, value: "nope" }]),
			).rejects.toMatchObject({ code: "INVALID_EDIT_VALUE" });
		}
	});
});

describe("expanded PDF edit fields", () => {
	it("edits creator/producer/dates and custom Info properties", async () => {
		const result = await edit(fixture("pdf/clean.pdf"), [
			{ key: "author.name", value: "PDF Author" },
			{ key: "title", value: "PDF Title" },
			{ key: "subject", value: "PDF Subject" },
			{ key: "keywords", value: "one, two" },
			{ key: "software.creator", value: "PDF Creator App" },
			{ key: "software.producer", value: "PDF Producer App" },
			{ key: "timestamp.original", value: "2021:05:06 07:08:09" },
			{ key: "timestamp.modified", value: "2022:03:04 05:06:07" },
			{ key: "custom.Company", value: "Acme Ltd" },
			{ key: "custom.Client", value: "Client X" },
		]);
		expect(result.receipt.verified).toBe(true);
		const report = await inspect(result.bytes);
		expect(byKey(report.entries, "author.name")).toEqual(["PDF Author"]);
		expect(byKey(report.entries, "title")).toEqual(["PDF Title"]);
		expect(byKey(report.entries, "subject")).toEqual(["PDF Subject"]);
		expect(byKey(report.entries, "keywords")).toEqual(["one two"]);
		expect(byKey(report.entries, "software.creator")).toEqual([
			"PDF Creator App",
		]);
		expect(byKey(report.entries, "software.producer")).toEqual([
			"PDF Producer App",
		]);
		expect(byKey(report.entries, "custom")).toEqual(["Acme Ltd", "Client X"]);
		expect(report.entries.find((e) => e.id === "custom.Company")?.value).toBe(
			"Acme Ltd",
		);
		expect(report.entries.find((e) => e.id === "custom.Client")?.value).toBe(
			"Client X",
		);
	});
});

describe("expanded DOCX edit fields", () => {
	it("edits all core/app properties and recreates custom properties", async () => {
		const result = await edit(fixture("docx/core-props.docx"), [
			{ key: "author.name", value: "DOC Author" },
			{ key: "lastModifiedBy", value: "DOC Editor" },
			{ key: "title", value: "DOC Title" },
			{ key: "subject", value: "DOC Subject" },
			{ key: "keywords", value: "doc, test" },
			{ key: "description", value: "DOC Description" },
			{ key: "revision", value: "9" },
			{ key: "timestamp.original", value: "2021-05-06T07:08:09Z" },
			{ key: "timestamp.modified", value: "2022-03-04T05:06:07Z" },
			{ key: "lastPrinted", value: "2020-01-02T03:04:05Z" },
			{ key: "category", value: "DOC Category" },
			{ key: "contentStatus", value: "Final" },
			{ key: "company", value: "DOC Company" },
			{ key: "manager", value: "DOC Manager" },
			{ key: "application", value: "DOC App" },
			{ key: "appVersion", value: "9.9" },
			{ key: "totalTime", value: "42" },
			{ key: "template", value: "DOC Template.dotx" },
			{ key: "hyperlinkBase", value: "https://example.test/" },
			{ key: "custom.Client", value: "Client X" },
			{ key: "custom.Project", value: "Project Y" },
		]);
		expect(result.receipt.verified).toBe(true);
		const report = await inspect(result.bytes);
		expect(byKey(report.entries, "creator")).toEqual(["DOC Author"]);
		expect(byKey(report.entries, "lastModifiedBy")).toEqual(["DOC Editor"]);
		expect(byKey(report.entries, "title")).toEqual(["DOC Title"]);
		expect(byKey(report.entries, "subject")).toEqual(["DOC Subject"]);
		expect(byKey(report.entries, "keywords")).toEqual(["doc, test"]);
		expect(byKey(report.entries, "description")).toEqual(["DOC Description"]);
		expect(byKey(report.entries, "revision")).toEqual(["9"]);
		expect(byKey(report.entries, "created")).toEqual(["2021-05-06T07:08:09Z"]);
		expect(byKey(report.entries, "modified")).toEqual(["2022-03-04T05:06:07Z"]);
		expect(byKey(report.entries, "lastPrinted")).toEqual([
			"2020-01-02T03:04:05Z",
		]);
		expect(byKey(report.entries, "category")).toEqual(["DOC Category"]);
		expect(byKey(report.entries, "contentStatus")).toEqual(["Final"]);
		expect(byKey(report.entries, "company")).toEqual(["DOC Company"]);
		expect(byKey(report.entries, "manager")).toEqual(["DOC Manager"]);
		expect(byKey(report.entries, "application")).toEqual(["DOC App"]);
		expect(byKey(report.entries, "appVersion")).toEqual(["9.9"]);
		expect(byKey(report.entries, "totalTime")).toEqual(["42"]);
		expect(byKey(report.entries, "template")).toEqual(["DOC Template.dotx"]);
		expect(byKey(report.entries, "hyperlinkBase")).toEqual([
			"https://example.test/",
		]);
		expect(report.entries.find((e) => e.id === "custom.Client")?.value).toBe(
			"Client X",
		);
		expect(report.entries.find((e) => e.id === "custom.Project")?.value).toBe(
			"Project Y",
		);
	});
});
