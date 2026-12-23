import { createHash } from "node:crypto";
import { isExtMedia, isExtMixed, isExtReference } from "#lib/shared/media-catalog/seedance-ext.ts";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { isFlashFrame } from "../../../shared/media-catalog/flash-frames";
import { isFrameOperation } from "../../../shared/media-catalog/frame-roles";
import { isGeminiOmniFrame } from "../../../shared/media-catalog/gemini-omni";
import { isH3Frame } from "../../../shared/media-catalog/h3-frames";
import { isHailuoFrame } from "../../../shared/media-catalog/hailuo";
import { isHappyHorseFrame, isHappyHorseReference } from "../../../shared/media-catalog/happyhorse";
import { isHappyWanKey } from "../../../shared/media-catalog/happywan";
import { isLegacyKlingFrame } from "../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../shared/media-catalog/magi";
import {
	type QueueKey,
	sameQueueKey,
	type VideoComposerRow,
	type VideoQueueRow,
} from "../../../shared/media-catalog/queue-row";
import { isSeedance2Frame, isSeedance2Text } from "../../../shared/media-catalog/seedance-2-frames";
import { isGrokFrame, isGrokReference } from "../../../shared/media-catalog/toapis-grok-frames";
import {
	isKlingOmniFrame,
	isKlingOmniMedia,
	isKlingOmniReference,
} from "../../../shared/media-catalog/toapis-kling-omni";
import {
	isKling4Media,
	isKling4Reference,
	isKlingFlashFrame,
} from "../../../shared/media-catalog/toapis-kling4";
import {
	flashTextKey,
	miniImageAudioKey,
	toapisBaseVideoRows,
} from "../../../shared/media-catalog/toapis-video-rows";
import { isWan26Frame, isWan26Generation } from "../../../shared/media-catalog/toapis-wan26";
import { isViduFrame, isViduModel } from "../../../shared/media-catalog/vidu-frames";
import { flashFrameDescriptorFor, flashFrameEvidenceProblem } from "./video/flash-frames";
import { geminiContracts, geminiOmniFrameCandidates } from "./video/gemini-omni";
import {
	grokContracts,
	grokFrameCandidates,
	grokFrameEvidenceProblem,
	grokReferenceCandidate,
	grokReferenceEvidenceProblem,
} from "./video/grok";
import { hailuoContracts, hailuoEvidenceProblem, hailuoFrameDescriptorFor } from "./video/hailuo";
import {
	happyHorseCandidate,
	happyHorseEvidenceProblem,
	happyHorseFrameCandidate,
	happyhorseContracts,
} from "./video/happyhorse";
import {
	happyWanCandidateFor,
	happyWanDescriptorFor,
	happyWanEvidenceProblem,
} from "./video/happywan";
import { klingContracts } from "./video/kling";
import { klingFrameDescriptorFor, klingFrameEvidenceProblem } from "./video/kling-frames";
import {
	klingOmniFrameCandidates,
	klingOmniMediaEvidenceProblem,
	klingOmniReferenceCandidate,
} from "./video/kling-omni-frames";
import {
	kling4MediaEvidenceProblem,
	kling4ReferenceCandidates,
	klingFlashFrameCandidate,
} from "./video/kling4-media";
import { magiDescriptorFor, magiEvidenceProblem } from "./video/magi";
import {
	h3Contracts,
	h3EvidenceProblem,
	h3FrameDescriptorFor,
	usesH3Evidence,
} from "./video/minimax-h3";
import { videoNumberProblem } from "./video/numbers";
import { seedanceContracts } from "./video/seedance";
import {
	seedance2FrameDescriptorFor,
	seedance2FrameEvidenceProblem,
} from "./video/seedance-2-frames";
import {
	flashAdaptiveLimits,
	flashSmartDuration,
	isDerivedSeedanceText,
	seedance2TextDescriptorFor,
	seedance2TextEvidenceProblem,
} from "./video/seedance-2-text";
import { extDescriptorFor, extEvidenceProblem, extMixedRow } from "./video/seedance-ext";
import { miniContracts, miniMediaDescriptor } from "./video/seedance-mini";
import { viduEvidenceProblem, viduFrameDescriptorFor } from "./video/vidu-frames";
import { viduContracts } from "./video/vidu-q3";
import { wanContracts, wanFrameContract } from "./video/wan";
import { wan26EvidenceProblem, wan26FrameCandidate } from "./video/wan26-frame";

type TextContract = Omit<VideoQueueRow, "key" | "contract" | "prompt" | "fields" | "combinations">;
const textContracts = new Map<string, TextContract | undefined>();
for (const family of [
	klingContracts,
	viduContracts,
	geminiContracts,
	happyhorseContracts,
	hailuoContracts,
	h3Contracts,
	grokContracts,
	wanContracts,
	seedanceContracts,
	miniContracts,
]) {
	// Two families claiming one model hold that text key, regardless of registration order.
	for (const [model, contract] of Object.entries(family))
		textContracts.set(model, textContracts.has(model) ? undefined : contract);
}

const rows = toapisBaseVideoRows.flatMap<VideoQueueRow>((option) => {
	const { provider, route, operation } = option.key;
	if (provider !== "toapis" || route !== "POST /v1/videos/generations") return [];
	if ("frames" in option && !isFrameOperation(operation)) return [];
	// Local admission has separate signed terms. Keep the existing public-link digest.
	const { localFrames, ...composer } = { localFrames: undefined, ...option };
	let descriptor: Omit<VideoQueueRow, "contract">;
	if ("frames" in composer && "cells" in composer) {
		const wan = wanFrameContract(composer);
		if (!wan) return [];
		descriptor = { ...composer, ...wan };
	} else if ("frames" in composer || "references" in composer) {
		const mini = miniMediaDescriptor(composer);
		if (!mini) return [];
		descriptor = mini;
	} else {
		if (operation !== "text-to-video") return [];
		const contract = textContracts.get(composer.key.model);
		if (!contract) return [];
		descriptor = {
			...composer,
			...contract,
			...(sameQueueKey(composer.key, flashTextKey) && {
				smartDuration: flashSmartDuration,
				adaptiveLimits: flashAdaptiveLimits,
			}),
		};
	}
	return {
		...descriptor,
		...(localFrames && { localFrames }),
		contract: createHash("sha256").update(canonicalJson(descriptor)).digest("hex"),
	};
});

/** Only current HappyWan Standard evidence qualifies this ToAPIs operation above ten links. */
export function qualifiedMiniReferences<Row extends VideoComposerRow>(row: Row) {
	if (
		row.references &&
		row.references.max > 10 &&
		sameQueueKey(row.key, miniImageAudioKey) &&
		!happyWanCandidateFor({ ...row.key, model: "happywan" })
	)
		return { ...row, references: { ...row.references, max: 10 } };
	return row;
}

/** Review keeps the descriptor so it can explain which evidence changed. */
export function toapisVideoDescriptorFor(key: QueueKey): VideoQueueRow | undefined {
	if (isKlingOmniReference(key)) return klingOmniReferenceCandidate;
	if (isKlingOmniFrame(key))
		return klingOmniFrameCandidates.find((row) => sameQueueKey(row.key, key));
	if (isWan26Frame(key)) return wan26FrameCandidate;
	if (isKling4Reference(key))
		return kling4ReferenceCandidates.find((row) => sameQueueKey(row.key, key));
	if (isKlingFlashFrame(key)) return klingFlashFrameCandidate;
	if (isExtReference(key)) return extDescriptorFor(key);
	if (isExtMixed(key)) return extMixedRow();
	if (isGrokReference(key)) return grokReferenceCandidate;
	if (isGrokFrame(key)) return grokFrameCandidates.find((row) => sameQueueKey(row.key, key));
	if (isGeminiOmniFrame(key))
		return geminiOmniFrameCandidates.find((row) => sameQueueKey(row.key, key));
	if (isHailuoFrame(key)) return hailuoFrameDescriptorFor(key);
	if (isSeedance2Text(key)) return seedance2TextDescriptorFor(key);
	if (isSeedance2Frame(key)) return seedance2FrameDescriptorFor(key);
	if (isFlashFrame(key)) return flashFrameDescriptorFor(key);
	if (isH3Frame(key)) return h3FrameDescriptorFor(key);
	if (isLegacyKlingFrame(key)) return klingFrameDescriptorFor(key);
	if (isViduFrame(key)) return viduFrameDescriptorFor(key);
	if (isHappyHorseFrame(key)) return happyHorseFrameCandidate;
	if (isHappyHorseReference(key)) return happyHorseCandidate;
	if (isHappyWanKey(key) || isMagiKey(key)) {
		if (key.operation === "text-to-video" && textContracts.has(key.model)) return;
		if (isMagiKey(key)) return magiDescriptorFor(key);
		return happyWanDescriptorFor(key);
	}
	const row = rows.find((row) => sameQueueKey(key, row.key));
	if (!row) return;
	const offered = qualifiedMiniReferences(row);
	if (offered === row) return row;
	const { contract: _, ...descriptor } = offered;
	return {
		...descriptor,
		contract: createHash("sha256").update(canonicalJson(descriptor)).digest("hex"),
	};
}

/**
 * Recheck family evidence at lookup, submission and signing after asynchronous reads.
 * A blocker holds the row. Null clears the family's own check, while undefined
 * leaves Review's ordinary count-note check in place.
 */
export function videoEvidenceProblem(row: VideoQueueRow) {
	if (row.key.provider === "toapis") {
		const problem = h3EvidenceProblem(row) ?? viduEvidenceProblem(row);
		if (problem || usesH3Evidence(row.key) || isViduModel(row.key.model)) return problem;
	}
	if (isKlingOmniMedia(row.key)) return klingOmniMediaEvidenceProblem(row);
	if (isWan26Generation(row.key)) return wan26EvidenceProblem(row);
	if (isKling4Media(row.key)) return kling4MediaEvidenceProblem(row);
	if (isExtMedia(row.key)) return extEvidenceProblem(row);
	if (isGrokReference(row.key)) return grokReferenceEvidenceProblem(row);
	if (isGrokFrame(row.key)) return grokFrameEvidenceProblem(row);
	if (isDerivedSeedanceText(row.key)) return seedance2TextEvidenceProblem(row);
	if (isSeedance2Frame(row.key)) return seedance2FrameEvidenceProblem(row);
	if (isFlashFrame(row.key)) return flashFrameEvidenceProblem(row);
	if (isLegacyKlingFrame(row.key)) return klingFrameEvidenceProblem(row);
	if (isHappyWanKey(row.key)) return happyWanEvidenceProblem(row);
	if (isMagiKey(row.key)) return magiEvidenceProblem(row);
	if (isHappyHorseReference(row.key) || isHappyHorseFrame(row.key))
		return happyHorseEvidenceProblem(row);
}

export function toapisVideoQueueRowFor(key: QueueKey): VideoQueueRow | undefined {
	const row = toapisVideoDescriptorFor(key);
	if (!row || !sameQueueKey(row.key, key)) return;
	if (videoNumberProblem(row) || hailuoEvidenceProblem(row) || videoEvidenceProblem(row)) return;
	return row;
}
