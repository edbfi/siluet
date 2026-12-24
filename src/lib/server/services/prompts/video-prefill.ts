import { isExtMixed, isExtReference } from "#lib/shared/media-catalog/seedance-ext.ts";
import { isFlashFrame } from "../../../shared/media-catalog/flash-frames";
import { isGeminiOmniFrame } from "../../../shared/media-catalog/gemini-omni";
import { isHailuoFrame, isHailuoText } from "../../../shared/media-catalog/hailuo";
import { isHappyHorseFrame, isHappyHorseReference } from "../../../shared/media-catalog/happyhorse";
import { isToapisHappyWanReference } from "../../../shared/media-catalog/happywan-reference";
import {
	isKlingNegativePrompt,
	isLegacyKlingFrame,
} from "../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../shared/media-catalog/magi";
import { type QueueKey, sameQueueKey } from "../../../shared/media-catalog/queue-row";
import {
	flashEditOperation,
	releasedVideoOperations,
	seedanceOperation,
} from "../../../shared/media-catalog/registry";
import { isSeedance2Frame } from "../../../shared/media-catalog/seedance-2-frames";
import { isGrokFrame, isGrokReference } from "../../../shared/media-catalog/toapis-grok-frames";
import {
	isKlingOmniFrame,
	isKlingOmniReference,
} from "../../../shared/media-catalog/toapis-kling-omni";
import { isKling4Reference, isKlingFlashFrame } from "../../../shared/media-catalog/toapis-kling4";
import {
	geminiOmni11TextKey,
	geminiOmniTextKey,
} from "../../../shared/media-catalog/toapis-video-rows";
import { isWan26Generation } from "../../../shared/media-catalog/toapis-wan26";
import {
	type VideoComposerRow,
	videoComposerRows,
} from "../../../shared/media-catalog/video-queue";
import { isViduModel } from "../../../shared/media-catalog/vidu-frames";
import { offersCell } from "../../../shared/video-studio/cells";
import {
	chooseVideoOption,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { happyWanPairKey, offerLastFrame } from "../../../shared/video-studio/happywan-pair";
import {
	seedanceDuration,
	seedanceResolutions,
	seedanceSeed,
	videoDefaults,
	videoRatios,
} from "../../../shared/video-studio/seedance";
import { extensionDuration } from "../../../shared/video-studio/seedance-extension";
import { textFrameModel } from "../../providers/poyo/text-frame-qualification";
import {
	extensionCountNote,
	extensionEvidence,
} from "../../providers/toapis/video/extension-evidence";
import { usesH3Evidence } from "../../providers/toapis/video/minimax-h3";
import { isDerivedSeedanceText } from "../../providers/toapis/video/seedance-2-text";
import { seedance25TextEvidence } from "../../providers/toapis/video/seedance-25-text";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import { localExtensionQualified } from "../file-edit/mp4-qualification";
import {
	modelRetired,
	prefillMessage,
	restoreOptions,
	sameModel,
	unavailableModelMessage,
} from "./restore-options";
import type { PromptDraft } from "./snapshot";

// Only these operations require a fresh Queue row before restoring saved options.
function videoHoldMessage(key: QueueKey) {
	if (isWan26Generation(key))
		return `Wan 2.6 ${key.operation === "text-to-video" ? "text" : "image"} requests are on hold. Your prompt is filled in.`;
	if (isExtReference(key))
		return "Seedance Ext image references are on hold. Your prompt is filled in.";
	if (isExtMixed(key))
		return "Seedance 2.5 Ext requests with videos or audio are on hold. Your prompt is filled in.";
	if (isKlingOmniReference(key))
		return "Kling v3 Omni image references are on hold. Your prompt is filled in.";
	if (isKling4Reference(key))
		return `Kling 4.0${key.model === "kling-4.0-flash" ? " Flash" : ""} image references are on hold. Your prompt is filled in.`;
	if (isGrokReference(key))
		return "Grok image reference requests are on hold. Your prompt is filled in.";
	if (isGrokFrame(key)) return "Grok frame requests are on hold. Your prompt is filled in.";
	if (isGeminiOmniFrame(key))
		return "Gemini Omni image requests are on hold. Your prompt is filled in.";
	if (isHailuoFrame(key) || isHailuoText(key))
		return "Hailuo requests for this mode are on hold. Your prompt is filled in.";
	if (isDerivedSeedanceText(key))
		return "Seedance text requests are on hold. Your prompt is filled in.";
	if (isSeedance2Frame(key))
		return "Seedance 2 frame requests are on hold. Your prompt is filled in.";
	if (isFlashFrame(key))
		return "Seedance 2.5 Flash frame requests are on hold. Your prompt is filled in.";
	if (isHappyHorseFrame(key))
		return "HappyHorse 1.1 starting frames are on hold. Your prompt is filled in.";
	if (isHappyHorseReference(key))
		return "HappyHorse 1.1 image references are on hold. Your prompt is filled in.";
	if (usesH3Evidence(key))
		return "MiniMax H3 requests for this mode are on hold. Your prompt is filled in.";
	if (key.operation === "text-to-video" && isKlingNegativePrompt(key))
		return "Kling text requests are on hold. Your prompt is filled in.";
	if (isKlingOmniFrame(key) || isKlingFlashFrame(key) || isLegacyKlingFrame(key))
		return "Kling frame requests are on hold. Your prompt is filled in.";
	if (key.provider === "toapis" && isViduModel(key.model))
		return "Vidu Q3 requests for this mode are on hold. Your prompt is filled in.";
	if (isToapisHappyWanReference(key))
		return "HappyWan references are on hold. Your prompt is filled in.";
	if (sameQueueKey(key, geminiOmniTextKey) || sameQueueKey(key, geminiOmni11TextKey))
		return "Gemini Omni text requests for this model are on hold. Your prompt is filled in.";
	if (isMagiKey(key)) return modelRetired;
}

export function videoPrefill(
	saved: PromptDraft,
	prompt: string,
	flashEditAvailable = false,
	evidenceFor: typeof extensionEvidence | undefined = localExtensionQualified
		? extensionEvidence
		: undefined,
	offlinePair = false,
) {
	if (
		saved.operation === "video-extension" &&
		saved.provider === "toapis" &&
		(saved.model === "seedance-2-5" || saved.model === "seedance-2-5-flash") &&
		evidenceFor &&
		extensionCountNote(saved.model, evidenceFor(saved.model))
	) {
		const { options } = saved;
		const resolution = seedanceResolutions.find(
			(value) =>
				typeof options.resolution === "string" && value === options.resolution.toLowerCase(),
		);
		const audio = typeof options.generate_audio === "boolean" ? options.generate_audio : undefined;
		const watermark = typeof options.watermark === "boolean" ? options.watermark : undefined;
		// The saved total is a preference until the new source has been measured.
		const duration = extensionDuration(options.duration) ? options.duration : undefined;
		const seed = seedanceSeed(options.seed) ? options.seed : undefined;
		const changed =
			options.tools !== undefined ||
			!resolution ||
			audio === undefined ||
			watermark === undefined ||
			duration === undefined ||
			(options.seed !== undefined && seed === undefined);
		return {
			model: { ...seedanceOperation.key, model: saved.model, operation: saved.operation } as const,
			draft: {
				...videoDefaults,
				prompt,
				resolution: resolution ?? videoDefaults.resolution,
				generate_audio: audio ?? videoDefaults.generate_audio,
			},
			extension: {
				watermark: watermark ?? false,
				...(duration !== undefined && { duration }),
				...(seed !== undefined && { seed }),
			},
			message: prefillMessage(changed, true),
		};
	}
	const matches = sameModel(saved);
	const lastFrame = saved.options.return_last_frame === true && matches({ key: happyWanPairKey });
	if (lastFrame && (!offlinePair || !toapisVideoQueueRowFor(happyWanPairKey))) {
		return {
			draft: { ...videoDefaults, prompt },
			message:
				"HappyWan requests that include a JPEG of the last frame are on hold. Your prompt is filled in.",
		};
	}
	const shipped =
		flashEditAvailable && matches(flashEditOperation)
			? flashEditOperation
			: releasedVideoOperations.find(matches);
	if (shipped) {
		const { options } = saved;
		const descriptor = "descriptor" in shipped ? shipped.descriptor : null;
		const generation = !descriptor && shipped.mode !== "edit";
		const tools =
			shipped === seedanceOperation && options.tools === "web_search" && seedance25TextEvidence()
				? options.tools
				: undefined;
		const seed = generation && seedanceSeed(options.seed) ? options.seed : undefined;
		const watermark =
			generation && typeof options.watermark === "boolean" ? options.watermark : undefined;
		const media = "roles" in shipped && shipped.roles.length > 0;
		const defaults = { ...videoDefaults, ...descriptor?.defaults, prompt };
		const draft = { ...defaults };
		const resolution = (descriptor?.fields.resolution.values ?? seedanceResolutions).find(
			(value) => value === options.resolution,
		);
		if (resolution) draft.resolution = resolution;
		const duration = options.duration;
		const validDuration =
			typeof duration === "number" &&
			Number.isInteger(duration) &&
			duration >= (descriptor?.fields.duration.min ?? seedanceDuration.minimum) &&
			duration <= (descriptor?.fields.duration.max ?? seedanceDuration.maximum);
		if (shipped.mode !== "edit" && validDuration) draft.duration = duration;
		const ratio = (descriptor?.fields.aspect_ratio.values ?? videoRatios).find(
			(value) => value === options.aspect_ratio,
		);
		if (!media && ratio && offersCell(descriptor?.cells, { ...draft, aspect_ratio: ratio }))
			draft.aspect_ratio = ratio;
		if (!offersCell(descriptor?.cells, draft)) draft.resolution = defaults.resolution;
		if (!descriptor && typeof options.generate_audio === "boolean")
			draft.generate_audio = options.generate_audio;
		return {
			model: shipped.key,
			...(generation &&
				(seed !== undefined || watermark !== undefined || tools !== undefined) && {
					generation: { seed, watermark, ...(tools && { tools }) },
				}),
			draft,
			message: prefillMessage(
				options.tools !== tools ||
					(generation && (options.seed !== seed || options.watermark !== watermark)) ||
					(options.resolution !== undefined && options.resolution !== draft.resolution) ||
					(!media &&
						options.aspect_ratio !== undefined &&
						options.aspect_ratio !== draft.aspect_ratio) ||
					(shipped.mode !== "edit" && duration !== undefined && duration !== draft.duration) ||
					(!descriptor &&
						options.generate_audio !== undefined &&
						options.generate_audio !== draft.generate_audio),
				media,
			),
		};
	}
	const matched = videoComposerRows.find(matches);
	const row = matched && lastFrame ? offerLastFrame(matched) : matched;
	const hold = row && videoHoldMessage(row.key);
	if (row && (hold === undefined || toapisVideoQueueRowFor(row.key))) {
		const { options, changed } = restoreVideoOptions(row, saved, prompt);
		const model =
			releasedVideoOperations.find(
				({ key }) => key.provider === row.key.provider && key.model === row.key.model,
			)?.key ?? seedanceOperation.key;
		return {
			model,
			derived: row.key,
			draft: { ...videoDefaults, prompt },
			options,
			message: prefillMessage(changed, !!(row.frames || row.references)),
		};
	}
	return {
		draft: { ...videoDefaults, prompt },
		message: hold ?? unavailableModelMessage(saved),
	};
}

export function restoreVideoOptions(row: VideoComposerRow, saved: PromptDraft, prompt: string) {
	const request = createDerivedVideoDraft(row, prompt);
	// The generic switch fallback can move tiers to preserve a ratio. Standard Auto is
	// only a saved choice when this exact tier still offers it.
	const { aspect_ratio, ...other } = saved.options;
	const dropAuto =
		textFrameModel(row.key) === "seedance-2" &&
		aspect_ratio === "auto" &&
		!row.cells?.offered.some(
			(cell) => cell.aspect_ratio === "auto" && cell.resolution === other.resolution,
		);
	return restoreOptions(
		row.fields,
		request.options,
		dropAuto ? { ...saved, options: other } : saved,
		(options) => {
			const checked = validateDerivedVideoDraft(row, { ...request, options });
			return checked.ok ? {} : checked.errors;
		},
		(options, wire, value) => chooseVideoOption(row, options, wire, value).options,
	);
}
