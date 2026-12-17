import { createHash } from "node:crypto";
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
import { isMuseKey } from "../../../shared/media-catalog/muse";
import {
	type QueueKey,
	sameQueueKey,
	type VideoComposerRow,
	type VideoQueueRow,
} from "../../../shared/media-catalog/queue-row";
import { isSeedance2Frame } from "../../../shared/media-catalog/seedance-2-frames";
import { isGrokFrame } from "../../../shared/media-catalog/toapis-grok-frames";
import {
	miniImageAudioKey,
	toapisBaseVideoRows,
} from "../../../shared/media-catalog/toapis-video-rows";
import { isViduFrame } from "../../../shared/media-catalog/vidu-frames";
import { flashFrameDescriptorFor, flashFrameEvidenceProblem } from "./video/flash-frames";
import { geminiContracts, geminiOmniFrameCandidates } from "./video/gemini-omni";
import { grokContracts, grokFrameCandidates, grokFrameEvidenceProblem } from "./video/grok";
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
import { magiDescriptorFor, magiEvidenceProblem } from "./video/magi";
import { h3Contracts, h3EvidenceProblem, h3FrameDescriptorFor } from "./video/minimax-h3";
import { museDescriptorFor, museEvidenceProblem } from "./video/muse";
import { videoNumberProblem } from "./video/numbers";
import { seedanceContracts } from "./video/seedance";
import {
	seedance2FrameDescriptorFor,
	seedance2FrameEvidenceProblem,
} from "./video/seedance-2-frames";
import { miniContracts, miniMediaDescriptor } from "./video/seedance-mini";
import { viduEvidenceProblem, viduFrameDescriptorFor } from "./video/vidu-frames";
import { viduContracts } from "./video/vidu-q3";
import { wanContracts, wanFrameContract } from "./video/wan";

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
		descriptor = { ...composer, ...contract };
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
	if (isGrokFrame(key)) return grokFrameCandidates.find((row) => sameQueueKey(row.key, key));
	if (isGeminiOmniFrame(key))
		return geminiOmniFrameCandidates.find((row) => sameQueueKey(row.key, key));
	if (isHailuoFrame(key)) return hailuoFrameDescriptorFor(key);
	if (isSeedance2Frame(key)) return seedance2FrameDescriptorFor(key);
	if (isFlashFrame(key)) return flashFrameDescriptorFor(key);
	if (isH3Frame(key)) return h3FrameDescriptorFor(key);
	if (isLegacyKlingFrame(key)) return klingFrameDescriptorFor(key);
	if (isViduFrame(key)) return viduFrameDescriptorFor(key);
	if (isHappyHorseFrame(key)) return happyHorseFrameCandidate;
	if (isHappyHorseReference(key)) return happyHorseCandidate;
	if (isHappyWanKey(key) || isMagiKey(key) || isMuseKey(key)) {
		if (key.operation === "text-to-video" && textContracts.has(key.model)) return;
		if (isMagiKey(key)) return magiDescriptorFor(key);
		return isMuseKey(key) ? museDescriptorFor(key) : happyWanDescriptorFor(key);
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

export function toapisVideoQueueRowFor(key: QueueKey): VideoQueueRow | undefined {
	const row = toapisVideoDescriptorFor(key);
	if (row && (videoNumberProblem(row) || hailuoEvidenceProblem(row) || h3EvidenceProblem(row)))
		return;
	if (row && isGrokFrame(key) && grokFrameEvidenceProblem(row)) return;
	if (row && isLegacyKlingFrame(key) && klingFrameEvidenceProblem(row)) return;
	if (row && isSeedance2Frame(key) && seedance2FrameEvidenceProblem(row)) return;
	if (row && isFlashFrame(key) && flashFrameEvidenceProblem(row)) return;
	if (row && viduEvidenceProblem(row)) return;
	if (
		row &&
		(isHappyHorseReference(key) || isHappyHorseFrame(key)) &&
		happyHorseEvidenceProblem(row)
	)
		return;
	if (row && isHappyWanKey(key) && happyWanEvidenceProblem(row)) return;
	if (row && isMagiKey(key) && magiEvidenceProblem(row)) return;
	if (row && isMuseKey(key) && museEvidenceProblem(row)) return;
	return row;
}
