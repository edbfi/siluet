import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import {
	type QueueKey,
	type RecordedVideoField,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../shared/media-catalog/queue-row";
import {
	toapisVideoRows,
	type wanFrameComposers,
} from "../../../shared/media-catalog/toapis-video-rows";
import { rectangular } from "../../../shared/video-studio/cells";
import {
	seedanceMediaWires,
	seedanceReferenceKind,
	seedanceSlotMedium,
} from "../../../shared/video-studio/seedance-references";
import { containerNotes } from "./container-notes";
import { countNotes } from "./count-notes";
import inventory from "./video-rows-inventory.json";

// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation
const page = {
	accessed: "2026-12-09",
	sha256: "8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950",
};

const miniContract = {
	page,
	accountRegion: true,
	save: { seconds: 15, basis: "provider", quote: "4-15 seconds" },
	count: null,
	// The page explicitly documents the platform flag and the last-frame default.
	fixed: { disable_nsfw: false, return_last_frame: false },
	d4: { d4: "declared" },
	formats: ["mp4"],
	rateKey: "seedance-2-mini",
	basis: page.sha256,
} as const;

// Each image role is explicit on the pinned page. The shared rows hold their order and choices.
const roleQuotes = {
	start: "`first_frame` for first-frame image-to-video",
	end: "`first_frame` + `last_frame` for first-last-frame video generation",
} as const;

// Every offered ratio works at both tiers. The composer needs only its two enum lists;
// coverage and the signed contract enumerate their cells here.
const miniFields = toapisVideoRows[0].fields;
const miniFrameCells = rectangular({
	aspect_ratio: miniFields[2].values,
	resolution: miniFields[1].values,
});
function referenceWire(key: Readonly<Record<string, unknown>>) {
	const medium = seedanceSlotMedium(seedanceReferenceKind(key) ?? "image", 1);
	const { wire, documentedMax } = seedanceMediaWires[medium === "video" ? "video" : "image"];
	return { wire, documentedMax } as const;
}
// A reference row offers its own tiers and ratios; image-and-audio narrows them to one cell.
const cellsOf = (fields: readonly { wire: string; values?: readonly unknown[] }[]) => {
	const values = (wire: string) =>
		(fields.find((field) => field.wire === wire)?.values ?? []) as readonly string[];
	return rectangular({ aspect_ratio: values("aspect_ratio"), resolution: values("resolution") });
};

/**
 * The G11a admission review's three text-to-video pages, read 2026-12-08. Each sends
 * `disable_nsfw: false`: 2.5 flash documents it with the eligibility condition (132–141); the Ext
 * pages document no D4 field, so their rows are open-absent with ToAPIs' disclosure. None states a
 * count, so each binds its reviewed one-output note.
 */
const admitted = (
	model: string,
	sha256: string,
	save: { seconds: number; quote: string },
	contract: Pick<
		VideoQueueRow,
		"fixed" | "d4" | "recorded" | "recovery" | "submitObjects" | "submitStatuses"
	> & {
		accountRegion?: true;
		accessed?: string;
		/** The page states no container: a reviewed note on a paid check settles it (rule 3). */
		containerChecked?: true;
		/** The page states one output itself, so no one-output note binds it (decision 1). */
		countStated?: true;
	},
) => {
	const note = countNotes.find((candidate) => candidate.model === model);
	const container = containerNotes.find((candidate) => candidate.model === model);
	return {
		page: { accessed: contract.accessed ?? "2026-12-09", sha256 },
		...(contract.accountRegion && { accountRegion: true as const }),
		save: { ...save, basis: "provider" as const },
		count: null,
		// The page states no count: without its reviewed note the row is held for count.
		...(!contract.countStated && {
			countNote: note ? { page: note.page, statusGuide: note.statusGuide } : null,
		}),
		...(contract.containerChecked && {
			containerNote: container
				? {
						record: container.record,
						page: container.page,
						statusGuide: container.statusGuide,
						...(container.recordRanUnder && { recordRanUnder: container.recordRanUnder }),
						...(container.rule7 && { rule7: container.rule7 }),
					}
				: null,
		}),
		...(contract.recovery && { recovery: contract.recovery }),
		...(contract.submitObjects && { submitObjects: contract.submitObjects }),
		...(contract.submitStatuses && { submitStatuses: contract.submitStatuses }),
		fixed: contract.fixed,
		recorded: contract.recorded,
		d4: contract.d4,
		formats: ["mp4"],
		rateKey: model,
		basis: sha256,
	} satisfies Omit<VideoQueueRow, "key" | "prompt" | "fields" | "combinations" | "contract">;
};

// Platform fields every admitted page documents, at the given lines. The body builder leaves all
// three out; the provider adapter then adds Siluet's own business ID at dispatch.
type Cite = readonly [line: number, quote: string];
const platform = (callback: Cite, trace: Cite, business: Cite): RecordedVideoField[] => [
	{
		wire: "callback_url",
		type: "string",
		reason: "callback",
		line: callback[0],
		quote: callback[1],
	},
	{ wire: "trace_id", type: "string", reason: "trace", line: trace[0], quote: trace[1] },
	{
		wire: "client_business_id",
		type: "string",
		reason: "business identifier",
		line: business[0],
		quote: business[1],
	},
];
// Both Ext pages word these three the same way.
const extPlatform = (callback: number, business: number, trace: number) =>
	platform(
		[callback, "ToAPIs task completion callback URL."],
		[trace, "Custom trace ID for request tracking."],
		[business, "Your order number or business task ID."],
	);
// The Ext pages' compatible names for `seconds` and `size`, never sent beside them. Each takes the
// domain and default its canonical field states on the same line.
const extAliases = (
	duration: { line: number; max: number; default: number; quote: string },
	ratio: { line: number; values: readonly string[]; quote: string },
): RecordedVideoField[] => [
	{
		wire: "duration",
		type: "integer",
		default: duration.default,
		range: { min: 4, max: duration.max },
		reason: "alias",
		line: duration.line,
		quote: duration.quote,
	},
	{
		wire: "aspect_ratio",
		type: "string",
		default: "16:9",
		values: ratio.values,
		reason: "alias",
		line: ratio.line,
		quote: ratio.quote,
	},
];
// A shared cap is the model-wide item limit that a section other than the field's own states.
const media = (
	wire: string,
	type: RecordedVideoField["type"],
	line: number,
	quote: string,
	maxItems?: number,
	cap?: Cite,
): RecordedVideoField => ({
	wire,
	type,
	...(maxItems !== undefined && { maxItems }),
	...(cap && { cap: { line: cap[0], quote: cap[1] } }),
	reason: "another operation's media",
	line,
	quote,
});

/**
 * Wan 3.0 (G11a Wan 3.0 amendment): one page, schema and descriptor shape for both IDs (11, 49).
 * The page names no `client_business_id`, so recovery is uncorrelated (decision 2). Its
 * acknowledgement `object` is "usually" `generation.task` (359), and each paid check was
 * acknowledged with `video`, so both are accepted. No page line states the container: each ID's
 * own check settled MP4. `disable_nsfw` is declared with eligibility wording (163–172).
 */
const wanContract = (model: string) =>
	admitted(
		model,
		"1b65e95d8b79a23028fff546ce7c2b5de257899ae7000ada8efe297502f08c89",
		{ seconds: 30, quote: "Output duration, supports `2` to `30` seconds." },
		{
			fixed: { disable_nsfw: false },
			d4: { d4: "declared" },
			accountRegion: true,
			containerChecked: true,
			recovery: "uncorrelated",
			submitObjects: ["video", "generation.task"],
			recorded: [
				{
					wire: "seconds",
					type: "integer",
					default: 5,
					range: { min: 2, max: 30 },
					reason: "alias",
					line: 61,
					quote:
						"Output duration, supports `2` to `30` seconds. Pass `-1` for smart duration to let the model decide the output length automatically (when reference videos are used, output duration plus total reference video duration cannot exceed 30 seconds). Compatible alias: `seconds` (conflicting values return `400`).",
				},
				{
					wire: "aspect_ratio",
					type: "string",
					default: "adaptive",
					values: ["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
					reason: "alias",
					line: 77,
					quote: "The compatible field `aspect_ratio` can also be used (`ratio` takes precedence).",
				},
				{
					wire: "generate_audio",
					type: "boolean",
					default: true,
					reason: "alias",
					line: 89,
					quote:
						"Whether to generate audio. Enabled by default. Compatible alias: `generate_audio` (conflicting values return `400`).",
				},
				media("image_with_roles", "object[]", 111, "Role-annotated image/video input array."),
				media(
					"reference_images",
					"string[]",
					120,
					"Array of reference image URLs, up to `10` images.",
					10,
				),
				media("video_list", "object[]", 126, "Array of reference videos, up to `5` clips", 5),
				media("audio_with_roles", "object[]", 138, "Array of reference audio, up to `5` clips", 5),
				media("metadata.media", "object[]", 145, "the native `metadata.media` multimodal array"),
			],
		},
	);

/**
 * Grok Video 1.5 (rule 3): no `client_business_id`, so recovery is uncorrelated (decision 2); the
 * acknowledgement's `object` is `generation.task` (193) and the page links the status guide (232).
 * Its own paid check settled MP4. `disable_nsfw` is declared with eligibility wording (92–101).
 */
// https://docs.toapis.com/docs/en/api-reference/videos/grok-video-1.5/generation
const grokContract = admitted(
	"grok-video-1.5",
	"d1d173d17c0b03925b2498f3cac7d50c0520965dddfeda8d16ce20873e573089",
	{
		seconds: 15,
		quote:
			"Supported range is `1`–`15` seconds; the available maximum depends on the selected mode and account tier.",
	},
	{
		// Text mode is set explicitly, as the page asks of new requests (25, 50–52).
		fixed: { video_generation_mode: "text_to_video", disable_nsfw: false },
		d4: { d4: "declared" },
		accountRegion: true,
		containerChecked: true,
		recovery: "uncorrelated",
		submitObjects: ["generation.task"],
		recorded: [
			media("image", "string", 56, "One first-frame URL."),
			media("input_reference", "string", 62, "String alias for the first-frame URL."),
			media("last_frame", "string", 66, "Last-frame URL."),
			media("reference_images", "array", 70, "1-7 reference URLs", 7),
		],
	},
);

/**
 * The MiniMax H3 family (rule 3): one page for four IDs, each with `client_business_id` lookup on
 * the status route (158–160) and a `generation.task` acknowledgement (306–312, 328). Each ID's own
 * paid check settled MP4. `disable_nsfw` is declared with eligibility wording (186–197). Max alone
 * takes `metadata.extra.prompt_expansion_mode` (172–180) and refuses `seed` (156).
 */
// https://docs.toapis.com/docs/en/api-reference/videos/minimax-h3/generation
const h3Contract = (model: string, minSeconds: number) => {
	const max = model === "MiniMax-H3-Max";
	return admitted(
		model,
		"82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3",
		{
			seconds: 15,
			quote: max
				? "`MiniMax-H3-Max` and `MiniMax-H3-Max-Turbo` accept integer values from `5` through `15`."
				: "`MiniMax-H3`, `MiniMax-H3-Highspeed`, and `MiniMax-H3-Lite` accept `4` through `15`",
		},
		{
			fixed: { disable_nsfw: false },
			d4: { d4: "declared" },
			accountRegion: true,
			containerChecked: true,
			recorded: [
				{
					wire: "seconds",
					type: "integer",
					default: 5,
					range: { min: minSeconds, max: 15 },
					reason: "alias",
					line: 52,
					quote: "Compatible `seconds` string/integer alias is also accepted.",
				},
				media("image_urls", "string[]", 83, "Image URL array for compatibility."),
				media("image_with_roles", "array", 95, "Images with explicit roles."),
				media(
					"video_with_roles",
					"array",
					114,
					"Reference videos for multimodal reference mode, up to `3` videos.",
					3,
				),
				media(
					"audio_with_roles",
					"array",
					132,
					"Reference audio for multimodal reference mode, up to `3` audio files.",
					3,
				),
				...(max
					? [
							{
								wire: "seed",
								type: "integer",
								reason: "not this model",
								line: 156,
								quote:
									"Optional random seed for reproducible generation (supported on `MiniMax-H3`, `MiniMax-H3-Highspeed`, and `MiniMax-H3-Lite`; also accepted under `metadata.seed`).",
							} as const,
						]
					: []),
				// The page documents no trace ID.
				{
					wire: "client_business_id",
					type: "string",
					reason: "business identifier",
					line: 160,
					quote: "Your business identifier, such as an order or transaction ID.",
				},
				{
					wire: "callback_url",
					type: "string",
					reason: "callback",
					line: 164,
					quote: "ToAPIs task-completion callback URL.",
				},
				max
					? {
							wire: "metadata.extra.prompt_expansion_mode",
							type: "string",
							default: "balanced",
							values: ["disabled", "balanced", "quality"],
							// A nested object the family has not qualified.
							reason: "held",
							line: 172,
							quote: "Controls how the model expands your prompt before generation:",
						}
					: {
							wire: "metadata",
							type: "object",
							reason: "not this model",
							line: 180,
							quote:
								"Do not send it with `MiniMax-H3`, `MiniMax-H3-Highspeed`, or `MiniMax-H3-Lite`, which do not accept `extra`.",
						},
			],
		},
	);
};

/**
 * HappyHorse 1.1 (rule 3): no `client_business_id`, so recovery is uncorrelated (decision 2); the
 * acknowledgement's `object` is `video` (222, example 256), with `generation.task` on polling, and
 * the page names the status route (242–248). Its own paid check settled MP4. The page documents no
 * D4 field, so the row is open-absent and sends `disable_nsfw: false` with ToAPIs' disclosure.
 */
// https://docs.toapis.com/docs/en/api-reference/videos/happyhorse/generation
const happyhorseContract = admitted(
	"happyhorse-1.1",
	"6d7f96c2c8f3f757532594ec194f149438f6e24a2e3db157c99f5346bb14a093",
	{ seconds: 15, quote: "Video duration in seconds. Valid range: `3` to `15`." },
	{
		// The mode is set explicitly: omitted, the server detects it from the media (13, 37–47).
		fixed: { action: "text-to-video", disable_nsfw: false },
		d4: { d4: "open-absent" },
		containerChecked: true,
		recovery: "uncorrelated",
		submitObjects: ["video"],
		recorded: [
			media("image_urls", "string[]", 57, "First-frame image URL for image-to-video."),
			media("reference_images", "string[]", 69, "Reference image URLs.", 9, [
				71,
				"Required for `reference-to-video`, with `1` to `9` images.",
			]),
			media("url", "string", 77, "Public HTTP(S) input video URL for video editing"),
			{
				wire: "audio_setting",
				type: "string",
				default: "auto",
				values: ["auto", "origin"],
				reason: "another operation's option",
				line: 85,
				quote: "Audio control for video editing. Only applies when `action=video-edit`.",
			},
			{
				wire: "seconds",
				type: "integer",
				default: 5,
				range: { min: 3, max: 15 },
				reason: "alias",
				line: 95,
				quote:
					"Video duration in seconds. Valid range: `3` to `15`. Compatible fields `seconds` and `metadata.duration` are also accepted.",
			},
			{
				wire: "size",
				type: "string",
				default: "16:9",
				reason: "alias",
				line: 124,
				quote:
					"Compatible fields `size`, `metadata.aspect_ratio`, and `metadata.size` are also accepted.",
			},
			{
				wire: "metadata",
				type: "object",
				reason: "alias",
				line: 128,
				quote:
					"Random seed for reproducible generation, integer `0` to `2147483647` (use `metadata.seed` if passing `0` explicitly).",
			},
		],
	},
);

/**
 * Gemini Omni Flash Official and 1.1 (rule 3): no `client_business_id`, so recovery is uncorrelated
 * (decision 2); the acknowledgement's `object` is `video` with a matching `task_id` (1.0 85–95, 1.1
 * 88–98), and each page names the status route. Each states one output: "Only a single candidate
 * video is generated" (1.0 81, 1.1 82). Each ID's own paid check settled MP4. Neither page
 * documents a D4 field, so both rows are open-absent and send `disable_nsfw: false`.
 */
const geminiContract = (
	model: string,
	sha256: string,
	lines: { images: number; videos: number; metadata: number },
	fixed: Readonly<Record<string, string>> = {},
) =>
	admitted(
		model,
		sha256,
		{ seconds: 10, quote: "Video duration in seconds, integer `3`-`10`." },
		{
			fixed: { ...fixed, disable_nsfw: false },
			d4: { d4: "open-absent" },
			containerChecked: true,
			countStated: true,
			recovery: "uncorrelated",
			submitObjects: ["video"],
			recorded: [
				media("image_urls", "string[]", lines.images, "Optional reference image URL array", 10),
				media("video_list", "object[]", lines.videos, "Optional input videos", 3),
				// Numbers, an interaction ID and the task mode: a nested object the family has not qualified.
				{
					wire: "metadata",
					type: "object",
					reason: "held",
					line: lines.metadata,
					quote: "Optional model generation controls.",
				},
			],
		},
	);

/**
 * Vidu Q3 Pro and Turbo (rule 5, batch 2): one page, no `client_business_id`, so recovery is
 * uncorrelated (decision 2); the acknowledgement's `object` is "usually" `generation.task` (199),
 * and each paid check was acknowledged with `video`, so both are accepted. The page links the
 * status guide (293). Each ID's own paid check settled MP4. The page documents no D4 field, so the
 * rows are open-absent and send `disable_nsfw: false` with ToAPIs' disclosure.
 */
// https://docs.toapis.com/docs/en/api-reference/videos/viduq3/generation
const viduContract = (model: string) =>
	admitted(
		model,
		"4580b5cbd9c40eeadccda06936813a4dbc104f6cdfc552dcdce33cdd22f443cb",
		{ seconds: 16, quote: "`viduq3-pro` / `viduq3-turbo`: `1` to `16`" },
		{
			fixed: { disable_nsfw: false },
			d4: { d4: "open-absent" },
			containerChecked: true,
			recovery: "uncorrelated",
			submitObjects: ["video", "generation.task"],
			recorded: [
				{
					wire: "size",
					type: "string",
					default: "16:9",
					reason: "alias",
					line: 74,
					quote: "Video aspect ratio (compatible alias: `size`).",
				},
				media("image_urls", "string[]", 80, "Reference image URL array"),
				{
					wire: "generate_audio",
					type: "boolean",
					default: true,
					reason: "alias",
					line: 97,
					quote: "Whether to enable audio-video output (compatible alias: `generate_audio`).",
				},
				// Subjects, reference videos, motion, background music, voice, audio type, off-peak mode
				// and callback payload (111–169): options the family has not qualified; off-peak waits up
				// to 48 hours (159–165).
				{
					wire: "metadata",
					type: "object",
					reason: "held",
					line: 105,
					quote: "Model extended parameters for optional settings not exposed as top-level fields.",
				},
				{
					wire: "callback_url",
					type: "string",
					reason: "callback",
					line: 173,
					quote: "ToAPIs final Task Webhook.",
				},
			],
		},
	);

/**
 * Legacy Kling (rule 6, batch 2): `kling-v2-6`, `kling-3.0-turbo` and `kling-v3` document only that
 * a task ID returns (11). Each ID's own paid check settled its acknowledgement against criteria
 * kept in its record: `object: "video"`, the exact model, a matching `task_id` and an empty
 * `status`. That label is each ID's submit rule. `kling-v3-omni`'s page says "typically"
 * `generation.task` (214), so it accepts either (rule 5). Every page documents
 * `client_business_id` lookup on the status route and links the status guide, and none documents a
 * D4 field, so the rows are open-absent and send `disable_nsfw: false` with ToAPIs' disclosure.
 */
// Rule 6's recorded criteria: A7, amended to allow the empty status each reply carried.
const legacyStatuses = ["queued", "in_progress", "completed", "failed", ""];
const klingContract = (
	model: string,
	sha256: string,
	save: { seconds: number; quote: string },
	rule: "rule 6" | "rule 5",
	recorded: RecordedVideoField[],
) =>
	admitted(model, sha256, save, {
		fixed: { disable_nsfw: false },
		d4: { d4: "open-absent" },
		containerChecked: true,
		// Rule 6: the label its check recorded, under its criteria A7 and A8. Rule 5: either label.
		...(rule === "rule 6"
			? { submitObjects: ["video"] as const, submitStatuses: legacyStatuses }
			: { submitObjects: ["video", "generation.task"] as const }),
		recorded,
	});
const klingBusiness = (
	line: number,
	quote = "Optional client business ID (such as an order",
): RecordedVideoField => ({
	wire: "client_business_id",
	type: "string",
	reason: "business identifier",
	line,
	quote,
});
// Negative prompt, adherence scale, camera control and, on v3, motion-control masks: a nested
// object the family has not qualified.
const klingMetadata = (line: number): RecordedVideoField => ({
	wire: "metadata",
	type: "object",
	reason: "held",
	line,
	quote: "Extended parameters.",
});
// Multi-shot generation is its own operation (`multi-shot-video-generation`).
const klingMultiShot = (shot: number, type: number, prompts: number): RecordedVideoField[] => [
	{
		wire: "multi_shot",
		type: "boolean",
		default: false,
		reason: "another operation's option",
		line: shot,
		quote: "Enable multi-shot generation (also accepted in `metadata.multi_shot`).",
	},
	{
		wire: "shot_type",
		type: "string",
		values: ["intelligence", "customize"],
		reason: "another operation's option",
		line: type,
		quote: "Multi-shot mode (also accepted in `metadata.shot_type`)",
	},
	media("multi_prompt", "object[]", prompts, "supporting **1 to 6** shots", 6),
];
const klingSave15 = {
	seconds: 15,
	quote:
		"integers `3`–`15` (`3`, `4`, `5`, `6`, `7`, `8`, `9`, `10`, `11`, `12`, `13`, `14`, `15`)",
};
const klingContracts = {
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-v3/generation
	"kling-v3": klingContract(
		"kling-v3",
		"ab1fdbf93bf13b8e3e5f048e19b4abaad488c54cacf096173a8791be972e43c7",
		klingSave15,
		"rule 6",
		[
			klingBusiness(48),
			media("reference_images", "string[]", 80, "Input image URL array"),
			media("image_with_roles", "object[]", 88, "Explicit image-role array"),
			media("video_list", "object[]", 111, "Motion control reference video list"),
			...klingMultiShot(129, 133, 140),
			klingMetadata(162),
		],
	),
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-2-6/generation
	"kling-v2-6": klingContract(
		"kling-v2-6",
		"891de742631e9a53fe5945baa08685d60e614da1da486e3e3268fedcd62ee6d5",
		{ seconds: 10, quote: "Options: `5` or `10`" },
		"rule 6",
		[
			klingBusiness(44),
			media("reference_images", "string[]", 79, "Input image URL array"),
			media("image_with_roles", "object[]", 87, "Explicit image-role array"),
			klingMetadata(124),
		],
	),
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-3.0-turbo/generation
	"kling-3.0-turbo": klingContract(
		"kling-3.0-turbo",
		"7087860c5459df4e82605d1fa696faefce8ca04eadfbe34354b5778112599b4b",
		{ seconds: 15, quote: "Supported values: integers from `3` to `15`." },
		"rule 6",
		[klingBusiness(46), media("reference_images", "string[]", 50, "Optional input images")],
	),
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-v3-omni/generation
	"kling-v3-omni": klingContract(
		"kling-v3-omni",
		"642f5631886542857171423c80f8512e9cb48a136401c7bf63c27d432fe90f6e",
		{ seconds: 15, quote: "Options: integers `3`–`15`" },
		"rule 5",
		[
			klingBusiness(54),
			media("reference_images", "string[]", 94, "Optional shorthand image URL array"),
			media("image_with_roles", "object[]", 98, "Optional role-tagged images."),
			media("video_list", "object[]", 102, "Official Omni reference video list, max 1 video", 1),
			...klingMultiShot(126, 130, 134),
			klingMetadata(142),
		],
	),
};

/**
 * Kling 4.0 and 4.0 Flash (rule 7): each page states the submit object only by its response
 * example, `generation.task` (4.0 197, Flash 170), and each ID's own paid check was acknowledged
 * with `video`, so its text-to-video submit rule accepts either. Each page documents
 * `client_business_id` lookup on the same query endpoint (83) and links the status guide (4.0 207,
 * Flash 180), and neither documents a D4 field, so the rows are open-absent and send
 * `disable_nsfw: false` with ToAPIs' disclosure. `dynamic_range` is sent as `sdr`: `hdr` is 10-bit
 * output Gallery cannot save yet. Flash also sends its only tier, `720p` (45).
 */
const kling4Contract = (
	model: "kling-4.0" | "kling-4.0-flash",
	sha256: string,
	save: { seconds: number; quote: string },
) =>
	admitted(model, sha256, save, {
		fixed: {
			...(model === "kling-4.0-flash" && { resolution: "720p" }),
			dynamic_range: "sdr",
			disable_nsfw: false,
		},
		d4: { d4: "open-absent" },
		containerChecked: true,
		submitObjects: ["video", "generation.task"],
		recorded: [
			media("image_urls", "string[]", 59, "Reference image URL array, at most 10 images.", 10),
			media("video_urls", "string[]", 63, "Reference video URL array, at most 5 videos", 5),
			media("image_with_roles", "object[]", 67, "Each object has `url` and `role`."),
			media("video_with_roles", "object[]", 71, "Each object has `url` and `role`."),
			{
				wire: "metadata",
				type: "object",
				reason: "another operation's option",
				line: 79,
				quote: "Use for reference mode only",
			},
			klingBusiness(83, "Optional client business ID, stored with the task"),
		],
	});

const admittedContracts: Readonly<Record<string, ReturnType<typeof admitted>>> = {
	...klingContracts,
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-4.0/generation
	"kling-4.0": kling4Contract(
		"kling-4.0",
		"de80f88ac622854c553be1fd21f2c6866cb5301c96c24bd0821be4c3054db847",
		{ seconds: 30, quote: "Integer from 3 to 30 seconds." },
	),
	// https://docs.toapis.com/docs/en/api-reference/videos/kling-4.0-flash/generation
	"kling-4.0-flash": kling4Contract(
		"kling-4.0-flash",
		"a8b6dc61d065cf588864d85ee9ca1504912faa28a20de69ccaf754a89b962e43",
		{ seconds: 20, quote: "Integer from 3 to 20 seconds." },
	),
	"viduq3-pro": viduContract("viduq3-pro"),
	"viduq3-turbo": viduContract("viduq3-turbo"),
	// https://docs.toapis.com/docs/en/api-reference/videos/gemini-omni-flash-preview-official/generation
	// Only 720p (62–69).
	"gemini-omni-flash-preview-official": geminiContract(
		"gemini-omni-flash-preview-official",
		"46f7de343bf1e258bace3511a4fa2f20fd0a12f968362e71c17f3daccfcebe45",
		{ images: 73, videos: 77, metadata: 81 },
		{ resolution: "720p" },
	),
	// https://docs.toapis.com/docs/en/api-reference/videos/gemini-omni-1.1-flash-preview-official/generation
	"gemini-omni-1.1-flash-preview-official": geminiContract(
		"gemini-omni-1.1-flash-preview-official",
		"b8c82667793c707b75d3fa378c8c9811e548e0c3e7a7142bbf242489c4e79198",
		{ images: 74, videos: 78, metadata: 82 },
	),
	"happyhorse-1.1": happyhorseContract,
	"MiniMax-H3": h3Contract("MiniMax-H3", 4),
	"MiniMax-H3-Highspeed": h3Contract("MiniMax-H3-Highspeed", 4),
	"MiniMax-H3-Lite": h3Contract("MiniMax-H3-Lite", 4),
	"MiniMax-H3-Max": h3Contract("MiniMax-H3-Max", 5),
	"grok-video-1.5": grokContract,
	// https://docs.toapis.com/docs/en/api-reference/videos/wan2.6/generation
	// Lines 74–90 state output pixels for the separate size input. Lines 271–286
	// show a text request with size and without resolution. Rule 7 binds MP4 and the submit
	// objects for this text key. The measured tier request supplies no explicit-size frame evidence.
	"wan2.6": admitted(
		"wan2.6",
		"a8a3e900f582e23b42b687a8b9fc5a61a35d16dc71e39c80cc6f4080819f90c9",
		{ seconds: 15, quote: "Text-to-video / Image-to-video: integer `2` to `15` seconds" },
		{
			fixed: { disable_nsfw: false },
			d4: { d4: "open-absent" },
			containerChecked: true,
			recovery: "uncorrelated",
			submitObjects: ["video", "generation.task"],
			recorded: [
				{
					wire: "resolution",
					type: "string",
					values: ["720p", "1080p"],
					default: "1080p",
					reason: "held",
					line: 102,
					quote:
						"Default: `1080p` (explicitly passing `resolution` or `size` is recommended to match your billing tier)",
				},
				{
					wire: "aspect_ratio",
					type: "string",
					values: ["16:9", "9:16", "1:1", "4:3", "3:4"],
					reason: "held",
					line: 90,
					quote: "When `resolution` is provided, `resolution` takes precedence.",
				},
				{
					wire: "seconds",
					type: "integer",
					default: 5,
					range: { min: 2, max: 15 },
					reason: "alias",
					line: 114,
					quote: "Compatible alias: `seconds` (passing conflicting values returns `400`)",
				},
				{
					wire: "generate_audio",
					type: "boolean",
					default: true,
					reason: "alias",
					line: 136,
					quote:
						"Whether to generate audio in the video (compatible alias: `generate_audio`; conflicting values return `400`)",
				},
				media(
					"image_urls",
					"string[]",
					61,
					"Reference image URL array for image-to-video mode (only supports 1 image)",
					1,
				),
				...["input_reference", "reference_images", "images", "image"].map(
					(wire): RecordedVideoField => ({
						wire,
						type: "string[]",
						reason: "alias",
						line: 67,
						quote: "Compatible aliases: `input_reference`, `reference_images`, `images`, `image`",
					}),
				),
				{
					wire: "metadata",
					type: "object",
					reason: "held",
					line: 148,
					quote: "Model-specific extended parameters",
				},
				media("metadata.reference_urls", "string[]", 158, "Supports 1 to 3 reference videos", 3),
				{
					wire: "metadata.negative_prompt",
					type: "string",
					reason: "held",
					line: 167,
					quote:
						"Negative prompt — describe content you do not want in the video, maximum **500 characters**",
				},
				{
					wire: "metadata.shot_type",
					type: "string",
					values: ["single", "multi"],
					reason: "held",
					line: 173,
					quote: "Shot type (applies to text-to-video and reference video modes)",
				},
				{
					wire: "metadata.audio_url",
					type: "string",
					reason: "held",
					line: 181,
					quote: "Custom reference audio URL (WAV or MP3, 3-30 seconds, up to 15 MB)",
				},
				{
					wire: "metadata.template",
					type: "string",
					reason: "held",
					line: 185,
					quote: "Video effect template name",
				},
			],
		},
	),
	"wan3.0-video": wanContract("wan3.0-video"),
	"wan3.0-video-prime": wanContract("wan3.0-video-prime"),
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5-flash/generation
	// Re-read 2026-12-11. Only the media durations (80, 84) changed on this text descriptor’s page.
	"seedance-2-5-flash": admitted(
		"seedance-2-5-flash",
		"d75d19fe902677157f00e018592504a3b0842204d18e3d2473d900a09d534f09",
		{ seconds: 30, quote: "The official range is `4`–`30`" },
		{
			accessed: "2026-12-11",
			// MP4 is the documented default (92–94), sent explicitly; the last frame stays off.
			fixed: { output_format: "mp4", return_last_frame: false, disable_nsfw: false },
			d4: { d4: "declared" },
			accountRegion: true,
			recorded: [
				// Text-to-video is the documented default operation (46).
				{
					wire: "video_operation",
					type: "string",
					default: "generate",
					values: ["generate", "edit", "extend"],
					reason: "operation default",
					line: 48,
					quote: "Video operation: `generate`, `edit`, or `extend`.",
				},
				// `image_urls` has no limit of its own; the page's combined limit caps every image.
				media("image_urls", "string[]", 68, "Compatibility image URL array", 10, [
					145,
					"The combined limit is 20 reference items: up to 10 images, 5 videos, and 5 audio clips.",
				]),
				media("image_with_roles", "object[]", 76, "Up to 10 images may be supplied.", 10),
				media("video_with_roles", "object[]", 80, "Up to 5 videos may be supplied.", 5),
				media("audio_with_roles", "object[]", 84, "Up to 5 audio clips may be supplied.", 5),
				// A nested object the family has not qualified.
				{
					wire: "tools",
					type: "array",
					values: [[{ type: "web_search" }]],
					reason: "held",
					line: 120,
					quote: 'The supported value is `[{ "type": "web_search" }]`.',
				},
				...platform(
					[126, "ToAPIs task-completion callback URL."],
					[130, "A caller-supplied tracing ID."],
					[52, "Your order number or internal job ID."],
				),
			],
		},
	),
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-ext/generation
	"seedance-2-ext": admitted(
		"seedance-2-ext",
		"eb54633fa5b94f7897084716bcbb15f4a9dca06615fdd680c1672b8d3c7ffeab",
		{ seconds: 15, quote: "from `4` to `15`" },
		// "Fixed to `720p` (`24 fps`, `mp4`). Other resolutions are rejected." (52)
		{
			fixed: { resolution: "720p", disable_nsfw: false },
			d4: { d4: "open-absent" },
			recorded: [
				...extAliases(
					{
						line: 40,
						max: 15,
						default: 5,
						quote: "from `4` to `15` (default `5`). The compatible field `duration`",
					},
					{
						line: 46,
						values: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"],
						quote:
							"Supported: `16:9`, `9:16`, `4:3`, `3:4`, `1:1`, `21:9` (default `16:9`). The compatible field `aspect_ratio`",
					},
				),
				media("reference_image", "string", 56, "Public URL of a single reference image"),
				media("reference_images", "string[]", 60, "Array of reference image URLs, up to `9`.", 9),
				// The documented alternative has no limit of its own; the combination rules cap images.
				media(
					"image_with_roles",
					"object[]",
					60,
					"You can also use `image_with_roles` with `role` set to `reference_image`.",
					9,
					[79, "| Reference images | Yes | Up to 9 |"],
				),
				...extPlatform(64, 68, 72),
			],
		},
	),
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5-ext/generation
	"seedance-2.5-ext": admitted(
		"seedance-2.5-ext",
		"d2e508dff1dd0961c22fbaf3df124ced76c153bcef965d5816aad1028238a5e6",
		{ seconds: 30, quote: "from `4` to `30`" },
		// The same fixed 720p (56).
		{
			fixed: { resolution: "720p", disable_nsfw: false },
			d4: { d4: "open-absent" },
			recorded: [
				...extAliases(
					{
						line: 40,
						max: 30,
						default: 4,
						quote: "from `4` to `30` (default `4`). The compatible field `duration`",
					},
					{
						line: 50,
						values: ["16:9", "9:16", "4:3", "3:4", "1:1"],
						quote:
							"Supported: `16:9`, `9:16`, `4:3`, `3:4`, `1:1` (default `16:9`). The compatible field `aspect_ratio`",
					},
				),
				media("reference_image", "string", 60, "Public URL of a single reference image"),
				media("reference_images", "string[]", 64, "Array of reference image URLs, up to `30`.", 30),
				media(
					"image_with_roles",
					"object[]",
					64,
					"You can also use `image_with_roles` with `role` set to `reference_image`.",
					30,
					[100, "| 11–30 reference images | Yes | Full-feature mode; 15 seconds not supported |"],
				),
				media("video_with_roles", "object[]", 68, "Array of reference videos, up to `10`.", 10),
				media("audio_with_roles", "object[]", 75, "Array of reference audios, up to `10`.", 10),
				...extPlatform(84, 88, 92),
			],
		},
	),
};

// Wan generation, lines 113–116. The order and role count come from the operation.
// Pin the frame review independently of future renewals of the text evidence.
function wanFrameContract(row: (typeof wanFrameComposers)[number]) {
	const { model, operation } = row.key;
	if (model !== "wan3.0-video" && model !== "wan3.0-video-prime")
		throw new Error("Unknown Wan frame model.");
	const base = wanContract(model);
	const note = {
		page: "1b65e95d8b79a23028fff546ce7c2b5de257899ae7000ada8efe297502f08c89",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	};
	const record =
		model === "wan3.0-video"
			? "200132052915298a4d0ee22f6788d7e9a93e8f00a5c9bae874be7cf2a65bff84"
			: "d3b47f069b704c0f09aea48f6bc5f3d5e20208e16b3523466e526c80a46bc0a3";
	const current = inventory.text.find((entry) => entry.model === model);
	const reviewed = (candidate: typeof base.countNote | undefined) =>
		candidate?.page === note.page && candidate.statusGuide === note.statusGuide;
	return {
		...base,
		countNote:
			current?.disposition === "covered" &&
			"sha256" in current &&
			current.sha256 === note.page &&
			reviewed(base.countNote)
				? note
				: null,
		containerNote:
			base.containerNote?.record === record && reviewed(base.containerNote)
				? base.containerNote
				: null,
		recorded: base.recorded?.filter(({ wire }) => wire !== "image_with_roles"),
		rateKey: `${model}:${operation}`,
		following: true,
		frames: row.frames.map(({ role }, index) => ({
			role,
			index,
			wire: "image_with_roles",
			quote: "Provide at most one `first_frame` and one `last_frame`.",
		})),
	} as const;
}

const rows: readonly VideoQueueRow[] = toapisVideoRows.map((option) => {
	// Local admission has separate signed terms. Keep the existing public-link digest.
	const { localFrames, ...composer } = { localFrames: undefined, ...option };
	const descriptor: Omit<VideoQueueRow, "contract"> =
		"frames" in composer && "cells" in composer
			? { ...composer, ...wanFrameContract(composer) }
			: "frames" in composer
				? {
						...composer,
						...miniContract,
						cells: miniFrameCells,
						following: true,
						frames: composer.frames.map(({ role }, index) => ({
							role,
							wire: "image_with_roles",
							index,
							quote: roleQuotes[role],
						})),
					}
				: "references" in composer
					? {
							...composer,
							...miniContract,
							cells: cellsOf(composer.fields),
							references: {
								...composer.references,
								// A mixed row names its first medium's wire; each medium keeps its own array.
								...referenceWire(composer.key),
								order: { caveat: true },
							},
						}
					: { ...composer, ...(admittedContracts[composer.key.model] ?? miniContract) };
	return {
		...descriptor,
		...(localFrames && { localFrames }),
		contract: createHash("sha256").update(canonicalJson(descriptor)).digest("hex"),
	};
});

export function toapisVideoQueueRowFor(key: QueueKey): VideoQueueRow | undefined {
	return rows.find((row) => sameQueueKey(key, row.key));
}
