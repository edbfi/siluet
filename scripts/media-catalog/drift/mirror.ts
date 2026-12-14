import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { seedanceHevcFramePage } from "../seedance-hevc-evidence";
import type { Mirror } from "./sources";

const bflFramePage = "https://docs.bfl.ml/flux_3/flux3_video.md";
const segment = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// The docs hosts, then the vendors' whose pages bound Poyo.ai's video frames.
const pageHosts = new Set([
	"docs.poyo.ai",
	"docs.toapis.com",
	"kling.ai",
	"docs.dev.runwayml.com",
	"docs.byteplus.com",
	"docs.grok.com",
	"docs.modelstudio.console.alibabacloud.com",
	"www.alibabacloud.com",
	// AI/ML API, a host whose page sizes Hailuo 02 (owner decisions, 2026-12-10).
	"docs.aimlapi.com",
	// Google's Veo 3.1 and text-to-video pages, which state MP4 for the Poyo.ai Veo 3.1 Official
	// IDs' family and for Gemini Omni, which Poyo.ai names as Omni Flash's model.
	"docs.cloud.google.com",
]);
/** The paths a `poyo.ai` page may have: one model's agent-readable page, or its rendered page. */
const modelPage = /^\/models\/[a-z0-9][a-z0-9-]*\/llms\.txt$/;
const renderedModelPage = /^\/models\/[a-z0-9][a-z0-9-]*$/;
const safePath = (path: string) =>
	path.startsWith("/") &&
	path
		.slice(1)
		.split("/")
		.every((part) => segment.test(part));

/**
 * The mirror path of a watched page. Only plain HTTPS paths on the docs hosts, without userinfo,
 * a query or a fragment, are accepted.
 */
export function mirrorPath(url: string) {
	const parsed = new URL(url);
	if (
		parsed.protocol !== "https:" ||
		parsed.username ||
		parsed.password ||
		!(
			pageHosts.has(parsed.host) ||
			url === bflFramePage ||
			url === "https://docs.bfl.ml/flux_3_1/flux31_video_overview.md" ||
			url === seedanceHevcFramePage.url ||
			(parsed.host === "poyo.ai" &&
				(modelPage.test(parsed.pathname) || renderedModelPage.test(parsed.pathname)))
		) ||
		parsed.search ||
		parsed.hash ||
		!safePath(parsed.pathname) ||
		// A bare `?` or `#` leaves `search` and `hash` empty but stays in `href`, so compare the
		// URL with its origin and path alone.
		url !== `${parsed.origin}${parsed.pathname}`
	)
		throw new Error(`Refusing unsafe page URL ${url}.`);
	// A rendered model page sits beside its slug's folder, which holds the slug's llms.txt.
	const rendered = parsed.host === "poyo.ai" && renderedModelPage.test(parsed.pathname);
	return `pages/${parsed.host}${parsed.pathname}${rendered ? ".html" : ""}`;
}

/** The mirror path of a spec the docs index lists, or null for an unsafe path. */
export const specPath = (path: string) => (safePath(path) ? `openapi${path}` : null);

/** The largest file a mirror holds: the biggest fetch limit. */
export const mirrorFileLimit = 4 * 2 ** 20;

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
