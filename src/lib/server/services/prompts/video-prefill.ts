import { isFlashFrame } from "../../../shared/media-catalog/flash-frames";
import { isGeminiOmniFrame } from "../../../shared/media-catalog/gemini-omni";
import { isHailuoFrame, isHailuoText } from "../../../shared/media-catalog/hailuo";
import { isHappyHorseFrame, isHappyHorseReference } from "../../../shared/media-catalog/happyhorse";
import { isToapisHappyWanReference } from "../../../shared/media-catalog/happywan-reference";
import { isLegacyKlingFrame } from "../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../shared/media-catalog/magi";
import { isMuseKey } from "../../../shared/media-catalog/muse";
import { sameQueueKey } from "../../../shared/media-catalog/queue-row";
import {
	flashEditOperation,
	releasedVideoOperations,
	seedanceOperation,
} from "../../../shared/media-catalog/registry";
import { isSeedance2Frame } from "../../../shared/media-catalog/seedance-2-frames";
import { isGrokFrame } from "../../../shared/media-catalog/toapis-grok-frames";
import {
	geminiOmni11TextKey,
	geminiOmniTextKey,
} from "../../../shared/media-catalog/toapis-video-rows";
import { videoComposerRows } from "../../../shared/media-catalog/video-queue";
import { isViduModel } from "../../../shared/media-catalog/vidu-frames";
import { offersCell } from "../../../shared/video-studio/cells";
import {
	chooseVideoOption,
	createDerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import {
	seedanceDuration,
	seedanceResolutions,
	seedanceSeed,
	videoDefaults,
	videoRatios,
} from "../../../shared/video-studio/seedance";
import { extensionDuration } from "../../../shared/video-studio/seedance-extension";
import {
	extensionCountNote,
	extensionEvidence,
} from "../../providers/toapis/video/extension-evidence";
import { usesH3Evidence } from "../../providers/toapis/video/minimax-h3";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import { localExtensionQualified } from "../file-edit/mp4-qualification";
import { modelRetired, prefillMessage, restoreOptions, sameModel } from "./restore-options";
import type { PromptDraft } from "./snapshot";

export function videoPrefill(
	saved: PromptDraft,
	prompt: string,
	flashEditAvailable = false,
	evidenceFor: typeof extensionEvidence | undefined = localExtensionQualified
		? extensionEvidence
		: undefined,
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
	const shipped =
		flashEditAvailable && matches(flashEditOperation)
			? flashEditOperation
			: releasedVideoOperations.find(matches);
	if (shipped) {
		const { options } = saved;
		const descriptor = "descriptor" in shipped ? shipped.descriptor : null;
		const generation = !descriptor && shipped.mode !== "edit";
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
				(seed !== undefined || watermark !== undefined) && { generation: { seed, watermark } }),
			draft,
			message: prefillMessage(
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
	const row = videoComposerRows.find(matches);
	const gemini =
		row && (sameQueueKey(row.key, geminiOmniTextKey) || sameQueueKey(row.key, geminiOmni11TextKey));
	const vidu = row?.key.provider === "toapis" && isViduModel(row.key.model);
	if (
		row &&
		(!(
			isGrokFrame(row.key) ||
			isHailuoFrame(row.key) ||
			isHailuoText(row.key) ||
			isSeedance2Frame(row.key) ||
			isFlashFrame(row.key) ||
			usesH3Evidence(row.key) ||
			isLegacyKlingFrame(row.key) ||
			gemini ||
			isGeminiOmniFrame(row.key) ||
			vidu ||
			isMuseKey(row.key) ||
			isMagiKey(row.key) ||
			isHappyHorseFrame(row.key) ||
			isHappyHorseReference(row.key) ||
			isToapisHappyWanReference(row.key)
		) ||
			toapisVideoQueueRowFor(row.key))
	) {
		const request = createDerivedVideoDraft(row, prompt);
		const { options, changed } = restoreOptions(
			row.fields,
			request.options,
			saved,
			(options) => {
				const checked = validateDerivedVideoDraft(row, { ...request, options });
				return checked.ok ? {} : checked.errors;
			},
			(options, wire, value) => chooseVideoOption(row, options, wire, value).options,
		);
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
		message:
			row && isGrokFrame(row.key)
				? "Grok frame requests are on hold. Your prompt is filled in."
				: row && isGeminiOmniFrame(row.key)
					? "Gemini Omni image requests are on hold. Your prompt is filled in."
					: row && (isHailuoFrame(row.key) || isHailuoText(row.key))
						? "Hailuo requests for this mode are on hold. Your prompt is filled in."
						: row && isSeedance2Frame(row.key)
							? "Seedance 2 frame requests are on hold. Your prompt is filled in."
							: row && isFlashFrame(row.key)
								? "Seedance 2.5 Flash frame requests are on hold. Your prompt is filled in."
								: row && isHappyHorseFrame(row.key)
									? "HappyHorse 1.1 starting frames are on hold. Your prompt is filled in."
									: row && isHappyHorseReference(row.key)
										? "HappyHorse 1.1 image references are on hold. Your prompt is filled in."
										: row && usesH3Evidence(row.key)
											? "MiniMax H3 requests for this mode are on hold. Your prompt is filled in."
											: row && isLegacyKlingFrame(row.key)
												? "Kling frame requests are on hold. Your prompt is filled in."
												: vidu
													? "Vidu Q3 requests for this mode are on hold. Your prompt is filled in."
													: row && isToapisHappyWanReference(row.key)
														? "HappyWan references are on hold. Your prompt is filled in."
														: gemini
															? "Gemini Omni text requests for this model are on hold. Your prompt is filled in."
															: modelRetired,
	};
}
