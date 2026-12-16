import { happyWanStatusCurrent } from "../../../../src/lib/server/providers/poyo/catalog/video/happywan";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { happyWanInputs } from "../../../../src/lib/shared/media-catalog/poyo-happywan";
import {
	happyWanExtensionPrompt,
	happyWanExtensionSource,
} from "../../../../src/lib/shared/video-studio/happywan-extension";
import { sha256 } from "../../project";
import catalog from "../../sources/poyo-ecfa180.json";
import record from "../../sources/sources.json";
import { happyWanEvidence } from "./happywan";
import { pinned, type RowSources } from "./row-sources";

// SPEC-video-extension.md, HappyWan one-way extension. Pin the source bundle
// independently of generation. Verified against the catalog and OpenAPI inputs,
// the full manual and model page, unified status and reviewed maker sections.
const bundle = "80c9edb5e39418b5ff7607d15829c331b8633278554cc1a6694949182419ca39";
export function poyoExtensionEvidence(model: string, sources: RowSources = pinned) {
	if (model !== "happywan" && model !== "happywan-prime") return null;
	const { manual, status, modelPage, openapi } = happyWanEvidence;
	const entries = catalog.entries.filter((row) => row.model_id === model);
	const api = sources.models[model];
	if (
		!happyWanStatusCurrent() ||
		!record.catalog ||
		!record.openapi ||
		sha256(
			canonicalJson({
				...happyWanEvidence,
				inputs: happyWanInputs,
				revision: catalog.revision,
				upstream: record.catalog.upstream,
				index: record.openapi.index,
				publishedAt: record.catalog.publishedAt,
				openapiDate: record.openapi.date,
			}),
		) !== bundle ||
		record.catalog.upstreamSha256 !== happyWanEvidence.catalog ||
		catalog.revision !== record.catalog.revision ||
		entries.length !== 1 ||
		!entries[0].input_schema ||
		sha256(canonicalJson(entries[0].input_schema)) !== happyWanInputs.catalog ||
		!api ||
		api.spec !== new URL(openapi.url).pathname ||
		api.input !== happyWanInputs.rest ||
		sources.manifest?.[api.spec] !== openapi.sha256 ||
		!sources.schemas[api.input] ||
		sha256(canonicalJson(sources.schemas[api.input])) !== happyWanInputs.rest ||
		[manual, status, modelPage].some((pin) => sources.pages?.[pin.url]?.sha256 !== pin.sha256)
	)
		return null;
	const key = {
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "video-extension",
	} as const;
	const note = { key, reviewed: "2026-12-15", page: manual.sha256, statusGuide: status.sha256 };
	return {
		key,
		sources: {
			catalog: {
				url: record.catalog.upstream,
				publishedAt: record.catalog.publishedAt,
				revision: catalog.revision,
				sha256: happyWanEvidence.catalog,
			},
			openapi: { ...openapi, index: record.openapi.index, date: record.openapi.date },
			manual,
			status,
			modelPage,
			inputs: happyWanInputs,
			bundle,
		},
		qualification: {
			representative: { ...key, model: "happywan" },
			role: model === "happywan" ? "representative" : "mechanical",
			status: "pending",
			individuallyTested: false,
		},
		// Both schemas are closed and omit enable_safety_checker.
		access: { requiresVerifiedBalance: true, model: "unverified" },
		d4: { d4: "closed-absent", closedBy: "both" },
		fixed: {
			reference_task_type: "extend",
			aspect_ratio: "adaptive",
			output_format: "mp4",
			return_last_frame: false,
		},
		prompt: happyWanExtensionPrompt,
		duration: { min: 2, max: 45, initial: 5, meaning: "returned clip", editOnly: -1 },
		resolution: { values: ["480p", "720p", "1080p"], initial: "1080p", pixels: null },
		generate_audio: { type: "boolean", initial: true },
		mediaNote: {
			...note,
			wire: "reference_video_urls",
			...happyWanExtensionSource,
		},
		omittedTopLevel: ["callback_url"],
		omitted: ["image_urls", "last_frame_url", "reference_image_urls", "reference_audio_urls"],
		countNote: {
			...note,
			lines: [61, 70],
			quote: "A finished task returns one 24 fps video file",
			requiredRawItems: 1,
		},
		recoveryNote: {
			...note,
			acknowledgement: {
				httpSuccess: true,
				code: 200,
				required: "valid data.task_id",
				accepted: ["ID only", "ID with status and created_time"],
				conflictingErrors: false,
			},
			warning: "A lost or unexpected reply can leave a charge untraceable.",
			lookup: "acknowledged task ID only",
			route: "GET /api/generate/status/{task_id}",
			onUncertain: "no reads or resubmission",
		},
		result: { files: "data.files", file_type: "video", url: "usable file_url", format: "mp4" },
		save: { seconds: 45, basis: "provider" },
	} as const;
}
