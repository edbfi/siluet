import type { DescriptorField } from "./descriptor";

/**
 * The four released operations on the standard generation page. Lines 15,
 * 52 and 165 describe generation.task, GET by client_business_id and the video status link.
 * Price uses the exact ID, resolution and video-input presence. The released adapter owns those
 * contracts, the fixed operation and D4 flag (132–141), and the callback/trace exclusions (124–130).
 */
export const seedance25Page = {
	url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation",
	accessed: "2026-12-13",
	markdownSha256: "93674d2be4334d7e899bb08970e8937b7ac562f9ab42bf4a1d39449fd2715a47",
	model: "seedance-2-5",
	route: "POST /v1/videos/generations",
	operations: [
		"text-to-video",
		"first-frame-to-video",
		"first-and-last-frame-to-video",
		"video-edit",
	],
	tiers: ["480p", "720p", "1080p", "4k"],
	ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"],
} as const;

/** The page's domains, independent of the composer's narrower choices. */
export function seedance25Fields(
	operation: (typeof seedance25Page.operations)[number],
): DescriptorField[] {
	const text = operation === "text-to-video";
	const edit = operation === "video-edit";
	const slice = text ? "G11a" : edit ? "G11d" : "G11b";
	const fields: DescriptorField[] = [
		{
			wire: "prompt",
			kind: "free-text",
			quote: { line: 40, quote: "prompt (string)" },
			gap: {
				state: "unknown",
				question: 10,
				reason: "the page states no prompt limit and Siluet enforces its 4,000-byte envelope",
			},
		},
	];
	// Editing fixes -1 to follow the source (56). The preauthorization basis (58) does
	// not establish the length of a model-selected generation.
	if (!edit)
		fields.push({
			wire: "duration",
			kind: "integer",
			min: 4,
			max: 30,
			default: 5,
			quote: { line: 56, quote: "The official range is `4`-`30`" },
			unlisted: { values: "-1", reason: "automatic duration has no documented output bound" },
		});
	// Frame and edit tasks require adaptive (64, 149). The 30-image reference limit
	// (76) does not give a frame operation additional first or last slots.
	if (text)
		fields.push(
			{
				wire: "aspect_ratio",
				kind: "enum",
				values: seedance25Page.ratios,
				quote: { line: 62, quote: "`21:9`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16`, and `adaptive`" },
			},
			{
				wire: "tools",
				kind: "construct",
				values: ["web_search"],
				quote: { line: 122, quote: "Web search is for text-to-video requests" },
				gap: { state: "pending", reason: "uses nested object" },
			},
		);
	else
		fields.push({
			wire: "real_avatar_group_id",
			kind: "free-text",
			quote: { line: edit ? 80 : 72, quote: "optional `real_avatar_group_id`" },
			gap: {
				state: "pending",
				reason:
					"the composer omits the likeness group ID, whose format and length are undocumented",
			},
		});
	// Line 80: "`2`-`30` seconds per clip, `30` seconds total". Lines 48 and 56 omit
	// how multiple sources determine edit length.
	if (edit)
		fields.push({
			wire: "video_with_roles",
			kind: "integer",
			min: 1,
			max: 10,
			quote: { line: 80, quote: "Up to 10 videos may be supplied." },
		});
	fields.push(
		{
			wire: "resolution",
			kind: "enum",
			values: seedance25Page.tiers,
			quote: { line: 88, quote: "`480p`, `720p`, `1080p`, or `4k`" },
			...(!text && {
				held: {
					values: ["1080p", "4k"],
					slice,
					reason: "adaptive framing at 1080p and 4k has no qualified Gallery bound",
				},
			}),
		},
		{
			wire: "output_format",
			kind: "enum",
			values: ["mp4", "mov"],
			default: "mp4",
			quote: { line: 94, quote: "Supported formats are `mp4` and `mov`." },
			held: { values: ["mov"], slice, reason: "Gallery saves only MP4" },
		},
		{
			wire: "generate_audio",
			kind: "boolean",
			default: true,
			quote: { line: 98, quote: "Default: true" },
		},
		{
			wire: "return_last_frame",
			kind: "enum",
			values: [false, true],
			default: false,
			quote: { line: 106, quote: "last-frame image" },
			held: { values: [true], slice, reason: "Gallery cannot save the separate last-frame image" },
		},
		{
			wire: "seed",
			kind: "integer",
			min: -1,
			max: 4_294_967_295,
			quote: { line: 110, quote: "`-1` ~ `2^32-1`" },
		},
		{
			wire: "watermark",
			kind: "boolean",
			default: false,
			quote: { line: 114, quote: "Default: false" },
		},
	);
	return fields;
}
