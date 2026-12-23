import { describe, expect, it } from "vitest";
import {
	EDITABLE_KEYS,
	editableFields,
	isEditableKey,
	resolveEditableKey,
} from "../../src/lib/workspace/editable-key";

describe("resolveEditableKey", () => {
	it("maps PDF reader keys to the canonical editable keys", () => {
		expect(resolveEditableKey("pdf", "timestamp.creation")).toBe(
			"timestamp.original",
		);
		expect(resolveEditableKey("pdf", "timestamp.modification")).toBe(
			"timestamp.modified",
		);
		expect(resolveEditableKey("pdf", "author.name")).toBe("author.name");
		expect(resolveEditableKey("pdf", "title")).toBe("title");
	});

	it("maps DOCX reader keys to the canonical editable keys", () => {
		expect(resolveEditableKey("docx", "creator")).toBe("author.name");
		expect(resolveEditableKey("docx", "created")).toBe("timestamp.original");
		expect(resolveEditableKey("docx", "modified")).toBe("timestamp.modified");
		expect(resolveEditableKey("docx", "subject")).toBe("subject");
	});

	it("keeps image keys canonical and format-scoped", () => {
		expect(resolveEditableKey("jpeg", "author.name")).toBe("author.name");
		expect(resolveEditableKey("png", "gps.position")).toBe("gps.position");
		expect(resolveEditableKey("webp", "timestamp.modified")).toBe(
			"timestamp.modified",
		);
		expect(resolveEditableKey("jpeg", "creator")).toBeNull();
		expect(resolveEditableKey("pdf", "gps.position")).toBeNull();
		expect(resolveEditableKey("docx", "author.copyright")).toBeNull();
	});

	it("does not apply aliases outside their format or to unknown keys", () => {
		expect(resolveEditableKey("jpeg", "timestamp.creation")).toBeNull();
		expect(resolveEditableKey("docx", "timestamp.creation")).toBeNull();
		expect(resolveEditableKey("pdf", "creator")).toBeNull();
		expect(resolveEditableKey("docx", "creator.extra")).toBeNull();
		expect(resolveEditableKey("pdf", "company")).toBeNull();
	});

	it("accommodates every format's editable fields", () => {
		for (const format of ["jpeg", "png", "webp"] as const) {
			for (const key of editableFields(format)) {
				expect(resolveEditableKey(format, key)).toBe(key);
			}
		}
		for (const format of ["pdf", "docx"] as const) {
			for (const key of editableFields(format)) {
				expect(resolveEditableKey(format, key)).toBe(key);
			}
		}
	});

	it("recognizes only canonical editable keys", () => {
		for (const key of EDITABLE_KEYS) {
			expect(isEditableKey(key)).toBe(true);
		}
		expect(isEditableKey("timestamp.creation")).toBe(false);
		expect(isEditableKey("creator")).toBe(false);
		expect(isEditableKey("")).toBe(false);
		expect(isEditableKey("custom.Company")).toBe(true);
	});

	it("expands all simple fields per format", () => {
		expect(resolveEditableKey("jpeg", "keywords")).toBe("subject");
		expect(resolveEditableKey("jpeg", "device.make")).toBe("device.make");
		expect(resolveEditableKey("jpeg", "device.lensSerial")).toBe(
			"device.lensSerial",
		);
		expect(resolveEditableKey("webp", "location.city")).toBe("location.city");
		expect(resolveEditableKey("jpeg", "comment")).toBe("comment");
		expect(resolveEditableKey("webp", "comment")).toBeNull();
		expect(resolveEditableKey("png", "disclaimer")).toBe("disclaimer");
		expect(resolveEditableKey("pdf", "software.creator")).toBe(
			"software.creator",
		);
		expect(resolveEditableKey("pdf", "software.producer")).toBe(
			"software.producer",
		);
		expect(resolveEditableKey("docx", "lastModifiedBy")).toBe("lastModifiedBy");
		expect(resolveEditableKey("docx", "company")).toBe("company");
		expect(resolveEditableKey("docx", "hyperlinkBase")).toBe("hyperlinkBase");
	});

	it("resolves dynamic custom properties from entry ids", () => {
		expect(resolveEditableKey("pdf", "custom", "custom.Company")).toBe(
			"custom.Company",
		);
		expect(resolveEditableKey("docx", "custom", "custom.Client")).toBe(
			"custom.Client",
		);
		expect(resolveEditableKey("jpeg", "custom", "custom.Company")).toBeNull();
		expect(resolveEditableKey("pdf", "custom", "custom.")).toBeNull();
		expect(resolveEditableKey("pdf", "custom")).toBeNull();
	});
});
