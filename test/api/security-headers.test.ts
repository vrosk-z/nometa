import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { securityHeaders } from "../../next.config";
import { attachmentContentDisposition } from "../../src/app/api/v1/_shared";
import { POST as cleanPOST } from "../../src/app/api/v1/clean/route";
import { POST as inspectPOST } from "../../src/app/api/v1/inspect/route";

function jpegFixture(): Uint8Array<ArrayBuffer> {
	const url = new URL(
		"../../packages/core/test/fixtures/jpeg/generated/everything.jpg",
		import.meta.url,
	);
	const raw = readFileSync(fileURLToPath(url));
	const bytes = new Uint8Array(raw.length);
	bytes.set(raw);
	return bytes;
}

function rawMultipartRequest(opts: {
	url: string;
	filename: string;
	partContentType: string;
	xff: string;
}): Request {
	const boundary = "----nometaSecurityTestBoundary";
	const encoder = new TextEncoder();
	const bytes = jpegFixture();
	const head = encoder.encode(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${opts.filename}"\r\nContent-Type: ${opts.partContentType}\r\n\r\n`,
	);
	const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
	const body = new Uint8Array(head.length + bytes.length + tail.length);
	body.set(head, 0);
	body.set(bytes, head.length);
	body.set(tail, head.length + bytes.length);

	return new Request(opts.url, {
		method: "POST",
		headers: {
			"content-type": `multipart/form-data; boundary=${boundary}`,
			"x-forwarded-for": opts.xff,
		},
		body,
	});
}

describe("attachmentContentDisposition", () => {
	it("keeps a normal ASCII name in both forms", () => {
		expect(attachmentContentDisposition("photo.jpg")).toBe(
			"attachment; filename=\"photo.jpg\"; filename*=UTF-8''photo.jpg",
		);
	});

	it("removes path separators, quotes, semicolons, and leading dots", () => {
		expect(attachmentContentDisposition('..\\..\\evil "name";x=1.html')).toBe(
			"attachment; filename=\"evil _name__x=1.html\"; filename*=UTF-8''evil%20%22name%22%3Bx%3D1.html",
		);
	});

	it("strips CR/LF and control bytes so headers cannot be injected", () => {
		const value = attachmentContentDisposition("x\r\nSet-Cookie: evil=1;.html");
		expect(value).not.toMatch(/[\r\n]/);
		expect(value).not.toContain('"x\r');
		expect(
			value.startsWith('attachment; filename="xSet-Cookie: evil=1_.html"'),
		).toBe(true);
	});

	it("uses an ASCII fallback and RFC 5987 encoding for UTF-8 names", () => {
		expect(attachmentContentDisposition("данные.jpg")).toBe(
			"attachment; filename=\"______.jpg\"; filename*=UTF-8''%D0%B4%D0%B0%D0%BD%D0%BD%D1%8B%D0%B5.jpg",
		);
	});

	it("falls back to a safe name for empty or dot-only names", () => {
		for (const name of ["", ".", "..", "///", "\r\n"]) {
			expect(attachmentContentDisposition(name)).toBe(
				"attachment; filename=\"download\"; filename*=UTF-8''download",
			);
		}
	});

	it("escapes RFC 5987 non-attr characters in filename*", () => {
		expect(attachmentContentDisposition("a'b(c)d*e.jpg")).toContain(
			"filename*=UTF-8''a%27b%28c%29d%2Ae.jpg",
		);
	});

	it("truncates long names on code-point boundaries without throwing", () => {
		const name = `${"a".repeat(149)}😀${"b".repeat(10)}`;
		const value = attachmentContentDisposition(name);
		expect(value).toContain("%F0%9F%98%80");
		expect(value).not.toMatch(/[\r\n]/);
		expect(value.isWellFormed()).toBe(true);
		expect(() => encodeURIComponent(value)).not.toThrow();
	});

	it("drops lone surrogates instead of throwing URIError", () => {
		const value = attachmentContentDisposition("bad\uD83Dname.jpg");
		expect(value.isWellFormed()).toBe(true);
		expect(value).toBe(
			"attachment; filename=\"badname.jpg\"; filename*=UTF-8''badname.jpg",
		);
	});
});

describe("securityHeaders", () => {
	it("returns every global header exactly once", () => {
		const headers = securityHeaders({ dev: false });
		const keys = headers.map((header) => header.key);
		expect(new Set(keys).size).toBe(keys.length);
		expect(Object.fromEntries(headers.map((h) => [h.key, h.value]))).toEqual({
			"Content-Security-Policy":
				"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
			"X-Content-Type-Options": "nosniff",
			"X-Frame-Options": "DENY",
			"Referrer-Policy": "no-referrer",
			"Permissions-Policy": "camera=(), microphone=(), geolocation=()",
		});
	});

	it("keeps production CSP free of eval and wildcard sources", () => {
		const csp = securityHeaders({ dev: false }).find(
			(header) => header.key === "Content-Security-Policy",
		)?.value;
		expect(csp).toBeDefined();
		expect(csp).not.toContain("unsafe-eval");
		expect(csp).not.toContain("*");
		expect(csp).toContain("frame-ancestors 'none'");
		expect(csp).toContain("object-src 'none'");
	});

	it("allows eval only in development CSP for React debugging", () => {
		const csp = securityHeaders({ dev: true }).find(
			(header) => header.key === "Content-Security-Policy",
		)?.value;
		expect(csp).toBeDefined();
		expect(csp).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
		expect(csp).not.toContain("*");
	});
});

describe("API response safety headers", () => {
	it("clean ignores an attacker-declared HTML part Content-Type", async () => {
		const request = rawMultipartRequest({
			url: "http://localhost/api/v1/clean",
			filename: "x.html",
			partContentType: "text/html",
			xff: "203.0.113.201",
		});
		const res = await cleanPOST(request);
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
		expect(res.headers.get("Content-Disposition")).toBe(
			"attachment; filename=\"x.html\"; filename*=UTF-8''x.html",
		);
		expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
		expect(res.headers.get("X-NoMeta-Verified")).toMatch(/^(true|false)$/);
	});

	it("clean sanitizes a hostile filename in Content-Disposition", async () => {
		const request = rawMultipartRequest({
			url: "http://localhost/api/v1/clean",
			filename: "../../evil;x=1.html",
			partContentType: "text/html",
			xff: "203.0.113.202",
		});
		const res = await cleanPOST(request);
		expect(res.status).toBe(200);
		const disposition = res.headers.get("Content-Disposition");
		expect(disposition).toBe(
			"attachment; filename=\"evil_x=1.html\"; filename*=UTF-8''evil%3Bx%3D1.html",
		);
		expect(disposition).not.toMatch(/[\r\n]/);
		expect(disposition).not.toContain("../");
		expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
	});

	it("inspect returns JSON with no-store and nosniff", async () => {
		const request = rawMultipartRequest({
			url: "http://localhost/api/v1/inspect",
			filename: "x.html",
			partContentType: "text/html",
			xff: "203.0.113.203",
		});
		const res = await inspectPOST(request);
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toMatch(
			/^application\/json(; charset=utf-8)?$/,
		);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(res.headers.get("Content-Disposition")).toBeNull();
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
	});

	it("clean handles long emoji filenames without a 500", async () => {
		const request = rawMultipartRequest({
			url: "http://localhost/api/v1/clean",
			filename: `${"a".repeat(149)}😀${"b".repeat(10)}`,
			partContentType: "image/jpeg",
			xff: "203.0.113.205",
		});
		const res = await cleanPOST(request);
		expect(res.status).toBe(200);
		const disposition = res.headers.get("Content-Disposition");
		expect(disposition).toContain("attachment;");
		expect(disposition).toContain("%F0%9F%98%80");
		expect(disposition).not.toMatch(/[\r\n]/);
	});

	it("error responses also carry nosniff and no-store", async () => {
		const request = new Request("http://localhost/api/v1/clean", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-forwarded-for": "203.0.113.204",
			},
			body: "{}",
		});
		const res = await cleanPOST(request);
		expect(res.status).toBe(400);
		expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
	});
});
