import { isSeedance2Text } from "#lib/shared/media-catalog/seedance-2-frames.ts";
import { isExtMedia, isExtMixed, isExtReference } from "#lib/shared/media-catalog/seedance-ext.ts";
import { isFrameOperation } from "../../../../shared/media-catalog/frame-roles";
import { grokStartKey } from "../../../../shared/media-catalog/grok-frame";
import { isHappyHorseReference } from "../../../../shared/media-catalog/happyhorse";
import { isHappyWanKey } from "../../../../shared/media-catalog/happywan";
import { isToapisHappyWanReference } from "../../../../shared/media-catalog/happywan-reference";
import { isMuseKey } from "../../../../shared/media-catalog/muse";
import {
	isHappyWanReference,
	isPoyoHappyWanPair,
} from "../../../../shared/media-catalog/poyo-happywan";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueOperation,
} from "../../../../shared/media-catalog/queue-row";
import { resolveOperationKey } from "../../../../shared/media-catalog/registry";
import { miniTextKey } from "../../../../shared/media-catalog/toapis-mini";
import { isWan26Generation } from "../../../../shared/media-catalog/toapis-wan26";
import { poyoRateKey } from "../../../../shared/pricing/poyo-feed";
import { isRequestedSecondKey } from "../../../../shared/pricing/requested-second";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import {
	klingDraftKeys,
	klingImages,
	klingReferences,
} from "../../../../shared/video-studio/kling-references";
import { isSubjectList } from "../../../../shared/video-studio/kling-subjects";
import { kling30PairTier } from "../../../../shared/video-studio/kling30-pair";
import { isKling45 } from "../../../../shared/video-studio/kling45";
import { isMuseVideoGeneration } from "../../../../shared/video-studio/muse-video";
import { isPixverseV7 } from "../../../../shared/video-studio/pixverse";
import { maxLinkLength } from "../../../../shared/video-studio/poyo-references";
import { seedanceReferenceKind } from "../../../../shared/video-studio/seedance-references";
import { isSeedance26Text } from "../../../../shared/video-studio/seedance26";
import { wanGuidance } from "../../../../shared/video-studio/wan-guidance";
import { isPoyoKling4 } from "../../../providers/poyo/catalog/video/kling4";
import { parseAcknowledgement } from "../acknowledgement";
import { signsReferences } from "../contracts/frame-input";
import {
	issuedExtMixed,
	issuedKlingLimits,
	issuedMini,
	issuedReferenceLimit,
	issuedSubjects,
} from "../contracts/issued-references";
import { issuedClips } from "../contracts/poyo-input-v2";

/** Operations whose known estimate and Gallery Save limitations share a signed acceptance. */
export function usesEstimateTerms(key: QueueKey) {
	return (
		isKling45(key) ||
		isPixverseV7(key) ||
		isMuseVideoGeneration(key) ||
		isPoyoKling4(key) ||
		isRequestedSecondKey(key) ||
		isSeedance26Text(key) ||
		sameQueueKey(grokStartKey, key)
	);
}

/** A derived video Queue request: the draft exactly as submitted, at one request and no retry. */
export type DerivedVideoRequest = {
	readonly derivedVideo: true;
	readonly key: QueueKey<VideoQueueOperation>;
	readonly draft: DerivedVideoDraft;
	readonly acceptUnknown: boolean;
	/**
	 * A separate transfer or Save acceptance, present only on submit and
	 * claimed only as `true`.
	 */
	readonly acceptTerms?: boolean;
	/** The closed-absent acknowledgement (D4), present only as `true` on a submit. */
	readonly acknowledgeD4: boolean;
	readonly token: unknown;
};

const requestKeys = [
	"draft",
	"operationKey",
	"count",
	"retryLimit",
	"acceptUnknown",
	"acceptTerms",
	"acknowledgeD4",
	"token",
];
const draftKeys = ["model", "operation", "prompt", "options"];
const frameDraftKeys = [...draftKeys, "frames"];
const videoDraftKeys = [...draftKeys, "referenceVideo"];
const referenceDraftKeys = [...draftKeys, "references"];
const multiAudioDraftKeys = [...referenceDraftKeys, "referenceAudioUrls"];
const keyKeys = ["provider", "model", "route", "operation"];
const frameLimit = 2;
// Far above any documented prompt limit; the row's own limit is checked once it resolves.
const promptCeiling = 200_000;
const maxOptions = 64;

const extFiles = { referenceVideos: "video", referenceAudioUrls: "audio" } as const;
const isLinks = (value: unknown, min: number, max: number) =>
	Array.isArray(value) &&
	value.length >= min &&
	value.length <= max &&
	Array.from(value).every((link) => typeof link === "string" && link.length <= maxLinkLength);

const plain = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" &&
	value !== null &&
	(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const exactly = (value: Record<string, unknown>, keys: readonly string[]) =>
	Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const scalar = (value: unknown) =>
	typeof value === "string" ||
	typeof value === "boolean" ||
	(typeof value === "number" && Number.isFinite(value));

/**
 * A derived video request checked by shape alone, or null. H3 Max keeps its own reviewed parser.
 * Only a new claim checks the acknowledgement against the row.
 */
export function parseDerivedVideoRequest(
	value: unknown,
	action: "review" | "submit" = "review",
): DerivedVideoRequest | null {
	if (
		!plain(value) ||
		Object.keys(value).some((key) => !requestKeys.includes(key)) ||
		value.count !== 1 ||
		value.retryLimit !== 0 ||
		typeof value.acceptUnknown !== "boolean"
	)
		return null;
	const acknowledgeD4 = parseAcknowledgement(value, action);
	const key = value.operationKey;
	const draft = value.draft;
	// Only a frame operation accepts frames. Kling references use a separate optional start.
	const framed = plain(key) && typeof key.operation === "string" && isFrameOperation(key.operation);
	// A claimed click replays at its issued ceilings. The row checks new claims against today's.
	// The exact ToAPIs operation selects its reference kind.
	const referenceKind = plain(key) ? seedanceReferenceKind(key) : null;
	const imageLinks =
		plain(key) &&
		key.operation === "image-reference-to-video" &&
		(isExtReference(key) || signsReferences(key) || isMuseKey(key) || isHappyHorseReference(key));
	const poyoReferences = plain(key) && key.operation === "reference-to-video";
	const guidance =
		plain(key) && wanGuidance(key) && plain(draft) && Object.hasOwn(draft, "referenceVideo");
	const clips =
		plain(key) && plain(draft) && Object.hasOwn(draft, "referenceVideos")
			? issuedClips(key)
			: undefined;
	const happyLinks = plain(key) && isToapisHappyWanReference(key);
	// Images can be empty here. Every list that is present stays within its issued ceiling.
	const mixed = plain(key) && isExtMixed(key);
	const mixedLists =
		mixed && plain(draft) ? Object.keys(extFiles).filter((k) => Object.hasOwn(draft, k)) : [];
	if (
		mixed &&
		(!plain(draft) ||
			!mixedLists.length ||
			!isLinks(draft.references, 0, issuedExtMixed.image) ||
			!mixedLists.every((k) =>
				isLinks(draft[k], 1, issuedExtMixed[extFiles[k as keyof typeof extFiles]]),
			))
	)
		return null;
	const referenced =
		!mixed && !guidance && (happyLinks || poyoReferences || imageLinks || referenceKind !== null);
	const standard = plain(key) && isHappyWanReference(key);
	const miniAudio = referenceKind === "image-audio";
	const audio =
		(happyLinks || standard || miniAudio || (plain(key) && isWan26Generation(key))) &&
		plain(draft) &&
		Object.hasOwn(draft, "referenceAudio");
	const multiAudio = miniAudio && plain(draft) && Object.hasOwn(draft, "referenceAudioUrls");
	if (multiAudio) {
		const links = draft.referenceAudioUrls;
		if (
			!Array.isArray(links) ||
			links.length < 2 ||
			links.length > issuedMini.audio ||
			!Array.from(links).every((link) => typeof link === "string" && link.length <= maxLinkLength)
		)
			return null;
	}
	// Old pairs retain their signed shape only for a claimed Queue replay. Resolution
	// requires explicit audio before a new Review or claim.
	if (
		miniAudio &&
		!audio &&
		!multiAudio &&
		!(
			action === "submit" &&
			plain(draft) &&
			Array.isArray(draft.references) &&
			draft.references.length === 2
		)
	)
		return null;
	const separate =
		plain(key) && isPoyoHappyWanPair(key) && plain(draft) && draft.separateClosingLink === true;
	const named =
		plain(key) &&
		kling30PairTier(key as QueueKey) !== null &&
		plain(draft) &&
		Object.hasOwn(draft, "namedSubjects");
	if (named && !isSubjectList(draft.namedSubjects, issuedSubjects)) return null;
	const mediaKeys = named
		? [...frameDraftKeys, "namedSubjects"]
		: separate
			? [...frameDraftKeys, "separateClosingLink"]
			: framed
				? frameDraftKeys
				: referenced
					? referenceDraftKeys
					: draftKeys;
	if (
		acknowledgeD4 === null ||
		!plain(key) ||
		!exactly(key, keyKeys) ||
		!(
			(key.provider === "poyo" &&
				key.route === "POST /api/generate/submit" &&
				(key.operation === "text-to-video" || framed || poyoReferences)) ||
			(key.provider === "toapis" &&
				key.route === "POST /v1/videos/generations" &&
				(key.operation === "text-to-video" ||
					framed ||
					happyLinks ||
					imageLinks ||
					mixed ||
					referenceKind !== null))
		) ||
		typeof key.model !== "string" ||
		!poyoRateKey.test(key.model) ||
		key.model.includes("..") ||
		resolveOperationKey(key) !== undefined ||
		!plain(draft) ||
		(audio &&
			(typeof draft.referenceAudio !== "string" || draft.referenceAudio.length > maxLinkLength)) ||
		(guidance &&
			(typeof draft.referenceVideo !== "string" || draft.referenceVideo.length > maxLinkLength)) ||
		!exactly(
			draft,
			mixed
				? [...referenceDraftKeys, ...mixedLists]
				: guidance
					? videoDraftKeys
					: clips
						? [...referenceDraftKeys, "referenceVideos"]
						: audio
							? [...mediaKeys, "referenceAudio"]
							: multiAudio
								? multiAudioDraftKeys
								: referenced && klingReferences(key)
									? klingDraftKeys(referenceDraftKeys, draft)
									: mediaKeys,
		) ||
		(referenced &&
			(!Array.isArray(draft.references) ||
				draft.references.length < (clips ? 0 : 1) ||
				draft.references.length > issuedReferenceLimit(key) ||
				(klingReferences(key) && !klingImages(draft, draft.references, issuedKlingLimits)) ||
				!Array.from(draft.references).every(
					(link) => typeof link === "string" && link.length <= maxLinkLength,
				))) ||
		(clips &&
			(!Array.isArray(draft.referenceVideos) ||
				draft.referenceVideos.length < 1 ||
				draft.referenceVideos.length > clips.clips ||
				!Array.from(draft.referenceVideos).every(
					(link) => typeof link === "string" && link.length <= maxLinkLength,
				))) ||
		(framed &&
			(!Array.isArray(draft.frames) ||
				draft.frames.length < 1 ||
				draft.frames.length > frameLimit ||
				!draft.frames.every(
					(frame) => typeof frame === "string" && frame.length <= maxLinkLength,
				))) ||
		draft.model !== key.model ||
		draft.operation !== key.operation ||
		typeof draft.prompt !== "string" ||
		draft.prompt.length > promptCeiling ||
		!plain(draft.options) ||
		Object.keys(draft.options).length > maxOptions ||
		!Object.values(draft.options).every(scalar)
	)
		return null;
	const operationKey = key as QueueKey<VideoQueueOperation>;
	if (
		Object.hasOwn(value, "acceptTerms") &&
		(action !== "submit" ||
			(referenceKind !== "image-audio" &&
				!isSeedance2Text(key) &&
				!(sameQueueKey(operationKey, miniTextKey) && draft.options.return_last_frame === true) &&
				!isExtMedia(key) &&
				!isHappyWanKey(key) &&
				!usesEstimateTerms(operationKey)) ||
			typeof value.acceptTerms !== "boolean")
	)
		return null;
	return {
		derivedVideo: true,
		key: operationKey,
		draft: structuredClone(draft) as DerivedVideoDraft,
		acceptUnknown: value.acceptUnknown,
		...(typeof value.acceptTerms === "boolean" && { acceptTerms: value.acceptTerms }),
		acknowledgeD4,
		token: value.token,
	};
}
