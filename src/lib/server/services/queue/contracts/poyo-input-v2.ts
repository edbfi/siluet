import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import type { PricedKey } from "../../../../shared/media-catalog/queue-row";
import {
	klingReferences,
	withinKlingLimits,
} from "../../../../shared/video-studio/kling-references";
import {
	type NamedSubject,
	subjectInput,
	subjectLinks,
} from "../../../../shared/video-studio/kling-subjects";
import { kling30PairTier } from "../../../../shared/video-studio/kling30-pair";
import { wanGuidance } from "../../../../shared/video-studio/wan-guidance";
import type { ImageJob } from "../../../db/image-job-store";
import { issuedKlingLimits, issuedSubjectCounts, issuedSubjects } from "./issued-references";

type Key = Pick<ImageJob, "provider" | "model" | "operation"> & { route: string };
type Limits = { start?: number; pair?: number; references?: number; scalarStart?: true };

// Frozen at the v14 boundary. Never derive an earlier job's coverage or limits from the live picker.
// Gemini Omni 1.2's duration rule caps the pair alone at 10 seconds.
const profiles: Readonly<Record<string, Limits>> = {
	"flux-3-max/image-to-video": { start: 20, pair: 20 },
	"flux-3.1/image-to-video": { start: 20 },
	"flux-3.1/reference-to-video": { references: 20 },
	"flux-3/first-last-frame-to-video": { pair: 20 },
	"flux-3/image-to-video": { start: 20 },
	"gemini-omni-1.1-flash": { start: 10, pair: 10, references: 10 },
	"gemini-omni-1.2-flash": { start: 15, pair: 10, references: 15 },
	"grok-imagine-video-1.5": { start: 15, references: 15 },
	"h3-max": { start: 15, pair: 15, references: 15 },
	"h3-max-turbo": { start: 15, pair: 15 },
	"hailuo-2.3": { start: 10, scalarStart: true },
	"happy-horse": { start: 15, references: 15 },
	"happy-horse-1.1": { start: 15, references: 15 },
	"kling-2.1/standard": { start: 10, scalarStart: true },
	"kling-3.0/standard": { pair: 15 },
	"kling-3.0-turbo/standard": { start: 15 },
	"kling-4.0": { start: 30, pair: 30, references: 30 },
	"kling-4.0-flash": { start: 20, references: 20 },
	"kling-4.5-preview": { start: 45, pair: 45 },
	"kling-o3/standard": { start: 15, pair: 15 },
	"ltx-2.5-fast": { start: 20, pair: 20 },
	"ltx-2.5-pro": { start: 10, pair: 10 },
	"magi-2": { references: 30 },
	"muse-video-2": { start: 30 },
	"pixverse-v6-max": { start: 15 },
	"runway-gen-4.5": { references: 10 },
	"seedance-2": { start: 15, pair: 15, references: 15 },
	"seedance-2-fast": { start: 15, pair: 15, references: 15 },
	"seedance-2-mini": { start: 15, pair: 15, references: 15 },
	"seedance-2.5": { start: 30, pair: 30, references: 30 },
	"seedance-2.5-flash": { start: 30, pair: 30, references: 30 },
	"veo3.1-fast-official": { pair: 8, references: 8 },
	"veo3.1-quality-official": { pair: 8, references: 8 },
	"wan2.7-image-to-video": { start: 15, pair: 15 },
	"wan2.7-reference-to-video": { references: 10 },
	"wan3.0-image-to-video": { start: 30, pair: 30 },
	"wan3.0-prime-image-to-video": { start: 30, pair: 30 },
	"wan3.0-prime-reference-to-video": { references: 30 },
	"wan3.0-reference-to-video": { references: 30 },
};

export function poyoInputSeconds(key: Key) {
	if (
		key?.provider !== "poyo" ||
		key.route !== "POST /api/generate/submit" ||
		!Object.hasOwn(profiles, key.model)
	)
		return;
	const limits = profiles[key.model];
	switch (key.operation) {
		case "first-frame-to-video":
			return limits.start;
		case "first-and-last-frame-to-video":
			return limits.pair;
		case "reference-to-video":
			return limits.references;
	}
}

export const isPoyoInputV2 = (key: Key) => poyoInputSeconds(key) !== undefined;

// The most Gemini Omni images and clips ever issued together. A lower offer applies to new
// claims only, so never reduce these. Raise them before offering more.
const issuedOmniClips: Readonly<Record<string, { images: number; clips: number }>> = {
	"gemini-omni-1.1-flash": { images: 5, clips: 1 },
	"gemini-omni-1.2-flash": { images: 10, clips: 3 },
};

export const issuedClips = (key: Readonly<Record<string, unknown>>) =>
	key.provider === "poyo" &&
	key.route === "POST /api/generate/submit" &&
	key.operation === "reference-to-video"
		? issuedOmniClips[String(key.model)]
		: undefined;

const namedPair = (key: Key) => kling30PairTier(key as PricedKey) !== null;

/** One Runway image, Omni images and clips, two frames plus subject links, or ten links otherwise. */
function linkLimit(key: Key, clips: boolean) {
	if (key.model === "runway-gen-4.5") return 1;
	if (namedPair(key)) return 2 + issuedSubjects.subjects * issuedSubjects.views;
	const omni = clips && issuedClips(key);
	return omni ? omni.images + omni.clips : 10;
}

export function matchesInputCount(key: Key, stored: Record<string, unknown>, count: number) {
	if (
		!count ||
		count > linkLimit(key, stored.referenceVideos !== undefined) ||
		stored.referenceAudio !== undefined ||
		stored.mediaCounts !== undefined
	)
		return false;
	const { frames, references, referenceVideo, referenceVideos, subjectViews, namedSubjects } =
		stored;
	const subjects = issuedSubjectCounts(key, namedSubjects);
	if (namedSubjects !== undefined && !subjects) return false;
	if (key.operation !== "reference-to-video") {
		const expected = key.operation === "first-frame-to-video" ? ["start"] : ["start", "end"];
		return (
			count === (subjects ?? []).reduce((sum, [, links]) => sum + links, expected.length) &&
			references === undefined &&
			referenceVideos === undefined &&
			referenceVideo === undefined &&
			subjectViews === undefined &&
			JSON.stringify(frames) === JSON.stringify(expected)
		);
	}
	if (referenceVideos !== undefined) {
		const omni = issuedClips(key);
		const images = references === undefined ? 0 : references;
		return (
			!!omni &&
			typeof images === "number" &&
			Number.isInteger(images) &&
			images >= 0 &&
			images <= omni.images &&
			typeof referenceVideos === "number" &&
			Number.isInteger(referenceVideos) &&
			referenceVideos >= 1 &&
			referenceVideos <= omni.clips &&
			count === images + referenceVideos &&
			frames === undefined &&
			subjectViews === undefined &&
			referenceVideo === undefined
		);
	}
	// The issuing row and schemas enforce their own maximum. A later reduction
	// (Omni 1.1 went from seven to six) must not invalidate an authenticated count.
	if (typeof references !== "number" || references < 1 || references > count) return false;
	if (klingReferences(key)) {
		const start = frames === undefined ? 0 : 1;
		const views = subjectViews === undefined ? [] : subjectViews;
		return (
			referenceVideo === undefined &&
			(!start || JSON.stringify(frames) === '["start"]') &&
			Array.isArray(views) &&
			(subjectViews === undefined || views.length > 0) &&
			withinKlingLimits(references, start, views, issuedKlingLimits) &&
			count === references + start + views.reduce((sum, n) => sum + n, 0)
		);
	}
	return (
		frames === undefined &&
		subjectViews === undefined &&
		count === references &&
		(referenceVideo === undefined || (wanGuidance(key) && referenceVideo === true && count === 1))
	);
}

type ExtraRoles = {
	startImage?: string;
	subjects?: readonly (readonly string[])[];
	referenceVideo?: string;
	referenceVideos?: readonly string[];
	namedSubjects?: readonly NamedSubject[];
};

// Compare the media on the actual wire with the reviewed slots, including the final receipt
// substitutions. Video settings are scalar. An unexpected collection could carry an untagged URL.
export function poyoWireMatches(
	key: Key,
	input: unknown,
	urls: readonly string[],
	extra: ExtraRoles = {},
) {
	if (
		!isPoyoInputV2(key) ||
		!input ||
		typeof input !== "object" ||
		!urls.length ||
		urls.length > linkLimit(key, !!extra.referenceVideos)
	)
		return false;
	const media = Object.fromEntries(
		Object.entries(input).filter(
			([field, value]) =>
				typeof value === "object" ||
				field.endsWith("_urls") ||
				field.endsWith("_url") ||
				field === "kling_elements",
		),
	);
	const expected: Record<string, unknown> = {};
	if (profiles[key.model].scalarStart) {
		if (
			urls.length !== 1 ||
			extra.referenceVideo !== undefined ||
			extra.startImage !== undefined ||
			extra.subjects !== undefined
		)
			return false;
		expected.start_image_url = urls[0];
	} else if (extra.referenceVideo !== undefined) {
		if (!wanGuidance(key) || urls.length !== 1 || urls[0] !== extra.referenceVideo) return false;
		expected.reference_video_urls = urls;
	} else if (extra.referenceVideos) {
		const clips = extra.referenceVideos;
		const images = urls.length - clips.length;
		if (!issuedClips(key) || !clips.length || clips.some((url, i) => urls[images + i] !== url))
			return false;
		if (images) expected.reference_image_urls = urls.slice(0, images);
		expected.reference_video_urls = clips;
	} else if (extra.namedSubjects) {
		const links = extra.namedSubjects.flatMap(subjectLinks);
		if (
			!namedPair(key) ||
			urls.length !== links.length + 2 ||
			links.some((url, i) => urls[i + 2] !== url)
		)
			return false;
		expected.image_urls = urls.slice(0, 2);
		expected.kling_elements = subjectInput(extra.namedSubjects);
	} else if (
		key.operation !== "reference-to-video" ||
		key.model === "runway-gen-4.5" ||
		key.model === "flux-3.1/reference-to-video" ||
		key.model === "veo3.1-fast-official" ||
		key.model === "veo3.1-quality-official"
	) {
		if (
			key.model === "runway-gen-4.5" &&
			(extra.startImage !== undefined || extra.subjects !== undefined)
		)
			return false;
		expected.image_urls = urls;
	} else {
		const start = extra.startImage ? 1 : 0;
		const views = extra.subjects?.flat() ?? [];
		if ((start || views.length) && !klingReferences(key)) return false;
		if (
			(start && urls[0] !== extra.startImage) ||
			views.some((url, i) => urls[urls.length - views.length + i] !== url) ||
			start + views.length >= urls.length
		)
			return false;
		if (start) expected.image_urls = [extra.startImage];
		if (views.length)
			expected.kling_elements = extra.subjects?.map((element_input_urls) => ({
				element_input_urls,
			}));
		expected.reference_image_urls = urls.slice(start, urls.length - views.length);
	}
	return canonicalJson(media) === canonicalJson(expected);
}
