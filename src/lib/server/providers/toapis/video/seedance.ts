import type { RecordedVideoField } from "../../../../shared/media-catalog/queue-row";
import { admitted, media } from "./contract";

// Flash and Ext document these platform fields. The body builder omits all three.
// The provider adapter adds Siluet's own business ID at dispatch.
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

/**
 * The G11a admission review's three text-to-video pages, read 2026-12-08. Each sends
 * `disable_nsfw: false`: 2.5 flash documents it with the eligibility condition (132–141); the Ext
 * pages document no D4 field, so their rows are open-absent with ToAPIs' disclosure. None states a
 * count, so each binds its reviewed one-output note.
 */
export const seedanceContracts = {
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
