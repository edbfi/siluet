import panda from "@pandacss/vite";
import adapter from "@sveltejs/adapter-bun";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

import { clientBudget } from "./scripts/bundle-budget.ts";
import {
	checkPublicAssets,
	guardPublicAssets,
	ownerStorageDeny,
	refuseStorageAliases,
} from "./scripts/public-assets.ts";
import { serverEnvPrefix, serverOptions } from "./scripts/server-options.ts";

checkPublicAssets("static");

const bunAdapter = adapter({ envPrefix: serverEnvPrefix, serverOptions });

// The root layout imports StudioShell on every route. Co-locate its static dependencies
// to avoid fetching many small chunks. Keep the layout outside the group and the shell's
// static imports free of $app/* and Kit runtime modules. SvelteKit must initialize its
// payload before loading the client runtime.
const shell = { name: "shell", test: /\/src\/lib\/components\/workspace\/StudioShell\.svelte$/ };

export default defineConfig({
	environments: {
		client: { build: { rolldownOptions: { output: { codeSplitting: { groups: [shell] } } } } },
	},
	plugins: [
		guardPublicAssets("static"),
		refuseStorageAliases(),
		sveltekit({
			adapter: bunAdapter,
			// Pages render dynamically, so SvelteKit adds a per-response nonce for its own
			// inline scripts and styles. The hook adds frame, sniffing and referrer headers.
			csp: {
				mode: "auto",
				directives: {
					"default-src": ["self"],
					"script-src": ["self"],
					"style-src": ["self"],
					// Style attributes only, never <style> elements: Svelte renders `style:`
					// directives with runtime values (Seedream and video frame sizes, setup
					// artwork) and its route announcer as attributes, and app.html wraps the
					// body in one. Hashes cannot cover runtime values. Attribute URLs still
					// obey img-src.
					"style-src-attr": ["unsafe-inline"],
					// data: for the Siluet icon, which Vite inlines as a small asset; blob: for
					// local image previews and for saved and staged images, fetched with the bearer.
					"img-src": ["self", "data:", "blob:"],
					// blob: for Gallery clips, which the page fetches with its bearer and plays from memory.
					"media-src": ["self", "blob:"],
					"object-src": ["none"],
					"base-uri": ["none"],
					"form-action": ["self"],
					"frame-ancestors": ["none"],
				},
			},
		}),
		panda({ transform: true }),
		clientBudget(),
	],
	server: {
		host: "127.0.0.1",
		port: 5173,
		strictPort: true,
		fs: { deny: ownerStorageDeny },
	},
	ssr: { external: ["@tursodatabase/database"] },
});
