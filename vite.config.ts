import panda from "@pandacss/vite";
import adapter from "@sveltejs/adapter-bun";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig, type Plugin } from "vite";

/** The app's build. Browser tests make their own with other sources, and share no folder with it. */
export const studioConfig = ({
	out = "build",
	work = ".svelte-kit",
	plugins = [] as Plugin[],
} = {}) =>
	defineConfig({
		plugins: [
			...plugins,
			sveltekit({
				adapter: adapter({
					out,
					envPrefix: "SILUET_SERVER_",
					// For attachments. Admission holds every other route to much less.
					serverOptions: { hostname: "127.0.0.1", maxRequestBodySize: 100 * 1024 * 1024 },
				}),
				outDir: work,
				// The page registers the worker itself, once it can answer it.
				serviceWorker: { register: false },
				// SvelteKit adds a nonce to its own inline script and styles in every response.
				csp: {
					mode: "auto",
					directives: {
						"default-src": ["self"],
						"script-src": ["self"],
						"style-src": ["self"],
						// Svelte sets run-time values, such as a progress bar's width, as attributes.
						"style-src-attr": ["unsafe-inline"],
						// data: for the inlined icon, blob: for images loaded without the worker.
						"img-src": ["self", "data:", "blob:"],
						// blob: for clips the user attaches, which the browser previews and measures.
						"media-src": ["self", "blob:"],
						"object-src": ["none"],
						"base-uri": ["none"],
						"form-action": ["self"],
						"frame-ancestors": ["none"],
					},
				},
			}),
			panda({ transform: true }),
		],
		server: { host: "127.0.0.1", port: 5173, strictPort: true },
		ssr: { external: ["@tursodatabase/database"] },
	});

export default studioConfig();
