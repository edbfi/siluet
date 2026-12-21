import { type FormPage, type PriceForm, price } from "./billing.ts";

// `size` is the `aspect_ratio` preset the request sends.
const wanPage: FormPage = {
	url: "https://poyo.ai/models/wan-2-5/llms.txt",
	sha256: "5c58062493223dbf6fd73c9d81a8483a0d2a1e4d2437943ef3028d4756ced42d",
	accessed: "2026-12-05",
	lines: ["- 480p or 832x480 - 5s: 30 credits ($0.150) per video"],
};

const klingDurationTable = {
	kind: "per-request-table",
	rule: {
		credits: null,
		formula: "duration_credits[duration]",
		input_credits: null,
		output_credits: null,
		type: "parameterized",
		unit: "request",
	},
	prices: { field: "duration_credits", steps: [{ wire: "duration", keys: ["10", "5"] }] },
} as const;

export const singleOptionForms: readonly PriceForm[] = [
	{
		model: "veo3.1-lite",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "resolution_credits[resolution]",
			input_credits: null,
			output_credits: null,
			type: "tiered",
			unit: "video",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "4k", "720p"] }],
		},
	},
	{
		model: "runway-gen-4.5",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "duration_credits[duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "video",
		},
		prices: { field: "duration_credits", steps: [{ wire: "duration", keys: ["10", "5"] }] },
	},
	{
		model: "kling-2.1/standard",
		operation: "first-frame-to-video",
		basis: "aff9ca7c25b91dde3d5fbe356c5551b94bbe548f76b5367499076854f8b9f283",
		...klingDurationTable,
	},
	{
		model: "kling-2.5-turbo-pro",
		...klingDurationTable,
	},
];

export const durationTableForms: readonly PriceForm[] = [
	{
		model: "hailuo-2.3",
		basis: "4df202c3a17a96b1e2de65ab9bb82eebb6d1e14afa0ee945605f51f16ef8fa24",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[resolution][duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			expected: { "768p": { "6": 35, "10": 70 }, "1080p": { "6": 60 } },
			steps: [
				{ wire: "resolution", keys: ["1080p", "768p"] },
				{ wire: "duration", keys: ["10", "6"], keysBy: { "768p": ["10", "6"], "1080p": ["6"] } },
			],
		},
		page: {
			url: "https://poyo.ai/models/hailuo-2-3/llms.txt",
			sha256: "e1dfee5500347c19308bde7e347e6beddfcff6d47a631c1b35c9527ec26a04d5",
			accessed: "2026-12-08",
			lines: [
				"- 768p - 6s: 35 credits ($0.175) per video",
				"- 768p - 10s: 70 credits ($0.350) per video",
				"- 1080p - 6s: 60 credits ($0.300) per video",
			],
		},
	},
	// Hailuo 02's text queues on AI/ML API's sizes (2026-12-10). It sends no resolution, so it bills
	// text mode at the default the billing names, 768P, by its duration.
	{
		model: "hailuo-02",
		kind: "per-request-table",
		rule: {
			credits: null,
			default_credits: price,
			formula: "price_table[mode][resolution][duration]",
			input_credits: null,
			output_credits: null,
			parameters: {
				default_duration: 6,
				default_mode: "text_to_video",
				default_resolution: "768P",
			},
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{ fixed: "text_to_video", keys: ["image_to_video", "text_to_video"] },
				{ fixed: "768P", keys: ["512P", "768P"] },
				{ wire: "duration", keys: ["10", "6"] },
			],
		},
	},
	{
		model: "seedance-1.0-pro",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[resolution][duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{ wire: "resolution", keys: ["1080p", "720p"] },
				{ wire: "duration", keys: ["10", "5"] },
			],
		},
	},
	{
		model: "wan2.6-text-to-video",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[resolution][duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{ wire: "resolution", keys: ["1080p", "720p"] },
				{ wire: "duration", keys: ["10", "15", "5"] },
			],
		},
	},
	{
		model: "wan2.5-text-to-video",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[size][duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{
					wire: "aspect_ratio",
					keys: ["1080*1920", "1280*720", "1920*1080", "480*832", "720*1280", "832*480"],
				},
				{ wire: "duration", keys: ["10", "5"] },
			],
		},
		page: wanPage,
	},
	{
		model: "omni-flash",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[has_video_input][resolution_group][duration]",
			input_credits: null,
			output_credits: null,
			parameters: {
				has_video_input: "true when video_urls is non-empty",
				resolution_group: "4k for 4K output; standard for 720p or 1080p",
			},
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{ fixed: "false", keys: ["false", "true"] },
				{
					wire: "resolution",
					keys: ["4k", "standard"],
					map: { "720p": "standard", "1080p": "standard", "4k": "4k" },
				},
				{ wire: "duration", keys: ["10", "4", "6", "8"] },
			],
		},
		quote: "resolution_group",
	},
	{
		model: "gemini-omni-1.1-flash",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[has_video_input][resolution_group][duration]",
			parameters: {
				has_video_input: "true when reference_video_urls is non-empty",
				resolution_group: "4k for 4K output; standard for 360p, 720p, or 1080p",
			},
			type: "parameterized",
			unit: "request",
		},
		prices: {
			field: "price_table",
			steps: [
				{ fixed: "false", keys: ["false", "true"] },
				{
					wire: "resolution",
					keys: ["4k", "standard"],
					map: { "360p": "standard", "720p": "standard", "1080p": "standard", "4k": "4k" },
				},
				{ wire: "duration", keys: ["10", "4", "6", "8"] },
			],
		},
		quote: "resolution_group",
	},
];
