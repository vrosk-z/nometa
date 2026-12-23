import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * Resolve an external oracle CLI. Precedence: explicit env override named after
 * the tool (e.g. `EXIFTOOL=/path/to/exiftool`), known install candidates, then
 * PATH. Lets local non-global installs (~/.local/bin) and CI be exercised.
 */
export function resolveBinary(
	name: string,
	candidates: readonly string[] = [],
): string | undefined {
	const override = process.env[name.toUpperCase()];
	if (override && existsSync(override)) {
		return override;
	}
	for (const candidate of candidates) {
		if (existsSync(candidate)) {
			return candidate;
		}
	}
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		if (!dir) continue;
		const full = join(dir, name);
		if (existsSync(full)) {
			return full;
		}
	}
	return undefined;
}
