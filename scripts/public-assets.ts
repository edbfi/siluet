import { lstatSync, readdirSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isFileLoadingAllowed, type Plugin } from "vite";

type ServingConfig = Parameters<typeof isFileLoadingAllowed>[0];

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

/** The file a dev-server request names: an `/@fs/` path, or one under the root. */
function requestedPath(root: string, url: string | undefined) {
	if (!url) return null;
	let pathname: string;
	try {
		pathname = decodeURIComponent(new URL(url, "http://dev.invalid").pathname);
	} catch {
		return null;
	}
	return pathname.startsWith("/@fs/") ? pathname.slice("/@fs".length) : join(root, pathname);
}

/** Whether a link at `path` reaches a file the deny list refuses. */
async function linksToDenied(config: ServingConfig, path: string) {
	const real = await realpath(path).catch(() => null);
	return !!real && real !== resolve(path) && !isFileLoadingAllowed(config, join(config.root, real));
}

/**
 * Vite matches fs.deny against the requested path, while its static handler follows links. A
 * link in the checkout could serve the prompt store or studio.db under another name, so a
 * request whose real path differs is refused when that real path is denied. Every deny pattern
 * matches at any depth, so the real path is checked as if under the root, where only the deny
 * list can refuse it. A directory request serves the directory's `index` file (sirv), or one of
 * its `index.*` modules (the resolver, the HTML fallback), so each of those is checked too.
 */
export function refuseStorageAliases(): Plugin {
	return {
		name: "siluet-storage-aliases",
		enforce: "pre",
		configureServer(server) {
			const config = server.environments.client.config;
			server.middlewares.use(async (req, res, next) => {
				const path = requestedPath(config.root, req.url);
				if (path && (await refused(config, path))) {
					res.writeHead(403, { "cache-control": "no-store" });
					res.end("Refused.");
					return;
				}
				next();
			});
		},
	};
}

async function refused(config: ServingConfig, path: string) {
	if (await linksToDenied(config, path)) return true;
	if (!(await stat(path).catch(() => null))?.isDirectory()) return false;
	// A directory Siluet cannot list could still serve an index link: refuse it.
	const names = await readdir(path).catch(() => null);
	if (names === null) return true;
	for (const name of names)
		if (
			(name === "index" || name.startsWith("index.")) &&
			(await linksToDenied(config, join(path, name)))
		)
			return true;
	return false;
}
