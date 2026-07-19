import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clean } from "./src/index.ts";

const EXIFTOOL = "/usr/bin/vendor_perl/exiftool";
const dirs = ["test/fixtures/jpeg/generated", "test/fixtures/jpeg/external"];
for (const dir of dirs) {
	for (const f of readdirSync(dir)) {
		if (!f.endsWith(".jpg")) continue;
		const path = join(dir, f);
		const bytes = new Uint8Array(readFileSync(path));
		let cleaned;
		try {
			cleaned = (await clean(bytes)).bytes;
		} catch (e) {
			console.log(`\n### ${f}: clean() threw ${e?.code ?? e}`);
			continue;
		}
		const tmp = join(tmpdir(), `probe-${f}`);
		writeFileSync(tmp, cleaned);
		const out = execFileSync(EXIFTOOL, ["-json", tmp], { encoding: "utf8" });
		const tags = Object.keys(JSON.parse(out)[0]).sort();
		console.log(`\n### ${f} -> ${tags.length} tags`);
		console.log(tags.join(", "));
	}
}
