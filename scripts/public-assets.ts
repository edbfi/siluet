import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Vite's dev-server fs.deny, which replaces Vite's defaults: its credential exclusions, then the
 * owner's storage. The prompt store's files are `prompts/<revision>.db*` (SPEC-stored-prompts
 * "Store"); a whole-folder `**\/prompts/**` would also refuse client modules in a source
 * folder named `prompts`.
 */
export const ownerStorageDeny = [
	".env",
	".env.*",
	"*.{crt,pem,key,p12,pfx,cer,der}",
	".npmrc",
	".yarnrc.yml",
	"**/.git/**",
	"studio.db",
	"studio.db-*",
	"diagnostics.db*",
	"owner-recovery.sqlite*",
	"installation.id",
	"**/prompts/+([0-9]).db*",
];

// Database names match by prefix, so journals and copies such as .bak are refused too;
// key files match by suffix, and the prompt store's folder by its name.
// Plain string checks also cover names holding a line break, where a regex `.` stops.
function ownerStorage(name: string) {
	const lower = name.toLowerCase();
	return (
		lower === "installation.id" ||
		lower === "diagnostics" ||
		lower.startsWith("diagnostics.db") ||
		lower.startsWith("studio.db") ||
		lower.startsWith("owner-recovery.sqlite") ||
		lower.endsWith(".key") ||
		lower === "prompts"
	);
}

// Vite copies the public tree verbatim, outside its dev-server fs.deny policy.
export function checkPublicAssets(root: string) {
	function visit(path: string, name: string) {
		const entry = lstatSync(path);
		if (entry.isSymbolicLink() || ownerStorage(name))
			throw new Error("Public assets must exclude filesystem links and owner storage files.");
		if (entry.isDirectory()) for (const child of readdirSync(path)) visit(join(path, child), child);
	}
	if (lstatSync(root, { throwIfNoEntry: false })) visit(root, "");
}

// SvelteKit handles public files before its application hook. Run this check
// ahead of that handler as the public tree can change while Vite is running.
export function guardPublicAssets(root: string): Plugin {
	return {
		name: "siluet-private-storage",
		enforce: "pre",
		configureServer(server) {
			server.middlewares.use((_req, res, next) => {
				try {
					checkPublicAssets(root);
				} catch {
					res.writeHead(403, { "cache-control": "no-store" });
					res.end("Public asset configuration is unsafe.");
					return;
				}
				next();
			});
		},
	};
}
