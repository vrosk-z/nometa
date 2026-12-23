/**
 * Appearance constants shared by the pre-paint bootstrap script, client
 * controls, and tests. Polarity keeps the existing "theme" key so returning
 * visitors preserve it; color uses a separate key and defaults to blue.
 */
export const COLOR_THEMES = ["orange", "blue", "green"] as const;
export type ColorTheme = (typeof COLOR_THEMES)[number];
export type Polarity = "dark" | "light";

export const DEFAULT_COLOR_THEME: ColorTheme = "blue";
export const THEME_STORAGE_KEY = "theme";
export const COLOR_STORAGE_KEY = "vrosk.color.v1";

export function isColorTheme(value: string): value is ColorTheme {
	return value === "orange" || value === "blue" || value === "green";
}

export function isPolarity(value: string): value is Polarity {
	return value === "dark" || value === "light";
}

export function themeBootstrapScript(): string {
	const colors = JSON.stringify(COLOR_THEMES);
	const themeKey = JSON.stringify(THEME_STORAGE_KEY);
	const colorKey = JSON.stringify(COLOR_STORAGE_KEY);
	const defaultColor = JSON.stringify(DEFAULT_COLOR_THEME);
	return `(function () {
	var root = document.documentElement;
	var colors = ${colors};
	var themeKey = ${themeKey};
	var colorKey = ${colorKey};
	var defaultColor = ${defaultColor};
	function isColor(value) {
		for (var index = 0; index < colors.length; index += 1) {
			if (colors[index] === value) return true;
		}
		return false;
	}
	function readStored(key) {
		try {
			return localStorage.getItem(key);
		} catch (error) {
			return null;
		}
	}
	function persist(key, value) {
		try {
			localStorage.setItem(key, value);
		} catch (error) {
			// Storage can be blocked; the page still uses the applied preference.
		}
	}
	function readHashColor() {
		try {
			return location.hash.slice(1).toLowerCase();
		} catch (error) {
			return "";
		}
	}
	function stripHash() {
		try {
			history.replaceState(history.state, "", location.pathname + location.search);
		} catch (error) {
			// Keep the hash when history cannot be updated.
		}
	}
	function syncMeta() {
		var meta =
			typeof document.querySelector === "function"
				? document.querySelector('meta[name="theme-color"]')
				: null;
		if (meta && typeof getComputedStyle === "function") {
			try {
				var canvas = getComputedStyle(root).getPropertyValue("--canvas").trim();
				if (canvas) meta.setAttribute("content", canvas);
			} catch (error) {
				// SiteHeader syncs the browser color after hydration if styles are not ready.
			}
		}
	}
	var theme = readStored(themeKey);
	if (theme !== "dark" && theme !== "light") {
		try {
			theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
		} catch (error) {
			theme = "dark";
		}
	}
	var color = defaultColor;
	var hashColor = readHashColor();
	if (isColor(hashColor)) {
		color = hashColor;
		persist(colorKey, color);
		stripHash();
	} else {
		var storedColor = readStored(colorKey);
		if (isColor(storedColor)) color = storedColor;
	}
	root.dataset.theme = theme;
	root.dataset.color = color;
	syncMeta();
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
		window.addEventListener("hashchange", function () {
			var nextColor = readHashColor();
			if (!isColor(nextColor)) return;
			persist(colorKey, nextColor);
			root.dataset.color = nextColor;
			syncMeta();
			stripHash();
		});
	}
})();`;
}
