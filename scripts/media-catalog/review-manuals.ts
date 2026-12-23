import { hailuoHost, hailuoSpec } from "../../src/lib/server/providers/poyo/catalog/video/hailuo";
import { poyoVideoOperations } from "../../src/lib/shared/media-catalog/registry";
import { hailuo23Model } from "../../src/lib/shared/video-studio/poyo-hailuo";
import { committedBaseline, type WatchedPage } from "./drift";
import { queueProjection } from "./queue";
import openapi from "./sources/poyo-openapi-2026-12-22.json";

const models: Readonly<Record<string, { readonly spec: string }>> = openapi.models;
const docsOrigin = "https://docs.poyo.ai";

// These manuals keep the original frame, Save or container evidence pins recorded in the inventory.
// Seedance 2 Mini's backs text Auto alone, so only that contract binds it. Gemini Omni's back
// clips alone, so only Reviews with a clip bind them. Kling O1 and O3 Image's back elements alone.
const heldManuals = new Set(
	[
		"flux-3",
		"runway-gen-4-5", // Only reference mode binds this manual.
		"seedance-2",
		"seedance-2-mini",
		"wan2.2-text-to-video-fast",
		"omni-flash",
		"gemini-omni-1.1-flash",
		"gemini-omni-1.2-flash",
	]
		.map((slug) => `video-series/${slug}`)
		.concat("image-series/kling-o1", "image-series/kling-o3")
		.map((page) => `${docsOrigin}/api-manual/${page}.md`),
);

/** Bind watched Markdown manuals, or the OpenAPI document itself for Hailuo 2.3. */
export function reviewManuals(
	modelIds: Iterable<string>,
	pages: readonly Pick<WatchedPage, "url" | "sha256">[],
	manifest: readonly { path: string; sha256: string }[] = [],
) {
	const pins = new Map<string, string>();
	for (const { url, sha256 } of pages) {
		if (
			(url !== hailuoHost.url && !url.startsWith(`${docsOrigin}/api-manual/`)) ||
			!sha256 ||
			heldManuals.has(url)
		)
			continue;
		const prior = pins.get(url);
		if (prior && prior !== sha256) throw new Error(`${url} has conflicting Review pins.`);
		pins.set(url, sha256);
	}
	const reviewed: [string, string][] = [];
	for (const id of modelIds) {
		const spec = Object.hasOwn(models, id) ? models[id].spec : undefined;
		const page = spec?.endsWith(".json") && pins.get(docsOrigin + spec.replace(/\.json$/, ".md"));
		if (id === hailuo23Model) {
			if (spec !== hailuoSpec.path) continue;
			const matches = manifest.filter((pin) => pin.path === spec);
			if (page || new Set(matches.map((pin) => pin.sha256)).size > 1)
				throw new Error(`${spec} has conflicting Review pins.`);
			if (matches[0]?.sha256) reviewed.push([id, `openapi:sha256:${matches[0].sha256}`]);
			const host = pins.get(hailuoHost.url);
			if (host) reviewed.push([`${id}:first-frame-to-video`, host]);
			continue;
		}
		if (page) reviewed.push([id, page]);
	}
	return Object.fromEntries(reviewed);
}

export function renderReviewManuals() {
	const models = new Set(queueProjection().rows.map(({ key }) => key.model));
	for (const { key } of poyoVideoOperations) models.add(key.model);
	const pins = reviewManuals([...models].sort(), committedBaseline().pages, openapi.manifest);
	return `${JSON.stringify(pins, null, "\t")}\n`;
}

export const reviewManualsPath = new URL(
	"../../src/lib/server/providers/poyo/review-manuals.json",
	import.meta.url,
);
