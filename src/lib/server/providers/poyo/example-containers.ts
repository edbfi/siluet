// A model page's example output is not a container statement (owner decisions, 2026-12-10:
// "an example file is not such a statement"). G7 holds a key whose bound example is a file Gallery
// cannot save (`holds.ts`) unless a review here finds that no documentation states that container,
// records what the documentation and any check of the exact model show instead, and words what
// Review binds. Gallery still saves only a complete MP4, and D6 refuses WebM by its EBML header.
import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import veoLiteOfficial from "./veo3.1-lite-official.check.json";

/**
 * A page read by its quoted sections. Its body does not reproduce (Google renders attributes in a
 * varying order), so `catalog:drift` reads each section whole as text, markup removed, at the
 * digest the review read.
 */
export type QuotedSource = {
	readonly url: string;
	readonly read: string;
	readonly quote: string;
	readonly sections: readonly {
		readonly from: string;
		readonly to: string;
		readonly sha256: string;
	}[];
};

/** A model maker's page stating an output container, and what that statement covers. */
export type MakerSource = QuotedSource & {
	/** The delivery modes, IDs and tiers the statement covers, and what it leaves open. */
	readonly covers: string;
};

/** A recorded check of one exact model whose file shows the container the example does not. */
export type ContainerCheck = {
	readonly model: string;
	readonly record: string;
	readonly clip: string;
	readonly container: "mp4";
};

export type ExampleContainerReview = {
	readonly models: readonly string[];
	/** The example's container, as `derive.ts` reads it from the file name. */
	readonly container: "webm";
	/** The bound model page whose example names the file, at the digest the review read. */
	readonly example: { readonly url: string; readonly sha256: string; readonly file: string };
	/** Poyo.ai's docs page for these models, which states no output container. */
	readonly docs: { readonly url: string; readonly sha256: string };
	/** What the model maker's documentation states, or null where none states a container. */
	readonly stated: {
		readonly container: "mp4";
		readonly maker: string;
		/** The Poyo.ai page naming the maker's model, where the model ID does not name it. */
		readonly named?: QuotedSource;
		readonly sources: readonly MakerSource[];
	} | null;
	readonly checks: readonly ContainerCheck[];
	readonly reviewed: string;
};

/** The committed Poyo.ai records a review's check may cite. */
export const containerCheckRecords = [veoLiteOfficial] as const;
type CheckRecord = (typeof containerCheckRecords)[number];

/** A record's digest, over its canonical JSON. */
export const containerCheckDigest = (record: CheckRecord) =>
	createHash("sha256").update(canonicalJson(record)).digest("hex");

// Google's Veo 3.1 page lists three model IDs, each with "Video Output only" among its modalities
// and "Supported MIME types: video/mp4" in its video specifications. Each section runs from the
// model ID to "Prompt languages", read on 2026-12-10 and again at the same digests that day.
const vertexVeo31: MakerSource = {
	url: "https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/veo/3-1-generate",
	read: "2026-12-10",
	quote: "Supported MIME types: video/mp4",
	covers:
		"Each of the three IDs' video output, with no condition on delivery, tier or duration. Poyo.ai does not say which ID its route calls.",
	sections: [
		{
			from: "Model ID veo-3.1-generate-001",
			to: "Prompt languages",
			sha256: "08de7c0a5421f93e79cf9a7bbb2ec6f8a77cf1a1e5a819509feec73b55794394",
		},
		{
			from: "Model ID veo-3.1-fast-generate-001",
			to: "Prompt languages",
			sha256: "77124967336c2cb8553e0ad135d01457ddaebfb3788a1d04879c59788c588a1c",
		},
		{
			from: "Model ID veo-3.1-lite-generate-001",
			to: "Prompt languages",
			sha256: "5ba72f3e1ce444af94243406b9160bed625e47d01b426467c1945f9d444a8803",
		},
	],
};

// Poyo.ai's rendered Omni Flash page answers "What is Omni Flash?" with Google's model and lists its
// provider as "Google Gemini Omni" in its comparison table, read on 2026-12-10 and again at the same
// digests that day. Its llms.txt and docs page name no maker.
const poyoOmniFlash: QuotedSource = {
	url: "https://poyo.ai/models/omni-flash",
	read: "2026-12-10",
	quote: "Omni Flash is commonly used to refer to Google's Gemini Omni Flash.",
	sections: [
		{
			from: "Omni Flash is commonly used to refer to",
			to: "The Google DeepMind model card",
			sha256: "8294983708cb5525b28f4b321dc1ed49f0025362e4becebe2f08c3544f58f77a",
		},
		{
			from: "Omni Flash vs Veo 3.1 vs Seedance 2.0",
			to: "Best For",
			sha256: "836701b4cb4807584aad9f1f5e5b0424f2c6b46e886577748ad04311065ca1de",
		},
	],
};

// Google's text-to-video page lists the three Gemini Omni IDs and, under "Generate videos using
// Gemini Omni", states MP4 for inline delivery. Its sections run from the model list to the prompt
// guide, from the inline-delivery sentence to "Unlike text or audio deltas", and over the output
// resolutions, read on 2026-12-10 and again at the same digests that day. The quote keeps the
// page's own `&quot;` entities, since drift reads text with markup removed, not decoded.
const vertexGeminiOmni: MakerSource = {
	url: "https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/video/generate-videos-from-text",
	read: "2026-12-10",
	quote:
		"When inline delivery is used, video output is returned as a base64-encoded byte string alongside &quot;mime_type&quot;: &quot;video/mp4&quot;",
	covers:
		'Inline delivery ("delivery": "inline") of gemini-omni-flash-preview, gemini-omni-1.2-flash and gemini-omni-1.1-flash-preview, in prose. For URI delivery to Cloud Storage only the example responses show video/mp4 and an .mp4 URI. It names no tier: gemini-omni-flash-preview "only supports "720p"", and the other two IDs offer 360p, 720p, 1080p and 4k. Poyo.ai offers 720p, 1080p and 4k and does not say which ID or delivery its route uses, so it is a ceiling for every offered tier.',
	sections: [
		{
			from: "The following models support generating video from a text prompt:",
			to: "For more information about writing effective text prompts",
			sha256: "1e8ba1f87269dd1436c5641f2f3cd0c0641f7d60c052ed5c6b5932c02909c5b2",
		},
		{
			from: "When inline delivery is used, video output is returned",
			to: "Unlike text or audio deltas",
			sha256: "68004742d22188b5852d9ecf741cfff2cd91bd05581bd8da8d2477bc3a52f0dc",
		},
		{
			from: "OUTPUT_RESOLUTION",
			to: "DURATION",
			sha256: "b2d15784d13648f5aa7c049f7f3a8fbc978905f06bed67aa19f43127e084999b",
		},
	],
};

export const exampleContainerReviews: readonly ExampleContainerReview[] = [
	// Poyo.ai's page and OpenAPI name no container. Google states MP4 for every Veo 3.1 ID, a ceiling
	// in the vendor-evidence sense because Poyo.ai does not say its route is Google's, and Lite's
	// check returned an MP4, which contradicts the example and wins for Lite.
	{
		models: ["veo3.1-fast-official", "veo3.1-quality-official", "veo3.1-lite-official"],
		container: "webm",
		example: {
			url: "https://poyo.ai/models/veo-3-1-official/llms.txt",
			sha256: "34386c90c07fc8e793e3cfb89cbeaaeba87ae50388138b888dc392660d0cca04",
			file: "examples-fast-nyc-output.webm",
		},
		docs: {
			url: "https://docs.poyo.ai/api-manual/video-series/veo-3-1-official.md",
			sha256: "e73e8c3d5e7d073b2be127dd706bd45dae8abd209d45bbf077e4422a897e4fc5",
		},
		stated: { container: "mp4", maker: "Google", sources: [vertexVeo31] },
		checks: [
			{
				model: "veo3.1-lite-official",
				record: "97ca205014026f88c70553b131c47cfcd5191bf0ff7f6b8a947807d2fb610049",
				clip: "1b4cab7eff70c6e341d3932ca7027399951ed319080aee60100edcd41d47543f",
				container: "mp4",
			},
		],
		reviewed: "2026-12-10",
	},
	// Poyo.ai's page and OpenAPI name no container, and its llms.txt names no maker. Its rendered
	// page names Google's Gemini Omni Flash, and Google states MP4 for Gemini Omni's inline delivery,
	// a ceiling like Veo's: Poyo.ai does not say its route returns Google's file.
	{
		models: ["omni-flash"],
		container: "webm",
		example: {
			url: "https://poyo.ai/models/omni-flash/llms.txt",
			sha256: "a710eb2c2b4a07fadc06cc565acce9cae718231ca6e2a606e6e8b54b7c4b219f",
			file: "official-bird-output.webm",
		},
		docs: {
			url: "https://docs.poyo.ai/api-manual/video-series/omni-flash.md",
			sha256: "7c91129a9f2fe43953cc2738d27ee2eb296e5aa2aebd556398a2d0f88c67dc7e",
		},
		stated: {
			container: "mp4",
			maker: "Google",
			named: poyoOmniFlash,
			sources: [vertexGeminiOmni],
		},
		checks: [],
		reviewed: "2026-12-10",
	},
];

/**
 * Why a review does not lift one model's example hold, or null. The bound model page must still
 * hash to the digest the review read, so a re-pinned example is held again until a review reads it,
 * and each check it cites must be that model's committed MP4 record of the named clip.
 */
export function exampleContainerProblem(
	review: ExampleContainerReview,
	model: string,
	container: string,
	pageSha256: string | undefined,
	records: readonly CheckRecord[] = containerCheckRecords,
) {
	if (!review.models.includes(model) || review.container !== container)
		return "the review covers another model or container";
	if (review.example.sha256 !== pageSha256) return "the model page changed since the review";
	for (const check of review.checks) {
		const record = records.find((candidate) => candidate.model === check.model);
		if (
			!review.models.includes(check.model) ||
			!record ||
			containerCheckDigest(record) !== check.record ||
			record.outcome !== "mp4" ||
			record.download?.status !== 200 ||
			record.download.contentType !== "video/mp4" ||
			record.download.sha256 !== check.clip ||
			record.file.sha256 !== check.clip ||
			!["isom", "mp41", "mp42"].includes(record.file.brand)
		)
			return "a cited check does not show its MP4";
	}
	return null;
}

/**
 * The review that lifts one model's example hold, or undefined. `pinned` gives the digest Siluet
 * pins now for a model page's URL.
 */
export const exampleContainerReview = (
	model: string,
	container: string,
	pinned: (url: string) => string | undefined,
) =>
	exampleContainerReviews.find(
		(review) =>
			exampleContainerProblem(review, model, container, pinned(review.example.url)) === null,
	);

/** Review's sentence on a lifted model's output container, beside the one-video sentence. */
export function exampleContainerStatement(review: ExampleContainerReview, model: string) {
	const record = checkRecord(review, model);
	return [
		"Poyo.ai does not state this model's file format, and its example output is a WebM file.",
		...(record
			? [
					`Siluet's check of this model on ${record.date}, ${checkedRequest(record)}, returned an MP4.`,
				]
			: []),
		...(review.stated
			? [
					`${review.stated.maker} documents MP4 for this model family, but Poyo.ai does not confirm that its route returns ${review.stated.maker}'s file.`,
				]
			: []),
		"If Poyo.ai returns another format, Gallery saves nothing, and Poyo.ai may still charge for it.",
	].join(" ");
}

/**
 * Review's scope for a model checked here, in place of "This model was not tested individually."
 * on its same-path sentence: the family's verified representative stays the one named, and the
 * check counts for its file format on the one request it ran. Undefined for an unchecked model.
 */
export function exampleContainerCheckScope(review: ExampleContainerReview, model: string) {
	const record = checkRecord(review, model);
	return record
		? `This model's options were not tested individually. Siluet checked only its file format, on ${checkedRequest(record)}.`
		: undefined;
}

const checkRecord = (review: ExampleContainerReview, model: string) =>
	review.checks.some((entry) => entry.model === model)
		? containerCheckRecords.find((record) => record.model === model)
		: undefined;

/** The one request a check ran, as its recorded body sent it. */
function checkedRequest({ request: { body } }: CheckRecord) {
	const { duration, resolution, aspect_ratio, sound } = body.input;
	return `one ${duration}-second ${resolution} ${aspect_ratio} request ${sound ? "with" : "without"} sound`;
}
