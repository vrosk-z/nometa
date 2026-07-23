import { describe, expect, it } from "vitest";
import { POST } from "../../src/app/api/v1/inspect/route";

/**
 * Isolated in its own file for the same reason as rate-limit-per-ip.test.ts:
 * a fresh, zeroed `_shared.ts` module state. Every request here uses a unique
 * X-Forwarded-For so no single IP ever approaches its own 20/min cap — only
 * the 60/min *global* backstop (which counts every request regardless of key)
 * is exercised.
 */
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

describe("global rate limit (60/min backstop)", () => {
	it("allows 60 requests across rotating IPs, then 429s the 61st regardless of IP", async () => {
		for (let i = 0; i < 60; i += 1) {
			const res = await POST(requestFrom(`10.0.0.${i + 1}`));
			expect(res.status, `request ${i + 1} of 60`).not.toBe(429);
		}

		// A brand-new IP, never seen before, is still blocked by the global cap.
		const blocked = await POST(requestFrom("10.0.1.1"));
		expect(blocked.status).toBe(429);
		const body = (await blocked.json()) as { error: string };
		expect(body.error).toBe("RATE_LIMITED");
	});
});
