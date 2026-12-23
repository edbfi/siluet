import { isExtReference } from "#lib/shared/media-catalog/seedance-ext.ts";
import { isHappyHorseReference } from "../../../../shared/media-catalog/happyhorse";
import { isToapisHappyWanReference } from "../../../../shared/media-catalog/happywan-reference";
import { isMuseKey } from "../../../../shared/media-catalog/muse";
import { isHappyWanReference } from "../../../../shared/media-catalog/poyo-happywan";
import type { PricedKey } from "../../../../shared/media-catalog/queue-row";
import { isGrokReference } from "../../../../shared/media-catalog/toapis-grok-frames";
import { isKlingOmniReference } from "../../../../shared/media-catalog/toapis-kling-omni";
import type { KlingLimits } from "../../../../shared/video-studio/kling-references";
import { kling30PairTier } from "../../../../shared/video-studio/kling30-pair";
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

/** Kling 3.0 Standard pairs' named subjects. Three with four views each make 14 links with the frames. */
export const issuedSubjects = { subjects: 3, views: 4 } as const;

/** Each subject's number beside its count of image views, or 1 for a clip. */
export type SubjectCounts = readonly (readonly [number: number, links: number])[];

/** The subjects a stored pair claim sent, or undefined for any count never issued. */
export function issuedSubjectCounts(key: Key, value: unknown): SubjectCounts | undefined {
	const within = (n: unknown, max: number) =>
		Number.isInteger(n) && Number(n) >= 1 && Number(n) <= max;
	return kling30PairTier(key as PricedKey) !== null &&
		Array.isArray(value) &&
		value.length > 0 &&
		value.length <= issuedSubjects.subjects &&
		value.every(
			(entry) =>
				Array.isArray(entry) &&
				entry.length === 2 &&
				within(entry[0], 999_999_999_999) &&
				within(entry[1], issuedSubjects.views),
		) &&
		new Set(value.map(([number]) => number)).size === value.length
		? (value as unknown as SubjectCounts)
		: undefined;
}
