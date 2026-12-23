import ledger from "../../../../docs/media-catalog.v1.json";
import { errorGuide } from "../../../../src/lib/server/providers/toapis/error-guide";
import {
	seedancePricingGuide,
	videoUploadGuide,
} from "../../../../src/lib/server/providers/toapis/flash-edit";
import {
	assertKlingInventoryPins,
	klingGuideSources,
	klingOperationEvidence,
} from "../../../../src/lib/server/providers/toapis/kling-operation-evidence";
import { extensionFramingGuide } from "../../../../src/lib/server/providers/toapis/video/extension-evidence";
import videoInventory from "../../../../src/lib/server/providers/toapis/video-rows-inventory.json";
import { videoStatusGuide } from "../../../../src/lib/server/providers/toapis/video-status-guide";
import { toapisDescriptorPages } from "../../../../src/lib/shared/media-catalog/toapis/descriptors";
import { seedance25Page } from "../../../../src/lib/shared/media-catalog/toapis/seedance-2-5";
import { seedream40Page } from "../../../../src/lib/shared/media-catalog/toapis/seedream-4.0";
import { seedream45Page } from "../../../../src/lib/shared/media-catalog/toapis/seedream-4.5";
import { type Redirect, redirectText, type WatchedPage } from "../../drift/sources";
import { sha256 } from "../../project";
import toapisPages from "../../sources/toapis-pages.json";
import { toapisDocsHost } from "./page-paths";

export function toapisWatchedPages() {
	assertKlingInventoryPins();
	// The ledger's ToAPIs model list and public catalog and the docs index, as Markdown, at their
	// recorded digests, then each descriptor's page at the digest it binds.
	const { sources, lifecycleMarkdownPins } = ledger.providers.toapis;
	const { keyList, snapshot, upload, imageStatus } = sources;
	const museRedirect = {
		status: 308,
		location: "/docs/en/api-reference/images/muse-image-2/generation.md",
	};
	const seedreamRedirect = {
		status: 308,
		location: "/docs/en/api-reference/images/seedream-5.0/generation.md",
	};
	const { modelList, catalog, index, llms } = toapisPages.pages;
	const toapis: WatchedPage[] = [
		{ ...modelList, kind: "toapis-model-list", url: `${keyList}.md` },
		{ ...catalog, kind: "toapis-catalog", url: `${snapshot}.md` },
		{ ...index, kind: "toapis-index" },
		{ ...llms, kind: "toapis-index" },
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
			note: "Seedance 2 Mini inputs, Standard and Fast frame roles, and 4–15 second output",
		},
		{
			kind: "toapis-guide",
			url: videoStatusGuide.url,
			sha256: videoStatusGuide.sha256,
			note: "video task envelope, status and result URLs, and the count notes' one-output reading",
		},
		{
			kind: "toapis-guide",
			url: errorGuide.url,
			sha256: errorGuide.sha256,
			note: "HappyWan references, MAGI-2, HappyHorse reference, MiniMax H3 and legacy Kling frame request refusals",
		},
		{
			kind: "toapis-guide",
			url: seedancePricingGuide.url,
			sha256: seedancePricingGuide.sha256,
			note: "Seedance estimated deposit and actual token settlement",
		},
		{
			kind: "toapis-guide",
			url: videoUploadGuide.url,
			sha256: videoUploadGuide.sha256,
			note: "G11d Flash measured edit source upload and receipt",
		},
		// M8a signs the entire Markdown even where another mode checks selected quotes.
		{
			kind: "toapis-guide",
			...extensionFramingGuide,
			note: "Seedance 2.5 and Flash measured extensions, Flash text Smart duration and Adaptive framing",
		},
		// 2026-12-21, lines 145–149 and 186. Only the local limit draws on Kling.
		{
			kind: "evidence-source",
			url: "https://kling.ai/document-api/api/video/3-0-omni/video-omni/create-omni-video.md",
			sha256: "8d31cf2f06a96c24971bdfe082fa0e0eec6545f779adc61eb7c81f78bc5ab928",
			note: "Siluet’s seven-image limit for Kling v3 Omni references on ToAPIs",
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
		{
			kind: "toapis-guide",
			url: `${sources["dashscope-synthesis"]}.md`,
			sha256: "fa17432b1fa3ddd653fb0e15c12ddae2d81f2129f5d25337c5aa992b06f5a882",
			note: "DashScope synthesis on both HappyWan and Wan 3.0 editions",
		},
		{
			kind: "toapis-guide",
			url: `${sources["dashscope-task"]}.md`,
			sha256: "b95d1fa1cd589298bf190f6cd5f1684aa3c45911ee4c62f1e66fd39b396dde5e",
			note: "DashScope task states, billing and result",
		},
		{
			kind: "toapis-guide",
			url: `${sources["mj:upscale"]}.md`,
			sha256: "17e956e1af12057c68f5beb6047517d63f8dce06fef75baaad2d7c13017331f4",
			note: "Midjourney tile selection and HD upscale",
		},
		{
			kind: "toapis-guide",
			url: `${sources["mj:video"]}.md`,
			sha256: "de59803b7e3f6c75073fa564b0d6dd6aaa3f75d308cfbd14f8615593868617ba",
			note: "Midjourney standalone frames and parent tasks",
		},
		{
			kind: "toapis-guide",
			url: `${sources["mj:remix-strong"]}.md`,
			sha256: "07e130000a0680f896e336dc8b3f3e00b31e7c0cb4016c6afea6c58e70fa123c",
			note: "Midjourney strong and subtle remix",
		},
		{
			kind: "toapis-guide",
			url: `${sources["muse-image"]}.md`,
			sha256: sha256(redirectText(museRedirect)),
			redirect: museRedirect,
			note: "Muse Image availability",
		},
		...[seedream40Page, seedream45Page].map(
			(page): WatchedPage => ({
				kind: "toapis-guide",
				url: `${page.url}.md`,
				sha256: sha256(redirectText(seedreamRedirect)),
				redirect: seedreamRedirect,
				note: `${page.models[0]} availability`,
			}),
		),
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
		if (new URL(url).host !== toapisDocsHost || watched.some((page) => page.url === url)) continue;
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
