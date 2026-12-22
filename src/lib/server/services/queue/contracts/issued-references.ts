import { isExtReference } from "#lib/shared/media-catalog/seedance-ext.ts";
import { isHappyHorseReference } from "../../../../shared/media-catalog/happyhorse";
import { isToapisHappyWanReference } from "../../../../shared/media-catalog/happywan-reference";
import { isMuseKey } from "../../../../shared/media-catalog/muse";
import { isHappyWanReference } from "../../../../shared/media-catalog/poyo-happywan";
import { isGrokReference } from "../../../../shared/media-catalog/toapis-grok-frames";
import { isKlingOmniReference } from "../../../../shared/media-catalog/toapis-kling-omni";
import type { KlingLimits } from "../../../../shared/video-studio/kling-references";
import { seedanceReferenceKind } from "../../../../shared/video-studio/seedance-references";

type Key = { provider?: string; model?: string; route?: string; operation?: string | null };

/** Seedance 2.5 Ext's images, clips and sounds together. */
export const issuedExtMixed = { image: 30, video: 10, audio: 10 } as const;

/** Seedance 2 Mini's references by medium. Its images can go beside its audio. */
export const issuedMini = { image: 9, video: 3, audio: 3 } as const;

// A ceiling at or above the most references one video claim was ever issued with. Replay,
// recovery, Save and Jobs read these. Today's limits live in the catalog rows and apply to new
// claims only, so never reduce a number here, and raise it before offering more.
export function issuedReferenceLimit(key: Key = {}) {
	if (isHappyWanReference(key) || isToapisHappyWanReference(key)) return 50;
	if (isExtReference(key)) return key.model === "seedance-2-ext" ? 9 : 30;
	if (isKlingOmniReference(key) || isGrokReference(key)) return 7;
	const mini = seedanceReferenceKind(key);
	if (mini) return issuedMini[mini === "video" ? "video" : "image"];
	return isMuseKey(key) || isHappyHorseReference(key) ? 9 : 10;
}

/** Poyo.ai Kling 4.0's starting frame, references and subject views together. */
export const issuedKlingLimits: KlingLimits = {
	images: 10,
	subjects: 7,
	views: 4,
	assets: 15,
	links: 10,
};
