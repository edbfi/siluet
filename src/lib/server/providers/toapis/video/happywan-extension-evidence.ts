import ledger from "../../../../../../docs/media-catalog.v1.json";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import {
	happyWanExtensionPrompt,
	happyWanExtensionSource,
} from "../../../../shared/video-studio/happywan-extension";
import { errorGuide } from "../error-guide";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";

// M8 HappyWan one-way extension. Keep these review pins independent of the
// watched sources. The text inventory supplies only the model's page identity.
const reference = "https://docs.toapis.com/docs/en/api-reference";
const generation = `${reference}/videos/happywan/generation`;
const page = "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56";
const catalog = "4e4aae7dec26420bdaef350f9c51c6ac614717cca9c3b028a184473da3b3f3b9";
const statusGuide = "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63";
const errors = "73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a";

export function toapisExtensionEvidence(model: string) {
	if (model !== "happywan" && model !== "happywan-prime") return null;
	if (!Array.isArray(inventory.text)) return null;
	const entries = inventory.text.filter((entry) => entry?.model === model);
	const guide = entries[0];
	const models = sources.pages?.catalog;
	const snapshot = ledger.providers?.toapis?.sources?.snapshot;
	if (
		entries.length !== 1 ||
		guide?.disposition !== "covered" ||
		guide.source !== generation ||
		guide.redirect !== undefined ||
		guide.sha256 !== page ||
		guide.accessed !== "2026-12-18" ||
		snapshot !== `${reference}/models` ||
		models?.sha256 !== catalog ||
		models.accessed !== "2026-12-18" ||
		videoStatusGuide?.url !== `${reference}/tasks/video-status.md` ||
		videoStatusGuide.sha256 !== statusGuide ||
		videoStatusGuide.accessed !== "2026-12-09" ||
		errorGuide?.url !== `${reference}/errors.md` ||
		errorGuide.sha256 !== errors ||
		errorGuide.accessed !== "2026-12-14"
	)
		return null;

	const key = {
		provider: "toapis",
		model,
		route: "POST /v1/videos/generations",
		operation: "video-extension",
	} as const;
	const note = { key, reviewed: "2026-12-18", page, statusGuide } as const;
	return {
		key,
		sources: {
			catalog: {
				url: `${snapshot}.md`,
				sha256: catalog,
				accessed: models.accessed,
				line: model === "happywan" ? 197 : 198,
			},
			generation: {
				url: `${generation}.md`,
				sha256: page,
				accessed: guide.accessed,
				lines: "5, 15–138, 153–252, 347–376",
				// Only the omitted image fields below use the intervening sections.
				omittedImageLines: [147, 151],
			},
			status: {
				url: videoStatusGuide.url,
				sha256: statusGuide,
				accessed: videoStatusGuide.accessed,
				lines: "5, 22, 51–53, 337–413, 442–475, 501, 557–566",
			},
			errors: {
				url: errorGuide.url,
				sha256: errors,
				accessed: errorGuide.accessed,
				lines: [59, 124],
			},
		},
		qualification: {
			representative: { ...key, model: "happywan" },
			role: model === "happywan" ? "representative" : "mechanical",
			status: "pending",
			individuallyTested: false,
		},
		access: { origin: "https://api.toapis.com", requiresExactVideoListing: true },
		fixed: {
			model,
			reference_task_type: "extend",
			ratio: "adaptive",
			output_format: "mp4",
			return_last_frame: false,
			disable_nsfw: false,
		},
		container: {
			line: 132,
			quote:
				'Output video container format: `mp4` (default) or `mov` (`resolution="4K"` supports `mp4` only).',
		},
		prompt: {
			type: "string",
			required: true,
			...happyWanExtensionPrompt,
			mayTruncate: true,
			quote: "Up to `25000` characters (excess characters are truncated).",
		},
		duration: {
			type: "integer",
			min: 2,
			max: 45,
			initial: 5,
			meaning: "returned clip",
			held: [-1],
			smart: {
				lines: [17, 30, [77, 82], [347, 362]],
				example: { model: "happywan", direction: "after", output_format: "mov" },
				preauthorizationSeconds: 45,
				settlement: "actual input and output seconds",
				verification: "pending",
			},
			quote: "Output video duration in seconds: integer in `[2, 45]`",
			oneWay: "`duration` specifies the extended clip length",
		},
		resolution: {
			type: "string",
			values: ["480p", "720p", "1080p"],
			initial: "1080p",
			quote: "Output resolution tier (case-insensitive, default 24 fps)",
		},
		audio: {
			type: "boolean",
			initial: true,
			quote: "Whether the output video includes synchronized audio",
		},
		watermark: { type: "boolean", initial: false, quote: "Whether to add a watermark." },
		d4: {
			state: "declared",
			accountRegion: true,
			disableNsfwDefault: true,
			quote: "subject to account and regional eligibility",
		},
		ratioNote: {
			...note,
			lines: [69, 90, 94, 210],
			required: "adaptive",
			pixels: null,
			quote: 'requires `ratio="adaptive"`',
		},
		mediaNote: {
			...note,
			lines: [69, 155, 157, 158, 160, 210],
			wire: "video_with_roles",
			type: "object[]",
			role: "reference_video",
			...happyWanExtensionSource,
			quote: "Accepts `reference_video` only",
		},
		omitted: {
			video_operation: {
				type: "string",
				reason: "alias",
				values: ["generate", "edit", "extend"],
				line: 71,
				quote: "Also accepts the unified platform field `video_operation`",
			},
			aspect_ratio: {
				type: "string",
				reason: "alias",
				line: 88,
				default: "adaptive",
				quote: "alias `aspect_ratio` is also accepted",
			},
			dynamic_range: {
				type: "string",
				reason: "held",
				default: "sdr",
				line: 113,
				quote: "`sdr` (default): Standard dynamic range",
			},
			generate_audio: {
				type: "boolean",
				reason: "alias",
				line: 120,
				default: true,
				quote: "alias `generate_audio` accepted",
			},
			video_list: {
				type: "object[]",
				reason: "alias",
				line: 155,
				maxItems: 10,
				quote: "also compatible with `video_list`",
			},
			image_with_roles: {
				type: "object[]",
				reason: "other media",
				line: 147,
				maxItems: 50,
				quote: "Up to 50 `reference_image` items",
			},
			reference_images: {
				type: "string[]",
				reason: "other media",
				line: 151,
				maxItems: 50,
				quote: "Up to `50` images",
			},
			audio_with_roles: {
				type: "object[]",
				reason: "other media",
				line: 164,
				maxItems: 10,
				quote: "Up to `10` clips",
			},
			metadata: { type: "object", reason: "held", line: 173, quote: "Optional extension object." },
			"metadata.media": {
				type: "object[]",
				reason: "held",
				line: 173,
				quote: "pass `metadata.media` as an ordered array",
			},
			client_business_id: {
				type: "string",
				reason: "no documented lookup route",
				line: 177,
				quote: "Caller-supplied business ID",
			},
			callback_url: {
				type: "string",
				reason: "callback",
				line: 181,
				quote: "ToAPIs task completion webhook URL.",
			},
			trace_id: {
				type: "string",
				reason: "trace",
				line: 185,
				quote: "Optional caller-defined trace ID for reconciliation.",
			},
		},
		held: {
			reference_task_type: "auto",
			output_format: "mov",
			return_last_frame: true,
			direction: "both",
			// Lines 92–114. Extension always requires Adaptive, excluding UHD and DCI.
			...(model === "happywan-prime" && { resolution: "4K", dynamic_range: "hdr" }),
		},
		// No count field or multi-clip promise. JPEG export is off. Status 397
		// describes an array and 501 reads item zero without stating a maximum.
		countNote: {
			...note,
			rule: 1,
			statusLines: [397, 501],
			stated: false,
			requiredRawItems: 1,
			warning: "Multiple clips may be charged with none saved.",
		},
		// Generation 177 suggests business-ID lookup. Status 5, 22, 51–53
		// document only task IDs. Errors 124 concerns a different identifier.
		recoveryNote: {
			...note,
			rule: 2,
			generationLines: [24, 177, 228, 236, 240],
			statusLines: [5, 22, 51, 53],
			object: "generation.task",
			exactModel: true,
			requireMatchingStatus: true,
			id: "required",
			task_id: "must agree if present",
			lookup: "acknowledged task ID only",
			route: "GET /v1/videos/generations/{task_id}",
			onUncertain: "no reads or resubmission",
			warning: "A lost or unexpected reply can leave a charge untraceable.",
		},
		rejection: { http: 400, taskFree: true, code: "invalid_private_assets" },
		result: {
			type: "video",
			url: "result.data[0].url",
			fallback: false,
			format: "mp4 if present and non-null",
		},
		save: { seconds: 45, basis: "provider" },
	} as const;
}
