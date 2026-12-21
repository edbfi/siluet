import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { videoQueueRevision } from "../../../../shared/media-catalog/video-queue";
import { poyoLayerEvidence } from "../../../providers/poyo/layer-evidence";
import {
	type SeedanceProTextEvidence,
	seedanceProTextCandidate,
	seedanceProTextKey,
} from "../../../providers/poyo/seedance-pro-text";
import { poyoVideoSubmitUrl } from "../../../providers/poyo/video";
import {
	contentCredentialsByteLimit,
	movieByteLimit,
	seedanceProPreviewTrial,
	videoByteLimit,
} from "../../video-media/limits";
import { acknowledgementMatches } from "../acknowledgement";
import { qualifiedBudget } from "../contracts/original-delivery";
import { seedanceGenerationV6, seedanceProfile } from "../contracts/seedance-generation-v6";
import type { DerivedVideoRequest } from "./request";
import type { DerivedVideoWording } from "./review/common";
import { type DerivedVideoRows, resolveQueueVideo } from "./rows";

// The catalog and REST inputs have identical content. Neither digest covers the other entry.
const inputDigest = "f164c89da6c0b4c808f49a4444486aa590ef3b5fbe5b63dd18558eba3c94e2a9";

// Only new Reviews follow the current provider and Gallery limits. Replay uses
// the sealed v6 terms, even after a later catalog or budget change.
function compatibleTrial(source: SeedanceProTextEvidence) {
	const { delivery, evidence, poyoRevision } = seedanceGenerationV6;
	const { preview } = delivery;
	const { bounds, displayed, coded } = seedanceProPreviewTrial;
	return (
		videoQueueRevision === poyoRevision &&
		poyoVideoSubmitUrl === evidence.submit &&
		new URL(poyoVideoSubmitUrl).origin === evidence.origin &&
		poyoLayerEvidence.status.sha256 === evidence.status &&
		source.openapi === evidence.specSha256 &&
		source.modelPage === evidence.modelPage &&
		source.bytePlus === evidence.bytePlus &&
		qualifiedBudget(delivery.capture) &&
		delivery.exportBytes === delivery.capture.bytes &&
		videoByteLimit === preview.bytes &&
		movieByteLimit === preview.movieBytes &&
		contentCredentialsByteLimit === preview.contentCredentialsBytes &&
		bounds.presented === preview.seconds + preview.allowance &&
		bounds.video === preview.videoSamples &&
		bounds.audio(960) === preview.audioSamples960 &&
		isDeepStrictEqual(displayed, preview.displayed) &&
		isDeepStrictEqual(coded, preview.coded)
	);
}

/** Offline qualification only. Do not change the row used by ordinary 720p requests. */
export function resolveSeedanceTrial(
	live: DerivedVideoRequest,
	rows: DerivedVideoRows,
	evidence: SeedanceProTextEvidence,
	phase: "review" | "submit",
) {
	const { key, draft } = live;
	const { duration, resolution } = draft.options;
	if (
		!isDeepStrictEqual(key, seedanceProTextKey) ||
		resolution !== "1080p" ||
		(duration !== 5 && duration !== 10)
	)
		return null;

	const held = rows.row(key);
	const candidate = held && seedanceProTextCandidate(held, evidence);
	if (
		!candidate ||
		candidate.contract !== seedanceGenerationV6.rowDigest ||
		candidate.save?.seconds !== seedanceGenerationV6.delivery.preview.seconds ||
		!compatibleTrial(evidence) ||
		!acknowledgementMatches(live.acknowledgeD4, candidate.d4)
	)
		return null;
	const schemas = rows.schemas(key);
	if (!schemas) return null;
	for (const entry of [schemas.catalog, schemas.rest]) {
		if (
			!entry?.schema ||
			entry.sha256 !== inputDigest ||
			createHash("sha256").update(canonicalJson(entry.schema)).digest("hex") !== inputDigest
		)
			return null;
	}

	// Validate the exact candidate and schemas checked above, without a second lookup.
	const resolved = resolveQueueVideo(live, { row: () => candidate, schemas: () => schemas }, phase);
	if (
		resolved?.provider !== "poyo" ||
		resolved.inputUrls.length ||
		!isDeepStrictEqual(resolved.body, {
			model: key.model,
			input: { prompt: draft.prompt.trim(), duration, resolution, enable_safety_checker: false },
		})
	)
		return null;
	return { ...resolved, trial: seedanceProfile(duration) };
}

export function seedanceTrialWording(
	written: DerivedVideoWording,
	trial: ReturnType<typeof seedanceProfile>,
): DerivedVideoWording {
	return {
		...written,
		framing: trial.framing,
		save: trial.delivery.notice,
		output:
			"Expect one video. Poyo.ai shows an MP4 example. The format and codec are not guaranteed.",
	};
}
