import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
	COLOR_STORAGE_KEY,
	THEME_STORAGE_KEY,
	themeBootstrapScript,
} from "../../src/lib/theme";

type Dataset = { theme?: string; color?: string };
type ReplaceCall = { state: unknown; url: string };
type Location = { hash: string; pathname: string; search: string };
type BootstrapResult = {
	dataset: Dataset;
	storage: Map<string, string>;
	replaceCalls: ReplaceCall[];
	location: Location;
	dispatchHashChange: () => void;
};

function runBootstrap(
	options: {
		storage?: Record<string, string>;
		hash?: string;
		prefersDark?: boolean;
		pathname?: string;
		search?: string;
		historyState?: unknown;
	} = {},
): BootstrapResult {
	const storage = new Map(Object.entries(options.storage ?? {}));
	const dataset: Dataset = {};
	const replaceCalls: ReplaceCall[] = [];
	const location: Location = {
		hash: options.hash ?? "",
		pathname: options.pathname ?? "/en/faq",
		search: options.search ?? "?ref=1",
	};
	const listeners: { hashchange?: () => void } = {};
	vm.runInNewContext(themeBootstrapScript(), {
		localStorage: {
			getItem(key: string): string | null {
				return storage.get(key) ?? null;
			},
			setItem(key: string, value: string): void {
				storage.set(key, value);
			},
		},
		matchMedia(_query: string): { matches: boolean } {
			return { matches: options.prefersDark ?? false };
		},
		location,
		window: {
			addEventListener(type: string, listener: () => void): void {
				if (type === "hashchange") listeners.hashchange = listener;
			},
		},
		history: {
			state: options.historyState ?? null,
			replaceState(state: unknown, _title: string, url: string): void {
				replaceCalls.push({ state, url });
			},
		},
		document: { documentElement: { dataset } },
	});
	return {
		dataset,
		storage,
		replaceCalls,
		location,
		dispatchHashChange: () => listeners.hashchange?.(),
	};
}

describe("theme bootstrap script", () => {
	it("defaults to blue and follows prefers-color-scheme for polarity", () => {
		expect(runBootstrap({ prefersDark: true }).dataset).toEqual({
			theme: "dark",
			color: "blue",
		});
		expect(runBootstrap({ prefersDark: false }).dataset).toEqual({
			theme: "light",
			color: "blue",
		});
	});

	it("applies stored polarity and color", () => {
		const result = runBootstrap({
			storage: {
				[THEME_STORAGE_KEY]: "light",
				[COLOR_STORAGE_KEY]: "green",
			},
			prefersDark: true,
		});
		expect(result.dataset).toEqual({ theme: "light", color: "green" });
		expect(result.replaceCalls).toEqual([]);
	});

	it("ignores invalid stored values", () => {
		const result = runBootstrap({
			storage: {
				[THEME_STORAGE_KEY]: "sepia",
				[COLOR_STORAGE_KEY]: "purple",
			},
			prefersDark: false,
		});
		expect(result.dataset).toEqual({ theme: "light", color: "blue" });
	});

	it("applies a color hash case-insensitively, persists it, and strips only the hash", () => {
		const initialState = { marker: "preserved" };
		const result = runBootstrap({
			storage: {
				[THEME_STORAGE_KEY]: "dark",
				[COLOR_STORAGE_KEY]: "green",
			},
			hash: "#ORANGE",
			pathname: "/ru/developers",
			search: "?from=share",
			historyState: initialState,
		});
		expect(result.dataset).toEqual({ theme: "dark", color: "orange" });
		expect(result.storage.get(COLOR_STORAGE_KEY)).toBe("orange");
		expect(result.replaceCalls).toEqual([
			{ state: initialState, url: "/ru/developers?from=share" },
		]);
	});

	it("ignores unknown hashes and keeps the stored color", () => {
		const result = runBootstrap({
			storage: { [COLOR_STORAGE_KEY]: "green" },
			hash: "#section-1",
		});
		expect(result.dataset.color).toBe("green");
		expect(result.replaceCalls).toEqual([]);
	});

	it("handles color hash changes while open and ignores unknown hashes", () => {
		const result = runBootstrap({
			storage: { [COLOR_STORAGE_KEY]: "green" },
			pathname: "/en/faq",
			search: "?x=1",
		});
		expect(result.dataset.color).toBe("green");

		result.location.hash = "#Blue";
		result.dispatchHashChange();
		expect(result.dataset.color).toBe("blue");
		expect(result.storage.get(COLOR_STORAGE_KEY)).toBe("blue");
		expect(result.replaceCalls).toEqual([{ state: null, url: "/en/faq?x=1" }]);

		result.location.hash = "#unknown";
		result.dispatchHashChange();
		expect(result.dataset.color).toBe("blue");
		expect(result.replaceCalls).toHaveLength(1);
	});

	it("still applies appearance when storage is blocked", () => {
		const dataset: Dataset = {};
		vm.runInNewContext(themeBootstrapScript(), {
			localStorage: {
				getItem(): string | null {
					throw new Error("storage blocked");
				},
				setItem(): void {
					throw new Error("storage blocked");
				},
			},
			matchMedia(): { matches: boolean } {
				return { matches: false };
			},
			location: { hash: "#green", pathname: "/en", search: "" },
			history: {
				state: null,
				replaceState(): void {
					throw new Error("history blocked");
				},
			},
			document: { documentElement: { dataset } },
		});
		expect(dataset).toEqual({ theme: "light", color: "green" });
	});
});
