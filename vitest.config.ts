import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"@": fileURLToPath(new URL("./src", import.meta.url)),
			"next/server": fileURLToPath(
				new URL("./node_modules/next/server.js", import.meta.url),
			),
		},
	},
	test: {
		environment: "node",
		include: ["test/**/*.test.ts"],
		server: {
			deps: {
				inline: ["next-intl"],
			},
		},
	},
});
