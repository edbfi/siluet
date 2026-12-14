import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { isFrameOperation } from "../../../shared/media-catalog/frame-roles";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../shared/media-catalog/queue-row";
import { toapisVideoRows } from "../../../shared/media-catalog/toapis-video-rows";
import { geminiContracts } from "./video/gemini-omni";
import { grokContracts } from "./video/grok";
import { hailuoContracts } from "./video/hailuo";
import { happyhorseContracts } from "./video/happyhorse";
import { klingContracts } from "./video/kling";
import { h3Contracts } from "./video/minimax-h3";
import { seedanceContracts } from "./video/seedance";
import { miniContracts, miniMediaDescriptor } from "./video/seedance-mini";
import { viduContracts } from "./video/vidu-q3";
import { wanContracts, wanFrameContract } from "./video/wan";

const textContracts = new Map(
	Object.entries({
		...klingContracts,
		...viduContracts,
		...geminiContracts,
		...happyhorseContracts,
		...hailuoContracts,
		...h3Contracts,
		...grokContracts,
		...wanContracts,
		...seedanceContracts,
		...miniContracts,
	}),
);

const rows = toapisVideoRows.flatMap<VideoQueueRow>((option) => {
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

export function toapisVideoQueueRowFor(key: QueueKey): VideoQueueRow | undefined {
	return rows.find((row) => sameQueueKey(key, row.key));
}
