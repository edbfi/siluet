import { retryStatement } from "../../../../../shared/image-studio/file-edit";
import { estimateReviewPrice } from "../../../../../shared/image-studio/review-price";
import {
	filteringFields,
	queueEvidenceProblem,
} from "../../../../../shared/media-catalog/filtering";
import { modelLabel } from "../../../../../shared/media-catalog/model-name";
import {
	flashEditOperation,
	seedanceEditOperation,
} from "../../../../../shared/media-catalog/registry";
import type { CleaningSetting } from "../../../../../shared/media-staging/cleaning";
import { maxMp4SentBytes } from "../../../../../shared/media-staging/limits";
import type { PricingFeeds } from "../../../../../shared/pricing/feeds";
import {
	accessBinding,
	accessLine,
	type ModelAccess,
} from "../../../../../shared/providers/inventory";
import {
	type measuredFlashEvidence,
	measuredFlashEvidenceProblem,
	measuredFlashReviewEvidence,
} from "../../../../providers/toapis/flash-edit";
import { toapisVideoUploadUrl } from "../../../../providers/toapis/upload";
import type { StageMode } from "../../../media-staging/stages";
import { bodySnapshot } from "../../../prompts/snapshot";
import { flashEditRevision, toapisVideoJobContract } from "../../../queue/contract";
import { closedAbsentProblem } from "../../../queue/video";
import type { FileIntent } from "../../draft-review";
import {
	clipDisclosure,
	flashMp4Profile,
	type LocalMp4Request,
	localEditAcceptance,
	localEditProfile,
	localEditSave,
	measuredClip,
} from "../../local-mp4";
import { matchesCleaning } from "../../staged-files";

export function mp4ReviewBinding(
	mac: (...parts: unknown[]) => string,
	now: () => number,
	localMp4AudioQualified: boolean,
	readMeasuredFlashEvidence: typeof measuredFlashEvidence,
) {
	const standardMp4 = localEditProfile(localMp4AudioQualified);
	function mp4Intent(live: LocalMp4Request): FileIntent {
		return {
			key: live.key,
			roles: ["reference_video"],
			mp4Profile: live.flash ? flashMp4Profile.id : standardMp4.id,
			contract: live.flash
				? toapisVideoJobContract(
						live.key,
						mac(
							"flash-mp4-contract-v1",
							live.key,
							measuredFlashReviewEvidence,
							flashMp4Profile,
							localEditSave,
						),
						flashEditRevision,
						"mp4",
					)
				: null,
			snapshot: () => bodySnapshot("video", live.key, live.body),
		};
	}

	function mp4Terms(
		live: LocalMp4Request,
		revision: number | null,
		feeds: PricingFeeds,
		setting: CleaningSetting,
		mode: StageMode,
		access: ModelAccess,
		pending = false,
	) {
		if (!matchesCleaning(setting, live)) return null;
		const facts = mode.mp4;
		const mp4 = live.flash ? flashMp4Profile : standardMp4;
		const pins = live.flash ? readMeasuredFlashEvidence() : null;
		if (
			!pending &&
			(!facts ||
				!measuredClip(
					facts,
					!live.flash && localMp4AudioQualified,
					live.flash ? "flash" : "standard",
				))
		)
			return null;
		const stage = live.files[0].stage;
		const line = accessLine(access, live.key.model);
		const evidence = (live.flash ? flashEditOperation : seedanceEditOperation).evidence;
		const blockers = [
			pins && measuredFlashEvidenceProblem(pins),
			queueEvidenceProblem(evidence, "toapis", mp4.disclosures),
			closedAbsentProblem(evidence, filteringFields.toapis, live.body),
			line.queues ? null : line.text,
		].filter((v): v is string => !!v);
		const quote = estimateReviewPrice(
			feeds,
			{
				provider: "toapis",
				model: live.key.model,
				operation: "edit",
				options: live.options,
				sourceCount: 1,
				sourceKinds: ["video"],
			},
			{ count: 1, retryLimit: 0 },
			now(),
		);
		const disclosure = [
			...clipDisclosure(stage, facts),
			"Any new MP4 upload to ToAPIs has an unknown cost.",
			retryStatement("toapis", modelLabel(live.key) ?? live.key.model),
		];
		const consent = live.flash
			? {
					terms: flashMp4Profile.terms,
					acceptance: flashMp4Profile.acceptance,
					evidence: flashMp4Profile.evidence,
				}
			: { acceptance: localEditAcceptance };
		const wording = {
			disclosures: mp4.disclosures,
			...consent,
			...(pins && { pins }),
			profile: mp4.id,
			endpoint: toapisVideoUploadUrl,
		};
		return {
			quote,
			disclosure,
			blockers,
			access: line,
			requiresConsent: true,
			acceptance: { feeds, wording, save: localEditSave, nonImage: true, uploads: 1 },
			statements: mp4.disclosures,
			consent: live.flash && blockers.length ? { acceptance: undefined } : consent,
			terms: mac(
				"source-mp4-terms-v1",
				live.key,
				live.body,
				localEditSave,
				facts,
				mode.revision,
				setting,
				revision,
				accessBinding(access),
				wording,
				disclosure,
				blockers,
				quote,
				[
					"POST",
					toapisVideoUploadUrl,
					"Bearer",
					"multipart/form-data",
					"file",
					"source.mp4",
					"video/mp4",
					maxMp4SentBytes,
				],
			),
		};
	}
	return { mp4Intent, mp4Terms };
}
