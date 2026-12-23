import { isLocale, type Locale, routing } from "./routing";

export function parseAcceptLanguage(header: string | null): Locale | null {
	if (header === null) return null;
	let bestLocale: Locale | null = null;
	let bestQuality = 0;
	const entries = header.split(",");
	for (const entry of entries) {
		const [tagPart, ...params] = entry.split(";");
		const primary = tagPart.trim().toLowerCase().split("-")[0] ?? "";
		if (!isLocale(primary)) continue;
		let quality = 1;
		for (const param of params) {
			const [key, value] = param.split("=");
			if (key?.trim().toLowerCase() === "q" && value !== undefined) {
				const parsed = Number.parseFloat(value);
				quality = Number.isFinite(parsed) ? parsed : 0;
			}
		}
		if (quality <= 0) continue;
		if (quality > bestQuality) {
			bestLocale = primary;
			bestQuality = quality;
		}
	}
	return bestLocale;
}

export function resolveRequestLocale(
	cookieLocale: string | undefined,
	acceptLanguage: string | null,
): Locale {
	if (cookieLocale !== undefined && isLocale(cookieLocale)) {
		return cookieLocale;
	}
	return parseAcceptLanguage(acceptLanguage) ?? routing.defaultLocale;
}
