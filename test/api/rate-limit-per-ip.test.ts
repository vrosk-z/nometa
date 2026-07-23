import { describe, expect, it } from "vitest";
import { POST } from "../../src/app/api/v1/inspect/route";

/**
 * Isolated in its own file: vitest gives each test file a fresh module graph,
 * so `_shared.ts`'s per-IP and global rate-limit counters start at zero here,
 * independent of routes.test.ts and rate-limit-global.test.ts.
 */
const FIXED_IP = "198.51.100.42";

function requestFrom(ip: string): Request {
	const form = new FormData();
	form.set(
		"file",
		new File([new Uint8Array([1, 2, 3])], "probe.bin", {
			type: "application/octet-stream",
		}),
	);
	const headers = new Headers();
	headers.set("x-forwarded-for", ip);
	return new Request("http://localhost/api/v1/inspect", {
		method: "POST",
		headers,
		body: form,
	});
}

describe("per-IP rate limit (20/min)", () => {
	it("allows 20 requests from one IP, then 429s the 21st", async () => {
		for (let i = 0; i < 20; i += 1) {
			const res = await POST(requestFrom(FIXED_IP));
			expect(res.status, `request ${i + 1} of 20`).not.toBe(429);
		}

		const blocked = await POST(requestFrom(FIXED_IP));
		expect(blocked.status).toBe(429);
		const body = (await blocked.json()) as { error: string };
		expect(body.error).toBe("RATE_LIMITED");
	});

	it("does not rate-limit a different IP after the first is exhausted", async () => {
		const res = await POST(requestFrom("198.51.100.99"));
		expect(res.status).not.toBe(429);
	});
});
