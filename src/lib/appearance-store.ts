"use client";

import { useSyncExternalStore } from "react";
import {
	COLOR_STORAGE_KEY,
	type ColorTheme,
	DEFAULT_COLOR_THEME,
	isColorTheme,
	isPolarity,
	type Polarity,
	THEME_STORAGE_KEY,
} from "@/lib/theme";

const themeMediaQuery = "(prefers-color-scheme: dark)";
const subscribers = new Set<() => void>();
let stopObserving: (() => void) | null = null;

function readStoredTheme(): Polarity | null {
	try {
		const stored = localStorage.getItem(THEME_STORAGE_KEY);
		return stored !== null && isPolarity(stored) ? stored : null;
	} catch {
		return null;
	}
}

function readStoredColor(): ColorTheme | null {
	try {
		const stored = localStorage.getItem(COLOR_STORAGE_KEY);
		return stored !== null && isColorTheme(stored) ? stored : null;
	} catch {
		return null;
	}
}

function currentTheme(): Polarity {
	return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function currentColor(): ColorTheme {
	const color = document.documentElement.dataset.color;
	return color !== undefined && isColorTheme(color)
		? color
		: DEFAULT_COLOR_THEME;
}

function setStoredTheme(theme: Polarity): void {
	try {
		localStorage.setItem(THEME_STORAGE_KEY, theme);
	} catch {
		// Storage can be unavailable in restricted contexts.
	}
}

function setStoredColor(color: ColorTheme): void {
	try {
		localStorage.setItem(COLOR_STORAGE_KEY, color);
	} catch {
		// Storage can be unavailable in restricted contexts.
	}
}

export function applyTheme(theme: Polarity): void {
	setStoredTheme(theme);
	document.documentElement.dataset.theme = theme;
}

export function applyColor(color: ColorTheme): void {
	setStoredColor(color);
	document.documentElement.dataset.color = color;
}

function syncThemeColorMeta(): void {
	const canvas = getComputedStyle(document.documentElement)
		.getPropertyValue("--canvas")
		.trim();
	if (!canvas) return;
	const existing = document.head.querySelector('meta[name="theme-color"]');
	const meta =
		existing instanceof HTMLMetaElement
			? existing
			: document.createElement("meta");
	if (!(existing instanceof HTMLMetaElement)) {
		meta.name = "theme-color";
		document.head.append(meta);
	}
	meta.content = canvas;
}

function notifySubscribers(): void {
	for (const subscriber of subscribers) subscriber();
}

function observeAppearance(): () => void {
	const root = document.documentElement;
	const media = window.matchMedia(themeMediaQuery);
	const syncAttributes = (): boolean => {
		let repaired = false;
		const nextTheme = readStoredTheme() ?? (media.matches ? "dark" : "light");
		if (root.dataset.theme !== nextTheme) {
			root.dataset.theme = nextTheme;
			repaired = true;
		}
		const nextColor = readStoredColor() ?? DEFAULT_COLOR_THEME;
		if (root.dataset.color !== nextColor) {
			root.dataset.color = nextColor;
			repaired = true;
		}
		return repaired;
	};
	const observer = new MutationObserver(() => {
		// Next.js re-applies the [locale] layout defaults on locale switches;
		// restore the saved or OS appearance before notifying subscribers.
		if (syncAttributes()) return;
		syncThemeColorMeta();
		notifySubscribers();
	});
	observer.observe(root, {
		attributes: true,
		attributeFilter: ["data-theme", "data-color"],
	});
	syncAttributes();
	syncThemeColorMeta();
	const handleMediaChange = () => {
		if (readStoredTheme() === null) {
			root.dataset.theme = media.matches ? "dark" : "light";
		}
		syncThemeColorMeta();
		notifySubscribers();
	};
	media.addEventListener("change", handleMediaChange);
	return () => {
		observer.disconnect();
		media.removeEventListener("change", handleMediaChange);
	};
}

function subscribeToAppearance(onStoreChange: () => void): () => void {
	subscribers.add(onStoreChange);
	if (stopObserving === null) stopObserving = observeAppearance();
	return () => {
		subscribers.delete(onStoreChange);
		if (subscribers.size === 0 && stopObserving !== null) {
			stopObserving();
			stopObserving = null;
		}
	};
}

function serverTheme(): Polarity {
	return "dark";
}

function serverColor(): ColorTheme {
	return DEFAULT_COLOR_THEME;
}

export function useAppearanceTheme(): Polarity {
	return useSyncExternalStore(subscribeToAppearance, currentTheme, serverTheme);
}

export function useAppearanceColor(): ColorTheme {
	return useSyncExternalStore(subscribeToAppearance, currentColor, serverColor);
}
