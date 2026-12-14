import type { RecordedVideoField } from "../../../../shared/media-catalog/queue-row";
import type { wanFrameComposers } from "../../../../shared/media-catalog/toapis-video-rows";
import inventory from "../video-rows-inventory.json";
import { admitted, media } from "./contract";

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

export const wanContracts = {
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
};

// Wan generation, lines 113–116. The order and role count come from the operation.
// Pin the frame review independently of future renewals of the text evidence.
export function wanFrameContract(row: (typeof wanFrameComposers)[number]) {
	const { model, operation } = row.key;
	if (model !== "wan3.0-video" && model !== "wan3.0-video-prime") return;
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
