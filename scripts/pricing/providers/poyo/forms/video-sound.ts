import type { FormPage, PriceForm } from "./billing.ts";

// `resolution_group`: 720p and 1080p are the standard group.
const veoPage: FormPage = {
	url: "https://poyo.ai/models/veo-3-1-official/llms.txt",
	sha256: "34386c90c07fc8e793e3cfb89cbeaaeba87ae50388138b888dc392660d0cca04",
	accessed: "2026-12-05",
	lines: [
		"- 720p - 1080p - no audio: 10 credits ($0.050) per second",
		"- 4K - no audio: 30 credits ($0.150) per second",
	],
};

export const resolutionSoundForms: readonly PriceForm[] = [
	{
		model: "veo3.1-fast-official",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * price_table[resolution_group][sound]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "price_table",
			steps: [
				{
					wire: "resolution",
					keys: ["4k", "standard"],
					map: { "720p": "standard", "1080p": "standard", "4k": "4k" },
				},
				{ wire: "sound", keys: ["false", "true"] },
			],
		},
		seconds: "duration",
		page: veoPage,
	},
	{
		model: "veo3.1-quality-official",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * price_table[resolution_group][sound]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "price_table",
			steps: [
				{
					wire: "resolution",
					keys: ["4k", "standard"],
					map: { "720p": "standard", "1080p": "standard", "4k": "4k" },
				},
				{ wire: "sound", keys: ["false", "true"] },
			],
		},
		seconds: "duration",
		page: veoPage,
	},
	{
		model: "veo3.1-lite-official",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * price_table[resolution][sound]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "price_table",
			steps: [
				{ wire: "resolution", keys: ["1080p", "720p"] },
				{ wire: "sound", keys: ["false", "true"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "pixverse-v6-max",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * audio_resolution_credits_per_second[resolution][silent|audio]",
			input_credits: null,
			output_credits: null,
			parameters: {
				audio: "false is silent, true is native audio; defaults to false",
				duration: "Requested seconds from 1 to 15; defaults to 5",
				resolution: "360p, 540p, 720p, or 1080p; defaults to 540p",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "audio_resolution_credits_per_second",
			steps: [
				{ wire: "resolution", keys: ["1080p", "360p", "540p", "720p"] },
				{ wire: "audio", keys: ["audio", "silent"], map: { false: "silent", true: "audio" } },
			],
		},
		seconds: "duration",
		quote: "audio",
	},
];

export const klingSoundForms: readonly PriceForm[] = [
	{
		model: "kling-2.6",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "duration * sound_credits[sound]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "second",
		},
		prices: { field: "sound_credits", steps: [{ wire: "sound", keys: ["false", "true"] }] },
		seconds: "duration",
	},
	// Kling 3.0 Standard and Pro bill as 2.6 does; their text queues on its model page (2026-12-10).
	// Kling O3 Standard and Pro bill the same way; their text queues on Runway's O3 sizes (2026-12-10).
	...[
		...["kling-3.0/standard", "kling-3.0/pro", "kling-o3/standard", "kling-o3/pro"].map(
			(model) => ({ model }),
		),
		{
			model: "kling-3.0/standard",
			operation: "first-and-last-frame-to-video" as const,
			page: {
				url: "https://poyo.ai/models/kling-3-api/llms.txt",
				sha256: "e498a7f0bbac481b308761f3b50464605e4cad8a34066941aa09fa8b82629e35",
				accessed: "2026-12-10",
				lines: [
					"- 720p - no audio: 27 credits ($0.135) per second",
					"- 720p - with audio: 39 credits ($0.195) per second",
				],
			},
		},
		// The O3 page mixes tiers. Bind Standard by its catalog billing and inputs.
		...(["first-frame-to-video", "first-and-last-frame-to-video"] as const).map((operation) => ({
			model: "kling-o3/standard",
			operation,
			basis: "59c116148f10317b459fce1d3bf918f86b0f64364250c36e8ce45ab13fc29e92",
		})),
	].map(
		(entry): PriceForm => ({
			...entry,
			kind: "per-second-table",
			rule: {
				credits: null,
				formula: "duration * sound_credits[sound]",
				input_credits: null,
				output_credits: null,
				type: "parameterized",
				unit: "second",
			},
			prices: {
				field: "sound_credits",
				...("operation" in entry && {
					expected:
						entry.model === "kling-o3/standard" ? { false: 10, true: 13 } : { false: 27, true: 39 },
				}),
				steps: [{ wire: "sound", keys: ["false", "true"] }],
			},
			seconds: "duration",
		}),
	),
];
