import ledger from "../../../../docs/media-catalog.v1.json";
import {
	seedancePricingGuide,
	videoUploadGuide,
} from "../../../../src/lib/server/providers/toapis/flash-edit";
import {
	assertKlingInventoryPins,
	klingEvidenceSetProblems,
	klingGuideSources,
	klingOperationEvidence,
} from "../../../../src/lib/server/providers/toapis/kling-operation-evidence";
import videoInventory from "../../../../src/lib/server/providers/toapis/video-rows-inventory.json";
import { videoStatusGuide } from "../../../../src/lib/server/providers/toapis/video-status-guide";
import { toapisDescriptorPages } from "../../../../src/lib/shared/media-catalog/toapis/descriptors";
import { seedance25Page } from "../../../../src/lib/shared/media-catalog/toapis/seedance-2-5";
import { statusRoute } from "../../../../src/lib/shared/media-catalog/toapis/status-route";
import type { PageComparison } from "../../drift/pages";
import type { Finding } from "../../drift/report";
import { type Redirect, redirectText, type WatchedPage } from "../../drift/sources";
import { sha256 } from "../../project";
import toapisPages from "../../sources/toapis-pages.json";

export function toapisWatchedPages() {
	assertKlingInventoryPins();
	// The ledger's ToAPIs model list and public catalog and the docs index, as Markdown, at their
	// recorded digests, then each descriptor's page at the digest it binds.
	const {
		sources: { keyList, snapshot, upload, imageStatus },
		lifecycleMarkdownPins,
	} = ledger.providers.toapis;
	const { modelList, catalog, index, llms, museImage } = toapisPages.pages;
	const toapis: WatchedPage[] = [
		{ ...modelList, kind: "toapis-model-list", url: `${keyList}.md` },
		{ ...catalog, kind: "toapis-catalog", url: `${snapshot}.md` },
		{ ...index, kind: "toapis-index" },
		{ ...llms, kind: "toapis-index" },
		{
			...museImage,
			kind: "toapis-guide",
			url: `${ledger.providers.toapis.sources["muse-image"]}.md`,
		},
		{
			kind: "toapis-guide",
			url: `${upload}.md`,
			sha256: lifecycleMarkdownPins.upload,
			note: "Qwen local WebP multipart upload and receipt",
		},
		{
			kind: "toapis-guide",
			url: `${imageStatus}.md`,
			sha256: lifecycleMarkdownPins.imageStatus,
			note: "Shared image task states, results, expiry, billing and polling",
		},
		{
			kind: "toapis-guide",
			url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation.md",
			sha256: "8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950",
			note: "standard Mini model, input and 4-15 second output contract",
		},
		{
			kind: "toapis-guide",
			url: videoStatusGuide.url,
			sha256: videoStatusGuide.sha256,
			note: "video task envelope, status and result URLs, and the count notes' one-output reading",
		},
		{
			kind: "toapis-guide",
			url: seedancePricingGuide.url,
			sha256: seedancePricingGuide.sha256,
			note: "G11d Flash edit preauthorization and actual token settlement",
		},
		{
			kind: "toapis-guide",
			url: videoUploadGuide.url,
			sha256: videoUploadGuide.sha256,
			note: "G11d Flash measured edit source upload and receipt",
		},
		{
			kind: "toapis-guide",
			...klingGuideSources["kling-v2-6"],
			note: "Kling v2.6 operation evidence",
			klingEvidence: {
				model: "kling-v2-6",
				records: klingOperationEvidence.filter(({ key }) => key.model === "kling-v2-6"),
			},
		},
		{
			kind: "toapis-guide",
			...klingGuideSources["kling-v3"],
			note: "Kling v3 operation evidence",
			klingEvidence: {
				model: "kling-v3",
				records: klingOperationEvidence.filter(({ key }) => key.model === "kling-v3"),
			},
		},
		{
			kind: "toapis-descriptor",
			url: `${seedance25Page.url}.md`,
			sha256: seedance25Page.markdownSha256,
			note: `descriptor: ${seedance25Page.model} (${seedance25Page.accessed})`,
		},
		...toapisDescriptorPages.map(
			(page): WatchedPage => ({
				kind: "toapis-descriptor",
				url: `${page.url}.md`,
				sha256: page.markdownSha256,
				note: `descriptor: ${page.models.join(", ")}`,
				...(page.status && {
					status: {
						names: page.status.names.map(({ line }) => line),
						links: page.status.links.map(({ line }) => line),
					},
				}),
			}),
		),
	];
	return [...toapis, ...inventoryPages(toapis)];
}

/** One G11a inventory pin: a page digest, or a redirect. */
type InventoryPin = {
	readonly model: string;
	readonly source: string;
	readonly sha256?: string;
	readonly redirect?: Redirect;
};

/**
 * Each G11a inventory page on the docs host that no other entry watches, at its pinned digest, and
 * a redirected page as its pinned status and `Location`. A model guide on `toapis.com` embeds its
 * fetch time, so no digest of it survives a second fetch, and it is not watched.
 */
function inventoryPages(watched: readonly WatchedPage[]): WatchedPage[] {
	const pages = new Map<string, WatchedPage & { models: string[] }>();
	for (const entry of videoInventory.text as readonly InventoryPin[]) {
		const url = `${entry.source}.md`;
		if (new URL(url).host !== "docs.toapis.com" || watched.some((page) => page.url === url))
			continue;
		const digest = entry.redirect ? sha256(redirectText(entry.redirect)) : entry.sha256;
		if (!digest) throw new Error(`The ToAPIs video inventory pins ${url} without a digest.`);
		const known = pages.get(url);
		if (known && known.sha256 !== digest)
			throw new Error(`The ToAPIs video inventory pins ${url} at two digests.`);
		const models = [...(known?.models ?? []), entry.model];
		pages.set(url, {
			kind: "toapis-guide",
			url,
			sha256: digest,
			models,
			note: `G11a inventory: ${models.join(", ")}`,
			...(entry.redirect && { redirect: entry.redirect }),
		});
	}
	return [...pages.values()].map(({ models: _, ...page }) => page);
}

export function klingGuideFindings(
	{ model, records }: NonNullable<WatchedPage["klingEvidence"]>,
	{ page, source, text, digest }: PageComparison,
) {
	const findings: Finding[] = [];
	const reviewed = klingGuideSources[model];
	if (page.url !== reviewed.url || page.sha256 !== reviewed.sha256)
		findings.push({
			source,
			change: "unprojectable",
			subject: page.url,
			detail: `watched Kling guide differs from the reviewed pin for ${model}`,
		});
	const markdown = digest === reviewed.sha256 ? text : undefined;
	for (const problem of klingEvidenceSetProblems(records, { model, markdown }))
		findings.push({ source, subject: page.url, ...problem });
	return findings;
}

// A descriptor's status route must still read as recorded, even at an unchanged hash (G10a).
export function statusProblem(recorded: NonNullable<WatchedPage["status"]>, text: string) {
	const found = statusRoute(text);
	const lines = (status: { names: readonly number[]; links: readonly number[] }) =>
		`names lines ${status.names.join(", ") || "none"}, links lines ${status.links.join(", ") || "none"}`;
	const read = {
		names: found.names.map(({ line }) => line),
		links: found.links.map(({ line }) => line),
	};
	return lines(read) === lines(recorded)
		? null
		: `status route: ${lines(read)}; recorded ${lines(recorded)}`;
}
