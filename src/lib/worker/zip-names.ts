/** Split "name.ext" at the last dot; dotfiles and trailing dots have no ext. */
function splitExtension(name: string): { stem: string; ext: string } {
	const dot = name.lastIndexOf(".");
	if (dot <= 0 || dot === name.length - 1) {
		return { stem: name, ext: "" };
	}
	return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

/**
 * Return archive entry names in input order with duplicates made unique by a
 * deterministic `-2`, `-3`, ... suffix placed before the extension
 * (`photo.jpg`, `photo-2.jpg`). Already-unique names are kept verbatim.
 */
export function uniqueZipEntryNames(names: readonly string[]): string[] {
	const used = new Set<string>();
	const out: string[] = [];
	for (const name of names) {
		let candidate = name;
		if (used.has(candidate)) {
			const { stem, ext } = splitExtension(name);
			let suffix = 2;
			candidate = `${stem}-${suffix}${ext}`;
			while (used.has(candidate)) {
				suffix += 1;
				candidate = `${stem}-${suffix}${ext}`;
			}
		}
		used.add(candidate);
		out.push(candidate);
	}
	return out;
}
