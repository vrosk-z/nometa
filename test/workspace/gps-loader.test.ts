import { describe, expect, it } from "vitest";
import { createCachedLoader } from "../../src/lib/workspace/gps";

describe("createCachedLoader", () => {
	it("clears a rejected load so a retry can succeed", async () => {
		let calls = 0;
		const load = createCachedLoader(async () => {
			calls += 1;
			if (calls === 1) throw new Error("network down");
			return "loaded";
		});
		await expect(load()).rejects.toThrow("network down");
		await expect(load()).resolves.toBe("loaded");
		expect(calls).toBe(2);
	});

	it("caches a fulfilled result", async () => {
		let calls = 0;
		const load = createCachedLoader(async () => {
			calls += 1;
			return calls;
		});
		expect(await load()).toBe(1);
		expect(await load()).toBe(1);
		expect(calls).toBe(1);
	});

	it("shares one in-flight request", async () => {
		let calls = 0;
		let resolveRequest: (value: string) => void = () => {};
		const load = createCachedLoader(
			() =>
				new Promise<string>((resolve) => {
					calls += 1;
					resolveRequest = resolve;
				}),
		);
		const first = load();
		const second = load();
		resolveRequest("ok");
		expect(await first).toBe("ok");
		expect(await second).toBe("ok");
		expect(calls).toBe(1);
	});
});
