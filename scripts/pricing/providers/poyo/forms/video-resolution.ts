import { type FormPage, type PriceForm, price } from "./billing.ts";

// The model page confirms that a starting image adds to the output price.
// Keep the full tier table even though the frame composer holds 1080p.
const grokPage: FormPage = {
	url: "https://poyo.ai/models/grok-imagine-video-1-5/llms.txt",
	sha256: "7d9b678354956b8b9532ef47894894ffa3852c441404ea1e54ced36442c6d9f7",
	accessed: "2026-12-05",
	lines: [
		"- 480p: 14.5 credits ($0.072) per second",
		"- 720p: 25 credits ($0.125) per second",
		"- Input image: 2 credits ($0.010) per image",
		"- 1080p - text/image mode: 45 credits ($0.225) per second",
	],
};

// Text and a single start share the output tiers. Only the frame pays the image charge.
const grokText = {
	model: "grok-imagine-video-1.5",
	kind: "per-second-table",
	rule: { input_image_credits: price, type: "tiered", unit: "second" },
	prices: {
		field: "resolution_credits",
		steps: [{ wire: "resolution", keys: ["1080p", "480p", "720p"] }],
	},
	seconds: "duration",
	page: grokPage,
} as const satisfies PriceForm;

export const grokFrameForm: PriceForm = {
	...grokText,
	operation: "first-frame-to-video",
	kind: "per-second-frame-table",
	basis: "9ea6b75127a2aed7b5d3bfb466d15c4d1016ca357a6eb8763a35db2c4de18b7e",
};

// `mode`: text-to-video is `generate`, apart from the video edit.
const happyPage: FormPage = {
	url: "https://poyo.ai/models/happy-horse/llms.txt",
	sha256: "3d1614c4f853c9014a984d09807acbead2a0a05d7a225abf49ec27c77d9d9e14",
	accessed: "2026-12-05",
	lines: [
		"- 720p: 16 credits ($0.080) per second",
		"- 720p - video edit: 32 credits ($0.160) per second",
	],
};

// FAQ 03 confirms zero input seconds on these three modes. Editing and continuation
// charge for the source video and cannot use a duration-only estimate.
const museGuide = "https://poyo.ai/models/muse-video-2";
const musePricing = {
	url: museGuide,
	sha256: "4b30955779bb3ecb609568644123a764c467000cd4e9155e94d2918fec62f44a",
};
const museStartPricing = {
	url: museGuide,
	sha256: "1504797ee89a0f21453916f5b07d55fdfe327ba6bc5bce661499351a12d0052f",
};
const museOperations = ["text-to-video", "first-frame-to-video", "reference-to-video"] as const;

// FAQ 02 prices every tier with or without audio. FAQ 03 adds source seconds only
// for reference videos, which the estimator refuses even on the reference key.
const pixverseGuide = "https://poyo.ai/models/pixverse-v7";
const pixverseOperations = ["text-to-video", "first-frame-to-video", "reference-to-video"] as const;

// Only direct generation supplies duration. An upgrade would inherit its parent’s
// duration and incur a separate charge at 1080p.
const kling45Guide = "https://poyo.ai/models/kling-4-5-preview";
const kling45Operations = [
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
] as const;

export const resolutionForms: readonly PriceForm[] = [
	...kling45Operations.map(
		(operation): PriceForm => ({
			model: "kling-4.5-preview",
			operation,
			kind: "per-second-table",
			rule: {
				type: "parameterized",
				unit: "second",
				credits: null,
				formula: "duration * resolution_credits[resolution]",
				parameters: {
					duration:
						"Output video duration in seconds (3 to 45, default 10; inherited from the parent 480p task when using draft_task_id).",
					resolution:
						"480p (Draft Mode) or 1080p (default 1080p; draft_task_id upgrades are billed at 1080p).",
				},
				input_credits: null,
				output_credits: null,
			},
			prices: {
				field: "resolution_credits",
				steps: [{ wire: "resolution", keys: ["480p", "1080p"] }],
				expected: { "480p": 8.8, "1080p": 35.4 },
			},
			seconds: "duration",
			page: {
				url: `${kling45Guide}/llms.txt`,
				sha256: "ecbbf2f5589be8237b9d0b43fc307eab5d9032f47b3802f84e51eadc4e3bb5d6",
				accessed: "2026-12-18",
				lines: [
					"- 480p / Draft Mode: 8.8 credits ($0.044) per second",
					"- 1080p / Full HD: 35.4 credits ($0.177) per second",
				],
			},
			pricingFaqs: [
				{
					url: kling45Guide,
					sha256: "1582863145ea1fb38237aa6851863b5108cccc39fb83a4797683c88d772354df",
				},
				{
					url: kling45Guide,
					sha256: "83f968cbd96c86f5411b8aff50314fdacfaa79e99a3a2e500339a1ee2e020808",
				},
			],
		}),
	),
	...pixverseOperations.map(
		(operation): PriceForm => ({
			model: "pixverse-v7",
			operation,
			kind: "per-second-table",
			rule: {
				type: "tiered",
				unit: "second",
				credits: null,
				formula: "resolution_credits_per_second[resolution] * (input_video_seconds + duration)",
				parameters: {
					duration: "Output video duration in whole seconds, 3 to 60; defaults to 5.",
					resolution: "480p, 720p (default), 1080p, or 2k; native audio toggle uses the same rate.",
					input_video_seconds:
						"0 for text-to-video, image-to-video, and image/audio reference generation; ceiling of combined actual seconds across reference_video_urls (each clip at least 3 seconds, combined duration up to 30 seconds) when reference videos are supplied.",
				},
				input_credits: null,
				output_credits: null,
			},
			prices: {
				field: "resolution_credits_per_second",
				steps: [{ wire: "resolution", keys: ["480p", "720p", "1080p", "2k"] }],
				expected: { "480p": 5.76, "720p": 11.36, "1080p": 22.72, "2k": 42.72 },
			},
			quote: "input_video_seconds",
			seconds: "duration",
			page: {
				url: `${pixverseGuide}/llms.txt`,
				sha256: "3fd1bcdd155d67706b394070943d1256a7f7a6f4ed05f59dd3a77c24720920e7",
				accessed: "2026-12-18",
				lines: [
					"- 480p: 5.76 credits ($0.029) per second",
					"- 720p: 11.36 credits ($0.057) per second",
					"- 1080p: 22.72 credits ($0.114) per second",
					"- 2K: 42.72 credits ($0.214) per second",
				],
			},
			pricingFaqs: [
				{
					url: pixverseGuide,
					sha256: "e033a13e5db86684f5f1e8d42323a441f6aef71c7d5e5e8f7fc849712aa7ffaf",
				},
				{
					url: pixverseGuide,
					sha256: "902174a072dfed5470d817182a3935f36ea7842e54f9439c860a06c86aa6d6a0",
				},
			],
		}),
	),
	...museOperations.map(
		(operation): PriceForm => ({
			model: "muse-video-2",
			operation,
			kind: "per-second-table",
			rule: {
				type: "tiered",
				unit: "second",
				credits: null,
				formula: "14.4 * (input_video_seconds + duration)",
				parameters: {
					duration: "Output video duration in whole seconds, 4 to 30; defaults to 5.",
					resolution: "720p output resolution with native synchronized audio included.",
					input_video_seconds:
						"0 for text, single-frame image, and image/audio reference generation; sum of ceiling whole seconds across reference_video_urls (each clip at least 4 seconds, total up to 30 seconds) for video-to-video editing; min(ceil(video_url_seconds), 30) for video continuation (clip at least 4 seconds).",
				},
				input_credits: null,
				output_credits: null,
				credits_per_second: 14.4,
			},
			prices: {
				field: "resolution_credits_per_second",
				steps: [{ wire: "resolution", keys: ["720p"] }],
				expected: { "720p": 14.4 },
			},
			quote: "input_video_seconds",
			seconds: "duration",
			page: {
				url: `${museGuide}/llms.txt`,
				sha256: "3dfc9c2e7f5f08e12e8915686158c11a47cd3087957bdaf4ab41fdcd35074fc0",
				accessed: "2026-12-18",
				lines: ["- 720p: 14.4 credits ($0.072) per second"],
			},
			pricingFaqs:
				operation === "first-frame-to-video" ? [musePricing, museStartPricing] : [musePricing],
		}),
	),
	{
		model: "h3-max-turbo",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "480p", "768p"] }],
		},
		seconds: "duration",
	},
	{
		model: "happy-horse-1.1",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "wan2.7-text-to-video",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "wan3.0-text-to-video",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "480p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "wan3.0-prime-text-to-video",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "480p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "flux-3/text-to-video",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credit_rates[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credit_rates",
			steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "flux-3-max/text-to-video",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * resolution_credits_per_second[resolution]",
			input_credits: null,
			output_credits: null,
			parameters: {
				duration: "Requested integer output seconds, 5-20; defaults to 5.",
				resolution: "Defaults to 720p. Audio does not change the rate.",
			},
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits_per_second",
			steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
		},
		seconds: "duration",
	},
	...["flux-3.1/text-to-video", "flux-3.1-fast/text-to-video"].map(
		(model): PriceForm => ({
			model,
			kind: "per-second-table",
			rule: {
				credits: null,
				formula: "duration * resolution_credits_per_second[resolution]",
				input_credits: null,
				output_credits: null,
				parameters: {
					duration: "Requested integer output seconds, 5-20; defaults to 5.",
					resolution:
						"Output resolution tier: 720p (default) or 1080p. Synchronized audio is included in the rate.",
				},
				type: "tiered",
				unit: "second",
			},
			prices: {
				field: "resolution_credits_per_second",
				steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
			},
			seconds: "duration",
		}),
	),
	{
		model: "ltx-2.5-fast",
		kind: "per-second-table",
		rule: {
			audio_credits_per_second: price,
			credits: null,
			formula:
				"text/image: duration * resolution_credits_per_second[resolution]; audio: ceil(audio_url seconds) * audio_credits_per_second",
			input_credits: null,
			output_credits: null,
			parameters: {
				audio_url:
					"Audio-to-video bills the server-probed input audio length rounded up to whole seconds at 26 credits per second (1080p output).",
				duration: "Requested output seconds for text-to-video and image-to-video; defaults to 6.",
				resolution:
					"Defaults to 1080p. Credits per output second: 720p 18, 1080p 26, 1440p 38, 4k 60.",
			},
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits_per_second",
			steps: [{ wire: "resolution", keys: ["1080p", "1440p", "4k", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "ltx-2.5-pro",
		kind: "per-second-table",
		rule: {
			audio_credits_per_second: price,
			credits: null,
			formula:
				"text/image: duration * resolution_credits_per_second[resolution]; audio: ceil(audio_url seconds) * audio_credits_per_second",
			input_credits: null,
			output_credits: null,
			parameters: {
				audio_url:
					"Audio-to-video bills the server-probed input audio length rounded up to whole seconds at 34 credits per second (1080p output).",
				duration: "Requested output seconds for text-to-video and image-to-video; defaults to 6.",
				resolution: "Defaults to 1080p. Credits per output second: 720p 24, 1080p 34.",
			},
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits_per_second",
			steps: [{ wire: "resolution", keys: ["1080p", "720p"] }],
		},
		seconds: "duration",
	},
	{
		model: "gemini-omni-1.2-flash",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * resolution_credits_per_second[resolution]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds:
					"duration for generation (defaults to 8); for video editing, the ceiling of the server-probed video_url duration",
				resolution: "Defaults to 720p",
			},
			type: "tiered",
			unit: "second",
		},
		prices: {
			field: "resolution_credits_per_second",
			steps: [{ wire: "resolution", keys: ["1080p", "360p", "4k", "720p"] }],
		},
		seconds: "duration",
	},
	grokText,
	{
		model: "happy-horse",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * price_table[mode][resolution]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "price_table",
			steps: [
				{ fixed: "generate", keys: ["generate", "video_edit"] },
				{ wire: "resolution", keys: ["1080p", "720p"] },
			],
		},
		seconds: "duration",
		page: happyPage,
	},
];
