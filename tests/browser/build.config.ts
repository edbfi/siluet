import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { studioConfig } from "../../vite.config.ts";

const folder = resolve(import.meta.dirname, "build");

/** The same app with a fixture provider. The launcher expects itself beside it. */
const fixtures: Plugin = {
	name: "siluet-test-sources",
	enforce: "pre",
	resolveId: (id) =>
		id.endsWith("/server/sources.ts") ? resolve(import.meta.dirname, "sources.ts") : null,
	async buildStart() {
		await mkdir(resolve(folder, "scripts"), { recursive: true });
		await copyFile("scripts/start.ts", resolve(folder, "scripts/start.ts"));
	},
};

export default studioConfig({
	out: resolve(folder, "build"),
	work: resolve(folder, "work"),
	plugins: [fixtures],
});
