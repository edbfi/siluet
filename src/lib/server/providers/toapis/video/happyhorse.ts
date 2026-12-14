import { admitted, media } from "./contract";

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

export const happyhorseContracts = {
	"happyhorse-1.1": happyhorseContract,
};
