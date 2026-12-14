import {
	fileByteLimit,
	fileUploadRoutes,
	neutralFilename,
	retryStatement,
} from "../../../../../shared/image-studio/file-edit";
import { filteringFields } from "../../../../../shared/media-catalog/filtering";
import { modelLabel } from "../../../../../shared/media-catalog/model-name";
import type { CleaningSetting } from "../../../../../shared/media-staging/cleaning";
import { maxMp4SentBytes, maxWavSentBytes } from "../../../../../shared/media-staging/limits";
import { estimateDerivedPrice } from "../../../../../shared/pricing/derived-estimate";
import type { PricingFeeds } from "../../../../../shared/pricing/feeds";
import {
	accessBinding,
	accessLine,
	type ModelAccess,
} from "../../../../../shared/providers/inventory";
import type { derivedVideoWording } from "../../../../../shared/video-studio/derived-video-review";
import { saveLimitProblem } from "../../../../../shared/video-studio/save-profile";
import { fallbackPriceDisclosure } from "../../../../../shared/video-studio/seedance-review";
import { toapisAudioUploadUrl, toapisVideoUploadUrl } from "../../../../providers/toapis/upload";
import type { StageMode } from "../../../media-staging/stages";
import { statements } from "../../../queue/derived-video";
import { closedAbsentProblem } from "../../../queue/video";
import { miniMp4Disclosure, miniMp4Profile, miniMp4References } from "../../mini-mp4";
import { wavDisclosure, wavReferences, wavTransferTerms } from "../../mini-wav";
import { matchesCleaning } from "../../staged-files";
import { frameDisclosure, frameTypedSlots } from "../../video-frames";
import type { MiniFileRequest, ResolvedMini } from "./mini-request";

export function miniReviewTerms(
	mac: (...parts: unknown[]) => string,
	now: () => number,
	videoWording: typeof derivedVideoWording,
	batch: boolean,
) {
	return function miniFileTerms(
		live: MiniFileRequest,
		{ row, body }: ResolvedMini,
		revision: number | null,
		feeds: PricingFeeds,
		setting: CleaningSetting,
		modes: readonly StageMode[],
		access: ModelAccess,
		pending?: ReadonlySet<string>,
	) {
		if (!matchesCleaning(setting, live)) return null;
		const accessNote = accessLine(access, row.key.model);
		const wav = "wav" in live;
		const mode = modes[0];
		const clips = "miniMp4" in live;
		const wording = videoWording(row, body, clips || wav || pending ? undefined : mode);
		const bound = {
			...wording,
			...(pending &&
				!wav &&
				!clips && {
					framing: "Siluet will check the starting frame dimensions when preparation finishes.",
				}),
			access: accessNote.text,
			...(clips && {
				samePath: "Seedance 2 Mini uses the reviewed MP4 files as video references.",
				references: miniMp4References,
				terms:
					"I agree to let ToAPIs use the reviewed video references, including any source audio. I accept Gallery’s Save limits.",
			}),
			...(wav && {
				samePath: "Standard Seedance 2 Mini uses a public reference image and a local WAV.",
				references: wavReferences,
				terms: wavTransferTerms,
			}),
		};
		const blockers = [
			saveLimitProblem({ save: row.save ?? null }),
			closedAbsentProblem(row.d4, filteringFields.toapis, body),
			accessNote.queues ? null : accessNote.text,
		].filter((line): line is string => !!line);
		const quote = estimateDerivedPrice(feeds, row, body, now());
		const stage = live.files[0].stage;
		const disclosure = clips
			? miniMp4Disclosure(live, modes, pending)
			: wav
				? pending
					? [
							"Siluet will check the WAV properties when preparation finishes. The upload cost is unknown.",
							retryStatement("toapis", modelLabel(live.key) ?? live.input.model),
						]
					: mode.wav && [
							...wavDisclosure(live.files[0].stage, mode.wav, batch),
							retryStatement("toapis", modelLabel(live.key) ?? live.input.model),
						]
				: frameDisclosure(live, [mode], "unknown", ["start"], batch);
		if (!disclosure) return null;
		if (clips) disclosure.push(retryStatement("toapis", modelLabel(live.key) ?? live.input.model));
		return {
			quote,
			disclosure,
			bound,
			blockers,
			access: accessNote,
			requiresConsent: true,
			acceptance: {
				feeds,
				rate: [row.rateKey, row.basis, row.price],
				wording: clips
					? { ...bound, profile: miniMp4Profile, endpoint: toapisVideoUploadUrl }
					: bound,
				save: row.save ?? null,
				fallback: fallbackPriceDisclosure,
				nonImage: wav || clips,
				uploads: "miniMp4" in live ? live.uploads.length : 1,
			},
			statements: clips ? statements(bound) : [...statements(bound), ...disclosure],
			terms: mac(
				clips ? "mini-mp4-terms-v1" : wav ? "mini-wav-terms-v1" : "mini-video-file-terms-v1",
				live.key,
				body,
				clips ? miniMp4Profile : wav ? "pcm-wav-v1" : frameTypedSlots(live, row),
				row.contract,
				row.save,
				clips
					? modes.map((m) => [m.mp4, m.revision])
					: wav
						? [mode.wav, mode.revision]
						: [mode.width, mode.height, mode.rotated, mode.revision],
				setting,
				revision,
				accessBinding(access),
				bound,
				disclosure,
				blockers,
				quote,
				[
					"POST",
					clips ? toapisVideoUploadUrl : wav ? toapisAudioUploadUrl : fileUploadRoutes.toapis,
					"Bearer",
					"multipart/form-data",
					"file",
					stage.mime === "video/mp4"
						? "source.mp4"
						: stage.mime === "audio/wav"
							? "reference.wav"
							: neutralFilename(stage.mime),
					clips ? maxMp4SentBytes : wav ? maxWavSentBytes : fileByteLimit.toapis,
				],
			),
		};
	};
}
