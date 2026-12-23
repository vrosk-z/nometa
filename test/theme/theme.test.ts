import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	COLOR_THEMES,
	type ColorTheme,
	DEFAULT_COLOR_THEME,
	isColorTheme,
	isPolarity,
	type Polarity,
} from "../../src/lib/theme";
import { CANONICAL_PALETTES, PALETTE_TOKENS } from "./palettes";

type CssRule = { selectors: string[]; declarations: Map<string, string> };

function parseTopLevelRules(css: string): CssRule[] {
	const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const rules: CssRule[] = [];
	let cursor = 0;
	while (cursor < source.length) {
		const open = source.indexOf("{", cursor);
		if (open === -1) break;
		const rawPrelude = source.slice(cursor, open).trim();
		const lastSemicolon = rawPrelude.lastIndexOf(";");
		const prelude =
			lastSemicolon === -1
				? rawPrelude
				: rawPrelude.slice(lastSemicolon + 1).trim();
		let depth = 1;
		let index = open + 1;
		while (index < source.length && depth > 0) {
			const char = source[index];
			if (char === "{") depth += 1;
			else if (char === "}") depth -= 1;
			index += 1;
		}
		if (depth !== 0) throw new Error(`Unbalanced CSS block: ${prelude}`);
		const body = source.slice(open + 1, index - 1);
		if (prelude.length > 0 && !prelude.startsWith("@")) {
			const selectors = prelude
				.split(",")
				.map((selector) => selector.trim())
				.filter((selector) => selector.length > 0);
			const declarations = new Map<string, string>();
			for (const declaration of body.split(";")) {
				const colon = declaration.indexOf(":");
				if (colon === -1) continue;
				const name = declaration.slice(0, colon).trim();
				const value = declaration.slice(colon + 1).trim();
				if (name.startsWith("--") && value.length > 0) {
					declarations.set(name, value);
				}
			}
			rules.push({ selectors, declarations });
		}
		cursor = index;
	}
	return rules;
}

function declarationsFor(
	rules: readonly CssRule[],
	selector: string,
): Map<string, string> {
	const rule = rules.find((candidate) =>
		candidate.selectors.includes(selector),
	);
	if (!rule) throw new Error(`Missing CSS rule for selector: ${selector}`);
	return rule.declarations;
}

function resolvedTokens(
	rules: readonly CssRule[],
	color: ColorTheme,
	theme: Polarity,
): Map<string, string> {
	const tokens = new Map<string, string>();
	for (const [name, value] of declarationsFor(
		rules,
		`html[data-theme="${theme}"]`,
	)) {
		tokens.set(name, value);
	}
	if (color !== "orange") {
		for (const [name, value] of declarationsFor(
			rules,
			`html[data-theme="${theme}"][data-color="${color}"]`,
		)) {
			tokens.set(name, value);
		}
	}
	return tokens;
}

function requireToken(tokens: Map<string, string>, name: string): string {
	const value = tokens.get(name);
	if (value === undefined) throw new Error(`Missing token: ${name}`);
	return value;
}

type Rgb = [number, number, number];

function parseHex(value: string): Rgb {
	const match = /^#([0-9a-f]{6})$/i.exec(value);
	if (!match) throw new Error(`Expected a 6-digit hex color, got: ${value}`);
	const hex = match[1];
	return [
		Number.parseInt(hex.slice(0, 2), 16),
		Number.parseInt(hex.slice(2, 4), 16),
		Number.parseInt(hex.slice(4, 6), 16),
	];
}

function channelToLinear(channel: number): number {
	const normalized = channel / 255;
	return normalized <= 0.04045
		? normalized / 12.92
		: ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance([red, green, blue]: Rgb): number {
	return (
		0.2126 * channelToLinear(red) +
		0.7152 * channelToLinear(green) +
		0.0722 * channelToLinear(blue)
	);
}

function contrastRatio(foreground: string, background: string): number {
	const first = luminance(parseHex(foreground));
	const second = luminance(parseHex(background));
	const lighter = Math.max(first, second);
	const darker = Math.min(first, second);
	return (lighter + 0.05) / (darker + 0.05);
}

const cssUrl = new URL("../../src/app/globals.css", import.meta.url);
const CSS_RULES = parseTopLevelRules(
	readFileSync(fileURLToPath(cssUrl), "utf8"),
);
const SURFACES = [
	"--canvas",
	"--surface",
	"--surface-elevated",
	"--surface-muted",
	"--surface-hover",
] as const;
const BASE_SURFACES = [
	"--canvas",
	"--surface",
	"--surface-elevated",
	"--surface-muted",
] as const;
const TEXT_TOKENS = ["--ink", "--ink-secondary", "--ink-muted"] as const;
const ACCENT_AND_STATUS = [
	"--accent",
	"--status-ok",
	"--status-warn",
	"--status-low",
	"--status-err",
] as const;

describe.each(COLOR_THEMES)("%s palette", (color) => {
	describe.each(["dark", "light"] as const)("%s mode", (theme) => {
		it("mirrors the canonical tokens", () => {
			const tokens = resolvedTokens(CSS_RULES, color, theme);
			for (const token of PALETTE_TOKENS) {
				expect(requireToken(tokens, token), `${color}/${theme} ${token}`).toBe(
					CANONICAL_PALETTES[color][theme][token],
				);
			}
		});

		it("meets WCAG AA contrast for text, controls, and statuses", () => {
			const tokens = resolvedTokens(CSS_RULES, color, theme);
			const failures: string[] = [];
			const check = (foreground: string, background: string) => {
				const ratio = contrastRatio(
					requireToken(tokens, foreground),
					requireToken(tokens, background),
				);
				if (ratio < 4.5) {
					failures.push(`${foreground} on ${background}: ${ratio.toFixed(2)}`);
				}
			};
			for (const foreground of TEXT_TOKENS) {
				for (const background of SURFACES) check(foreground, background);
			}
			for (const foreground of ACCENT_AND_STATUS) {
				for (const background of BASE_SURFACES) check(foreground, background);
			}
			check("--accent-ink", "--accent");
			check("--accent-ink", "--accent-hover");
			check("--code-text", "--code-bg");
			check("--code-text", "--surface");
			expect(failures).toEqual([]);
		});
	});
});

describe("theme helpers", () => {
	it("defaults the color theme to blue", () => {
		expect(DEFAULT_COLOR_THEME).toBe("blue");
	});

	it("validates colors and polarity", () => {
		for (const color of COLOR_THEMES) {
			expect(isColorTheme(color)).toBe(true);
		}
		expect(isColorTheme("purple")).toBe(false);
		expect(isColorTheme("")).toBe(false);
		expect(isPolarity("dark")).toBe(true);
		expect(isPolarity("light")).toBe(true);
		expect(isPolarity("system")).toBe(false);
	});
});
