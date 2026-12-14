import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { Mirror } from "./sources";

const segment = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const safePath = (path: string) =>
	path.startsWith("/") &&
	path
		.slice(1)
		.split("/")
		.every((part) => segment.test(part));

/** Only canonical plain HTTPS paths, without userinfo, a query or a fragment. */
export function safePageUrl(url: string) {
	const parsed = new URL(url);
	if (
		parsed.protocol === "https:" &&
		!parsed.username &&
		!parsed.password &&
		!parsed.search &&
		!parsed.hash &&
		safePath(parsed.pathname) &&
		// A bare `?` or `#` leaves `search` and `hash` empty but stays in `href`.
		url === `${parsed.origin}${parsed.pathname}`
	)
		return parsed;
}

/** The mirror path of a spec the docs index lists, or null for an unsafe path. */
export const specPath = (path: string) => (safePath(path) ? `openapi${path}` : null);

/** The largest file a mirror holds: the biggest fetch limit. */
export const mirrorFileLimit = 4 * 2 ** 20;
/** Watched pages, documentation indexes and individual specs. */
export const documentLimit = 2 ** 20;

/**
 * A reader over a mirror directory that never leaves it: a relative path whose real path, after
 * every link, is a regular file inside the mirror's real root and within `mirrorFileLimit`.
 */
export function readMirror(dir: string): Mirror {
	const root = realpathSync(dir);
	const within = (file: string) => {
		const inside = relative(root, file);
		return !!inside && !inside.startsWith("..") && !isAbsolute(inside);
	};
	return (path) => {
		if (isAbsolute(path) || !within(resolve(root, path))) return undefined;
		let file: string;
		try {
			file = realpathSync(resolve(root, path));
		} catch {
			return undefined;
		}
		const stat = statSync(file);
		return within(file) && stat.isFile() && stat.size <= mirrorFileLimit
			? readFileSync(file, "utf8")
			: undefined;
	};
}
