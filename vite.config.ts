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

// Kit's start entry must set its payload before the client runtime evaluates. Give the
// payload first pick, then group the hooks, layout and error boundary every route loads.
const groups = [
	{ name: "payload", test: /@sveltejs\/kit\/.*\/runtime\/client\/payload\.js$/ },
	{ name: "shell", test: /\/src\/(hooks\.client\.ts|routes\/\+(layout|error)\.svelte)$/ },
	// Rolldown also captures dependencies of each group. Keep shared imports above
	// Gallery so Jobs and the composers never load the Gallery pages.
	{ name: "forms", test: /@sveltejs\/kit\/.*\/runtime\/app\/forms\// },
	{
		name: "media",
		test: /\/src\/lib\/(components\/(media\/(private-media\.ts|PrivateExport\.svelte)|gallery\/VideoTile\.svelte)|shared\/gallery\/(file-name|image-set|limits|positioned-layers)\.ts)$/,
	},
	{ name: "gallery", test: /\/src\/routes\/gallery\// },
	// Settings shares model access, prompt deletion and small helpers with the composers.
	// Keep those imports separate so neither composer loads a Settings page.
	{
		name: "settings-shared",
		test: /\/src\/lib\/shared\/(text|post-json|prompts\/deletion-notice|providers\/(check-inventory|inventory|toapis-origin))\.ts$/,
	},
	// Bundle the provider tabs together and the smaller preference pages together.
	// Diagnostics uses the same layout and confirmation dialog but keeps its own log and report.
	{
		name: "settings-layout",
		test: /\/src\/(routes\/settings\/\+layout\.svelte|lib\/components\/settings\/)/,
	},
	{ name: "providers", test: /\/src\/routes\/settings\/providers\// },
	{ name: "preferences", test: /\/src\/routes\/settings\/(appearance|privacy|security)\// },
];

export default defineConfig({
	environments: {
		client: { build: { rolldownOptions: { output: { codeSplitting: { groups } } } } },
	},
	plugins: [
		guardPublicAssets("static"),
		refuseStorageAliases(),
		sveltekit({
			adapter: bunAdapter,
			serviceWorker: { register: false },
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
