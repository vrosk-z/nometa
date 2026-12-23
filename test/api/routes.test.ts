import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { apiErrorResponse } from "../../src/app/api/v1/_shared";
import * as cleanRoute from "../../src/app/api/v1/clean/route";
import * as inspectRoute from "../../src/app/api/v1/inspect/route";

/**
 * Each `it()` below uses a distinct X-Forwarded-For value so it never shares a
 * per-IP rate-limit bucket with another test in this file (module state in
 * `_shared.ts` persists across `it()` blocks within a file). Dedicated
 * rate-limit-exhaustion tests live in their own files (rate-limit-per-ip and
 * rate-limit-global) precisely so their request counts stay isolated.
 */
let xffCounter = 0;
function nextXff(): string {
	xffCounter += 1;
	return `203.0.113.${xffCounter}`;
}

function jpegFixture(): Uint8Array<ArrayBuffer> {
	const url = new URL(
		"../../packages/core/test/fixtures/jpeg/generated/everything.jpg",
		import.meta.url,
	);
	const raw = readFileSync(fileURLToPath(url));
	// `Buffer`/`readFileSync` are typed as `Uint8Array<ArrayBufferLike>`, but
	// `File`'s `BlobPart` requires the stricter `Uint8Array<ArrayBuffer>`:
	// copy into a fresh, plain ArrayBuffer-backed array to satisfy it. The
	// explicit generic here matters: a bare `Uint8Array` return annotation
	// would widen back to the `ArrayBufferLike` default and lose the fix.
	const bytes = new Uint8Array(raw.length);
	bytes.set(raw);
	return bytes;
}

function multipartRequest(opts: {
	url?: string;
	file?: File;
	fieldName?: string;
	xff?: string;
	contentLengthOverride?: number;
	rawBody?: BodyInit;
	rawContentType?: string;
}): Request {
	const headers = new Headers();
	headers.set("x-forwarded-for", opts.xff ?? nextXff());

	let body: BodyInit;
	if (opts.rawBody !== undefined) {
		body = opts.rawBody;
		headers.set("content-type", opts.rawContentType ?? "application/json");
	} else {
		const form = new FormData();
		if (opts.file) {
			form.set(opts.fieldName ?? "file", opts.file);
		}
		body = form;
	}

	const request = new Request(opts.url ?? "http://localhost/api/v1/inspect", {
		method: "POST",
		headers,
		body,
	});

	// FormData/Uint8Array bodies never get an automatic Content-Length header
	// in this runtime, so the override always lands cleanly regardless of order.
	if (opts.contentLengthOverride !== undefined) {
		request.headers.set("content-length", String(opts.contentLengthOverride));
	}
	return request;
}

const ROUTES = [
	{ name: "inspect", mod: inspectRoute },
	{ name: "clean", mod: cleanRoute },
];

describe.each(ROUTES)("$name route", ({ mod }) => {
	it("GET returns 405 with an Allow header", () => {
		const res = mod.GET();
		expect(res.status).toBe(405);
		expect(res.headers.get("Allow")).toBe("POST, OPTIONS");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
	});

	it("OPTIONS returns 204 with CORS headers", () => {
		const res = mod.OPTIONS();
		expect(res.status).toBe(204);
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
		expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
		expect(res.headers.get("Access-Control-Allow-Headers")).toContain(
			"Content-Type",
		);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
	});

	it("POST with a non-multipart body returns 400 INVALID_REQUEST", async () => {
		const request = multipartRequest({
			rawBody: JSON.stringify({ hello: "world" }),
			rawContentType: "application/json",
		});
		const res = await mod.POST(request);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("INVALID_REQUEST");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
	});

	it("POST with multipart but no file field returns 400 INVALID_REQUEST", async () => {
		const request = multipartRequest({});
		const res = await mod.POST(request);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("INVALID_REQUEST");
	});

	it("POST with an unsupported file format returns 422 with the CoreError code", async () => {
		const file = new File([new Uint8Array([1, 2, 3, 4])], "garbage.bin", {
			type: "application/octet-stream",
		});
		const request = multipartRequest({ file });
		const res = await mod.POST(request);
		expect(res.status).toBe(422);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("UNSUPPORTED_FORMAT");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
	});

	it("POST declaring an oversized Content-Length header returns 413 without reading the body", async () => {
		const file = new File([new Uint8Array(10)], "small.jpg", {
			type: "image/jpeg",
		});
		const request = multipartRequest({
			file,
			contentLengthOverride: 10 * 1024 * 1024,
		});
		const res = await mod.POST(request);
		expect(res.status).toBe(413);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("FILE_TOO_LARGE");
	});

	it("POST with an actually oversized body (no honest Content-Length) returns 413", async () => {
		// readBoundedBody() aborts the stream mid-read as soon as the running
		// byte count crosses the cap, before multipartFile() ever hands the
		// bytes to formData() for parsing: so the body doesn't need to be
		// valid multipart content, just longer than the cap. That also sidesteps
		// a real Node/undici race: cancelling the reader on a `FormData`-backed
		// Request body (whose multipart encoding is produced by an async
		// pump) triggers a stray "ReadableStream is already closed" rejection
		// on a later tick, because the encoder can enqueue one more chunk
		// after cancellation. A plain BufferSource-backed body has no such
		// async producer, so the same cap check is exercised without it.
		const oversized = new ArrayBuffer(4 * 1024 * 1024 + 1);
		const request = new Request("http://localhost/api/v1/inspect", {
			method: "POST",
			headers: {
				"x-forwarded-for": nextXff(),
				"content-type": "multipart/form-data; boundary=oversized-probe",
			},
			body: oversized,
		});
		expect(request.headers.get("content-length")).toBeNull();
		const res = await mod.POST(request);
		expect(res.status).toBe(413);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("FILE_TOO_LARGE");
	});

	it("POST with a valid jpeg succeeds end to end", async () => {
		const file = new File([jpegFixture()], "everything.jpg", {
			type: "image/jpeg",
		});
		const request = multipartRequest({ file });
		const res = await mod.POST(request);
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
	});
});

describe("unexpected API errors", () => {
	it("returns a generic 500 with no-store and logs the cause server-side", async () => {
		const cause = new Error("SENTINEL_INTERNAL_FAILURE");
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const res = apiErrorResponse(cause);
			expect(res.status).toBe(500);
			expect(res.headers.get("Cache-Control")).toBe("no-store");
			const body = (await res.json()) as { error: string; message: string };
			expect(body.error).toBe("INTERNAL_ERROR");
			expect(body.message).not.toContain("SENTINEL_INTERNAL_FAILURE");
			expect(log).toHaveBeenCalledTimes(1);
			expect(log.mock.calls[0]).toContain(cause);
		} finally {
			log.mockRestore();
		}
	});
});
