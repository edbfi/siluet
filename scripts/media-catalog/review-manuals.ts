import { poyoVideoOperations } from "../../src/lib/shared/media-catalog/registry";
import { committedBaseline, type WatchedPage } from "./drift";
import { queueProjection } from "./queue";
import openapi from "./sources/poyo-openapi-2026-12-12.json";

const models: Readonly<Record<string, { readonly spec: string }>> = openapi.models;
const docsOrigin = "https://docs.poyo.ai";

// These manuals keep the original frame, Save or container evidence pins recorded in the inventory.
const heldManuals = new Set(
	["flux-3", "seedance-2", "wan2.2-text-to-video-fast", "omni-flash"].map(
		(slug) => `${docsOrigin}/api-manual/video-series/${slug}.md`,
	),
);

/** Bind each queued ID to the watched Markdown companion of its exact pinned OpenAPI spec. */
export function reviewManuals(
	modelIds: Iterable<string>,
	pages: readonly Pick<WatchedPage, "url" | "sha256">[],
) {
	const pins = new Map<string, string>();
	for (const { url, sha256 } of pages) {
		if (!url.startsWith(`${docsOrigin}/api-manual/`) || !sha256 || heldManuals.has(url)) continue;
		const prior = pins.get(url);
		if (prior && prior !== sha256) throw new Error(`${url} has conflicting Review pins.`);
		pins.set(url, sha256);
	}
	const reviewed: [string, string][] = [];
	for (const id of modelIds) {
		const spec = Object.hasOwn(models, id) ? models[id].spec : undefined;
		const page = spec?.endsWith(".json") && pins.get(docsOrigin + spec.replace(/\.json$/, ".md"));
		if (page) reviewed.push([id, page]);
	}
	return Object.fromEntries(reviewed);
}

export function renderReviewManuals() {
	const models = new Set(queueProjection().rows.map(({ key }) => key.model));
	for (const { key } of poyoVideoOperations) models.add(key.model);
	const pins = reviewManuals([...models].sort(), committedBaseline().pages);
	return `${JSON.stringify(pins, null, "\t")}\n`;
}

export const reviewManualsPath = new URL(
	"../../src/lib/server/providers/poyo/review-manuals.json",
	import.meta.url,
);
