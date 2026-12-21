import type { PriceForm } from "./billing.ts";

export const videoInputModeForms: readonly PriceForm[] = [
	{
		model: "seedance-2",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds: "output duration plus reference video duration when applicable",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["1080p", "480p", "4k", "720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "seedance-2-fast",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds: "output duration plus reference video duration when applicable",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["480p", "720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "seedance-2-mini",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds: "output duration plus reference video duration when applicable",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["480p", "720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "seedance-2.5",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds: "output duration plus reference video duration when applicable",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["1080p", "480p", "4k", "720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "seedance-2.5-flash",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds:
					"output duration plus the reference video duration (each clip floored to whole seconds) when reference_video_urls is provided",
				resolution: "Defaults to 720p",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["480p", "720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "seedance-2.6",
		operation: "text-to-video",
		basis: "b60a472e81c7ce8ef3cd20d6ea9a004cc2ea5c4568a1694be27b5df3726eb501",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds:
					"Output duration plus the reference video duration (each clip floored to whole seconds) when reference_video_urls is provided.",
				resolution: "Defaults to 720p. Options: 720p, 1080p, 4k.",
				video_input_mode:
					"with_video when reference_video_urls is non-empty; otherwise without_video.",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["720p", "1080p", "4k"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "kling-4.0",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula:
				"billed_seconds * credit_rules[resolution][video_input_mode] + (dynamic_range == 'hdr' ? duration * hdr_credit_rules[resolution] : 0)",
			hdr_credit_rules: { "1080p": 8.5, "4k": 14 },
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds:
					"duration without video input; otherwise max(2 * duration, input_video_duration + duration)",
				duration:
					"Explicit output duration, otherwise the sum of multi_prompt shot durations or 5 for generation. For editing without duration, use the ceiling of the server-probed source video duration for billing only; omit duration in the upstream request.",
				dynamic_range:
					"sdr by default. hdr adds hdr_credit_rules[resolution] per output second (duration only, not billed_seconds) and is available at 1080p and 4k.",
				input_video_duration:
					"Ceiling of the sum of server-probed durations from video_url, reference_video_urls, and kling_elements[].element_input_video_urls; round up only after summing all input videos. Editing accepts only its source video; reference generation sums reference and subject videos.",
				resolution: "Defaults to 720p.",
				validation:
					"Validate each video at 3-30 real seconds and reference plus subject videos at 30 real seconds in total before billing rounding.",
				video_input_mode:
					"with_video when video_url, reference_video_urls, or kling_elements[].element_input_video_urls supplies video input; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["720p", "1080p", "4k"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
	{
		model: "kling-4.0-flash",
		kind: "per-second-table",
		rule: {
			credits: null,
			formula: "billed_seconds * credit_rules[resolution][video_input_mode]",
			input_credits: null,
			output_credits: null,
			parameters: {
				billed_seconds:
					"duration without video input; otherwise duration + max(duration, input_video_duration)",
				duration:
					"Explicit output duration, otherwise 5 for generation. For editing without duration, use the ceiling of the server-probed source video duration for billing only; omit duration in the upstream request.",
				input_video_duration:
					"Ceiling of the sum of server-probed durations from video_url, reference_video_urls, and kling_elements[].element_input_video_urls; round up only after summing all input videos.",
				resolution: "720p only.",
				video_input_mode:
					"with_video when video_url, reference_video_urls, or kling_elements[].element_input_video_urls supplies video input; otherwise without_video",
			},
			type: "parameterized",
			unit: "second",
		},
		prices: {
			field: "credit_rules",
			steps: [
				{ wire: "resolution", keys: ["720p"] },
				{ fixed: "without_video", keys: ["with_video", "without_video"] },
			],
		},
		seconds: "duration",
	},
];
