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
		/**
		 * A marker that repeats on the page is read only from `within.from` to the next `within.to`,
		 * such as the next model's heading.
		 */
		readonly within?: { readonly from: string; readonly to: string };
		readonly from: string;
		readonly to: string;
		readonly sha256: string;
	}[];
};

/** A model maker's page stating an output container, and what that statement covers. */
export type MakerSource = QuotedSource & {
	/** The operations the page's statement covers per model: Review cites it for these alone. */
	readonly operations: Readonly<Record<string, readonly string[]>>;
	/** The delivery modes, IDs and tiers the statement covers, and what it leaves open. */
	readonly covers: string;
};

/** A recorded check of one exact model whose file shows the container the example does not. */
export type ContainerCheck = {
	readonly model: string;
	/** The one operation the check's request ran: Review cites it for that operation alone. */
	readonly operation: "text-to-video";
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
		/** Review's sentence on what the maker documents, worded as far as its sources go. */
		readonly sentence: string;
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

// Google's Veo 3.1 page lists three model IDs. Under each, its capabilities support text to video,
// image to video and first and last frame, and reference images on all but Lite, and its video
// specifications say "Supported MIME types: video/mp4". Lite's Modalities row says "Image Not
// supported", against its own capabilities. Each ID is read by three sections, its modalities, its
// capabilities and that MIME line, each only from its own model ID to the next, so quotas and
// consumption options outside them never drift and a row missing under one ID is never read from
// another's. All nine section digests matched at the new URL on 2026-12-10.
const veoIds = ["veo-3.1-generate-001", "veo-3.1-fast-generate-001", "veo-3.1-lite-generate-001"];
const veoSections: Record<string, { modalities: string; capabilities: string }> = {
	"veo-3.1-generate-001": {
		modalities: "99bbdc1dc7f54f8acaa985d57dbaf54433edf8f4ac7da1512c383d05eaf739a0",
		capabilities: "6f131d7b527bfd389a1d7b9bcca38b5a06de67175931b91189af793b8c69350a",
	},
	"veo-3.1-fast-generate-001": {
		modalities: "99bbdc1dc7f54f8acaa985d57dbaf54433edf8f4ac7da1512c383d05eaf739a0",
		capabilities: "6f131d7b527bfd389a1d7b9bcca38b5a06de67175931b91189af793b8c69350a",
	},
	"veo-3.1-lite-generate-001": {
		modalities: "1c3141be4ea1f30081cbf6c9493dca9cbac0ce4c4e411a3b5210f04ce7fbfde7",
		capabilities: "d7ed4ba42fe9c670f1548e4a6f9fede101fad7ea3fbdc89e17dfd9f50fb6cdf1",
	},
};
const veoOperations = [
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
	"reference-to-video",
];
export const vertexVeo31: MakerSource = {
	url: "https://docs.cloud.google.com/gemini/platform/models/veo/3-1-generate",
	read: "2026-12-10",
	quote: "Supported MIME types: video/mp4",
	// Each Poyo.ai ID by the Google ID its name matches.
	operations: {
		"veo3.1-quality-official": veoOperations,
		"veo3.1-fast-official": veoOperations,
		"veo3.1-lite-official": ["text-to-video"],
	},
	covers:
		'Each of the three IDs\' video output, whatever its input, with no condition on delivery, tier or duration. veo-3.1-generate-001 and veo-3.1-fast-generate-001 support text to video, image to video, first and last frame and reference images. For veo-3.1-lite-generate-001 the page contradicts itself: its Modalities row says "Image Not supported" while its capabilities list image to video and first and last frame, and it says "Use reference images Not supported", so it covers Lite\'s text to video alone until the page agrees with itself. Poyo.ai does not say which ID its route calls.',
	sections: veoIds.flatMap((id) => {
		const within = { from: `Model ID ${id}`, to: "Model ID " };
		return [
			{ within, from: "Modalities", to: "Capabilities", sha256: veoSections[id].modalities },
			{
				within,
				from: "Capabilities",
				to: "Consumption options",
				sha256: veoSections[id].capabilities,
			},
			{
				within,
				from: "Supported MIME types",
				to: "Prompt languages",
				sha256: "b5292aea29a941d01c4b2099eca1d62920ac84a0caf1355d67f320763c815bcb",
			},
		];
	}),
};

// Poyo.ai's rendered Omni Flash page answers "What is Omni Flash?" with Google's model and lists its
// provider as "Google Gemini Omni" in its comparison table's Provider row, read on 2026-12-10 and
// again at the same digests that day. Its llms.txt and docs page name no maker.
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
			from: "Provider Google Gemini Omni",
			to: "Best For",
			sha256: "f1388bce8f9bd3d4a75adc8f614054d51f7358103730f13c038e434401d39e80",
		},
	],
};

// Google's text-to-video page lists the three Gemini Omni IDs and, under "Generate videos using
// Gemini Omni", states MP4 for inline delivery. Its sections run over the Gemini Omni model list (from
// its intro sentence to the Veo list's heading, the page's inline style rule not being text), over
// the whole delivery passage from the URI-delivery paragraph to "For more information about using
// Gemini Omni", so a statement on either delivery is drift, and over the output resolutions, read on
// 2026-12-11 after the page moved. Only punctuation changed in the delivery passage. The quote keeps
// the page's own `&quot;` entities, since drift reads text with markup removed, not decoded. The page covers
// text to video alone.
const vertexGeminiOmni: MakerSource = {
	url: "https://docs.cloud.google.com/gemini/platform/models/video/generate-videos-from-text",
	read: "2026-12-11",
	quote:
		"When inline delivery is used, video output is returned as a base64-encoded byte string alongside &quot;mime_type&quot;: &quot;video/mp4&quot;",
	operations: { "omni-flash": ["text-to-video"] },
	covers:
		'Text to video by inline delivery ("delivery": "inline") of gemini-omni-flash-preview, gemini-omni-1.2-flash and gemini-omni-1.1-flash-preview, in prose. For URI delivery to Cloud Storage only the example responses show video/mp4 and an .mp4 URI. It names no tier: gemini-omni-flash-preview "only supports "720p"", and the other two IDs offer 360p, 720p, 1080p and 4k. Poyo.ai offers 720p, 1080p and 4k and does not say which ID or delivery its route uses, so it is a ceiling for every offered tier.',
	sections: [
		{
			from: "The following models support generating video from a text prompt:",
			to: "Veo Click to expand supported models",
			sha256: "8144ad51f5e20f15e5d9ab69879f830ece9feca8c521dfaea2286cacba25a82d",
		},
		{
			from: "When you configure &quot;delivery&quot;: &quot;uri&quot;",
			to: "For more information about using Gemini Omni",
			sha256: "ac666aedfad0c8e6b62def8e2abaec708b6ba4e56c57c5d260cfa75a5c28418a",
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
	// check returned an MP4, which contradicts the example and wins for Lite. Google's page covers
	// Lite's text to video alone, so Lite's frame keys keep their WebM hold.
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
			sha256: "22016a650e0cec0ba093b9b38718b236880506c507f6e679abe7da9a50cce1e2",
		},
		stated: {
			container: "mp4",
			maker: "Google",
			sentence:
				"Google documents MP4 for this model family, but Poyo.ai does not confirm that its route returns Google's file.",
			sources: [vertexVeo31],
		},
		checks: [
			{
				model: "veo3.1-lite-official",
				operation: "text-to-video",
				record: "97ca205014026f88c70553b131c47cfcd5191bf0ff7f6b8a947807d2fb610049",
				clip: "1b4cab7eff70c6e341d3932ca7027399951ed319080aee60100edcd41d47543f",
				container: "mp4",
			},
		],
		reviewed: "2026-12-10",
	},
	// Poyo.ai's page and OpenAPI name no container, and its llms.txt names no maker. Its rendered
	// page names Google's Gemini Omni Flash, and Google states MP4 for Gemini Omni's inline delivery
	// on text to video, a ceiling like Veo's: Poyo.ai does not say its route returns Google's file.
	// Its frame and reference keys have no such statement, so their example hold stays.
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
			sentence:
				"Poyo.ai's page says Omni Flash commonly refers to Google's Gemini Omni Flash, and Google documents MP4 for that model's inline delivery; Poyo.ai does not confirm which model ID or delivery its route uses, or that it returns Google's file.",
			named: poyoOmniFlash,
			sources: [vertexGeminiOmni],
		},
		checks: [],
		reviewed: "2026-12-10",
	},
];

/**
 * The evidence a review cites for one model's operation: the maker's sources that cover the
 * operation, and the check of that exact model, if it ran that operation.
 */
function evidence(review: ExampleContainerReview, model: string, operation: string) {
	const sources = (review.stated?.sources ?? []).filter((source) =>
		source.operations[model]?.includes(operation),
	);
	const check = review.checks.find(
		(entry) => entry.model === model && entry.operation === operation,
	);
	return { sources, check };
}

/**
 * Why a review does not lift one model's example hold on an operation, or null. The bound model
 * page must still hash to the digest the review read, so a re-pinned example is held again until a
 * review reads it, a maker's source or a check must cover the operation, and each check it cites
 * must be that model's committed MP4 record of the named clip, from a request with no image input.
 */
export function exampleContainerProblem(
	review: ExampleContainerReview,
	model: string,
	operation: string,
	container: string,
	pageSha256: string | undefined,
	records: readonly CheckRecord[] = containerCheckRecords,
) {
	if (!review.models.includes(model) || review.container !== container)
		return "the review covers another model or container";
	if (review.example.sha256 !== pageSha256) return "the model page changed since the review";
	const { sources, check } = evidence(review, model, operation);
	if (!sources.length && !check) return "no source or check covers the operation";
	for (const check of review.checks) {
		const record = records.find((candidate) => candidate.model === check.model);
		if (
			!review.models.includes(check.model) ||
			!record ||
			containerCheckDigest(record) !== check.record ||
			Object.keys(record.request.body.input).some((field) => /image|video|frame/.test(field)) ||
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
 * The review that lifts one model's example hold on an operation, or undefined. `pinned` gives the
 * digest Siluet pins now for a model page's URL.
 */
export const exampleContainerReview = (
	model: string,
	operation: string,
	container: string,
	pinned: (url: string) => string | undefined,
) =>
	exampleContainerReviews.find(
		(review) =>
			exampleContainerProblem(review, model, operation, container, pinned(review.example.url)) ===
			null,
	);

/**
 * Review's sentence on a lifted operation's output container, beside the one-video sentence. It
 * cites only the check and the maker's sources that cover the operation.
 */
export function exampleContainerStatement(
	review: ExampleContainerReview,
	model: string,
	operation: string,
) {
	const { sources, check } = evidence(review, model, operation);
	const record = check && checkRecord(check.model);
	return [
		"Poyo.ai does not state this model's file format, and its example output is a WebM file.",
		...(record
			? [
					`Siluet's check of this model on ${record.date}, ${checkedRequest(record)}, returned an MP4.`,
				]
			: []),
		...(review.stated && sources.length ? [review.stated.sentence] : []),
		"If Poyo.ai returns another format, Gallery saves nothing, and Poyo.ai may still charge for it.",
	].join(" ");
}

/**
 * Review's scope for an operation checked here, in place of "This model was not tested
 * individually." on its same-path sentence: the family's verified representative stays the one
 * named, and the check counts for its file format on the one request it ran. Undefined for an
 * operation no check ran.
 */
export function exampleContainerCheckScope(
	review: ExampleContainerReview,
	model: string,
	operation: string,
) {
	const { check } = evidence(review, model, operation);
	const record = check && checkRecord(check.model);
	return record
		? `This model's options were not tested individually. Siluet checked only its file format, on ${checkedRequest(record)}.`
		: undefined;
}

const checkRecord = (model: string) =>
	containerCheckRecords.find((record) => record.model === model);

/** The one text-to-video request a check ran, as its recorded body sent it. */
function checkedRequest({ request: { body } }: CheckRecord) {
	const { duration, resolution, aspect_ratio, sound } = body.input;
	return `one ${duration}-second ${resolution} ${aspect_ratio} text-to-video request ${sound ? "with" : "without"} sound`;
}
