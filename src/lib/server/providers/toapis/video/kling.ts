import type { RecordedVideoField } from "../../../../shared/media-catalog/queue-row";
import { admitted, media } from "./contract";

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
// Only cfg_scale is offered on v2.6 and v3. Omni keeps its whole-object hold.
const heldKlingFields = (line: number): RecordedVideoField[] => [
	{
		wire: "metadata.negative_prompt",
		type: "string",
		reason: "held",
		line,
		quote: "negative_prompt (string)",
	},
	{
		wire: "metadata.camera_control",
		type: "object",
		reason: "held",
		line: line + 10,
		quote: "camera_control (object)",
	},
];
const watermarkAlias = (line: number): RecordedVideoField => ({
	wire: "metadata.watermark",
	type: "boolean",
	reason: "alias",
	line,
	quote: "Whether to add watermark (also accepted in `metadata.watermark`).",
});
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

export const klingContracts = {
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
			watermarkAlias(158),
			...heldKlingFields(166),
			{
				wire: "metadata.character_orientation",
				type: "string",
				values: ["video", "image"],
				default: "video",
				reason: "another operation's option",
				line: 184,
				quote: "Character orientation in motion-control mode",
			},
			media("metadata.static_mask", "string", 186, "static_mask (string)"),
			media("metadata.dynamic_masks", "object[]", 190, "dynamic_masks (object[])"),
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
			watermarkAlias(120),
			...heldKlingFields(128),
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
};
