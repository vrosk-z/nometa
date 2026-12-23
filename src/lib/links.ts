import type { ColorTheme } from "@/lib/theme";

export const PORTFOLIO_URL = "https://vrosk-z.github.io/";

export function portfolioUrl(color: ColorTheme): string {
	return `${PORTFOLIO_URL}#${color}`;
}
