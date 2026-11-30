// Reviewed billing forms for derived Poyo.ai rows (catalog engine spec, "Pricing"). Each form
// matches one pinned billing block exactly and projects it at the operation whose Queue row
// carries the rate key: text-to-video sends no input video and no references and generates;
// text-to-image sends no references and one image. The collector emits every billing cell of that
// operation from the form, and `queue-build.ts` binds the row's `price` from the same form.
// Billing at https://github.com/PoyoAPI/poyo-devtools/blob/ec7320720913a55f955e1bf6a651e9c38bd356c5/artifacts/capability-catalog.json

/** Marks a billing number that may take any positive credit value: a price the digest binds. */
export const price = Object.freeze({ price: true });
type Price = typeof price;
type Rule = { readonly [field: string]: string | number | null | Price | Rule };

/** A reviewed public page a mapping rests on, as `page-reviews.json` records it. */
export type FormPage = {
	readonly url: string;
	readonly sha256: string;
	readonly accessed: string;
	/** The page's lines the mapping copies, verbatim at that SHA-256. */
	readonly lines: readonly string[];
};

/**
 * One level of the priced billing field, from the outside in: an option the request sends, its
 * billing keys and any map from sent values to billing keys, or a selection the operation fixes.
 */
export type FormStep =
	| {
			readonly wire: string;
			readonly keys: readonly string[];
			readonly map?: Readonly<Record<string, string>>;
	  }
	| { readonly fixed: string; readonly keys: readonly string[] };

export type PriceForm = {
	readonly model: string;
	readonly kind:
		| "per-request"
		| "per-image-by-resolution"
		| "per-request-table"
		| "per-second-table";
	/** Every billing field but the priced one, exactly: type, unit, formula and parameter texts. */
	readonly rule: Rule;
	/** The billing field that holds the prices, and its levels. */
	readonly prices: { readonly field: string; readonly steps: readonly FormStep[] };
	/** A per-second rate's billed seconds: the request field that sends them. */
	readonly seconds?: "duration";
	/** The reviewed page a fixed selection or a value map rests on. */
	readonly page?: FormPage;
	/** The billing parameter whose text a value map rests on. */
	readonly quote?: string;
};

const pages = {
	// Its billing block states no formula: the block's tier table priced per second. The page only
	// marks drift; it bills "1080p - text/image mode: 45 credits ($0.225) per second".
	grok: {
		url: "https://poyo.ai/models/grok-imagine-video-1-5/llms.txt",
		sha256: "7921c8760a195bfa24cb44f471c21a7d59be4db311159f5bb4400b99f379d240",
		accessed: "2026-11-29",
		lines: [
			"- 480p: 14.5 credits ($0.072) per second",
			"- 720p: 25 credits ($0.125) per second",
			"- 1080p - text/image mode: 45 credits ($0.225) per second",
		],
	},
	// `resolution_group`: 720p and 1080p are the standard group.
	veo: {
		url: "https://poyo.ai/models/veo-3-1-official/llms.txt",
		sha256: "6f132d3e0e45a1528493dae09a3887086e36d4625fb9ebbf9c6e17e9cd8074b6",
		accessed: "2026-11-29",
		lines: [
			"- 720p - 1080p - no audio: 10 credits ($0.050) per second",
			"- 4K - no audio: 30 credits ($0.150) per second",
		],
	},
	// `mode`: text-to-video is `generate`, apart from the video edit.
	happy: {
		url: "https://poyo.ai/models/happy-horse/llms.txt",
		sha256: "34b220fbab1824cdb5b351f4529bee327ee8fa95c6a3fe3503480a2306cdfae8",
		accessed: "2026-11-29",
		lines: [
			"- 720p: 16 credits ($0.080) per second",
			"- 720p - video edit: 32 credits ($0.160) per second",
		],
	},
	// `size` is the `aspect_ratio` preset the request sends.
	wan: {
		url: "https://poyo.ai/models/wan-2-5/llms.txt",
		sha256: "c6e76aed5cff550dd47416b01a8fb86a134a02c8280b7982c402c68014e82cca",
		accessed: "2026-11-29",
		lines: ["- 480p or 832x480 - 5s: 30 credits ($0.150) per video"],
	},
} as const satisfies Record<string, FormPage>;

export const priceForms: readonly PriceForm[] = [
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
	{
		model: "grok-imagine-video-1.5",
		kind: "per-second-table",
		rule: { input_image_credits: price, type: "tiered", unit: "second" },
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["1080p", "480p", "720p"] }],
		},
		seconds: "duration",
		page: pages.grok,
	},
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
		page: pages.happy,
	},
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
		page: pages.veo,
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
		page: pages.veo,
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
	{
		model: "veo3.1-fast",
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
		model: "veo3.1-quality",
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
		page: pages.wan,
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
	{
		model: "seedance-1.5-pro",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "price_table[generate_audio][resolution][duration]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "video",
		},
		prices: {
			field: "price_table",
			steps: [
				{ wire: "generate_audio", keys: ["false", "true"] },
				{ wire: "resolution", keys: ["1080p", "480p", "720p"] },
				{ wire: "duration", keys: ["12", "4", "8"] },
			],
		},
	},
	{
		model: "recraft-v4.1",
		kind: "per-request",
		rule: {
			formula: "credits per request; each request returns exactly one image",
			input_credits: null,
			output_credits: null,
			type: "fixed",
			unit: "image",
		},
		prices: { field: "credits", steps: [] },
	},
	{
		model: "recraft-v4.1-flash",
		kind: "per-request",
		rule: {
			formula: "credits per request; each request returns exactly one image",
			input_credits: null,
			output_credits: null,
			type: "fixed",
			unit: "image",
		},
		prices: { field: "credits", steps: [] },
	},
	{
		model: "recraft-v4.1-pro",
		kind: "per-request",
		rule: {
			formula: "credits per request; each request returns exactly one image",
			input_credits: null,
			output_credits: null,
			type: "fixed",
			unit: "image",
		},
		prices: { field: "credits", steps: [] },
	},
	{
		model: "gpt-image-2.5-fixed",
		kind: "per-image-by-resolution",
		rule: {
			credits: null,
			formula: "price_table[resolution]",
			input_credits: null,
			input_image_credits: 0,
			mask_credits: 0,
			output_credits: null,
			output_images: 1,
			parameters: {
				image_urls: "Reference images are not charged; at most 16 images.",
				resolution: "Defaults to 1K. Supported: 1K, 2K, 4K.",
			},
			type: "parameterized",
			unit: "image",
		},
		prices: { field: "price_table", steps: [{ wire: "resolution", keys: ["1K", "2K", "4K"] }] },
	},
	{
		model: "kling-4.0-image",
		kind: "per-image-by-resolution",
		rule: {
			credits: null,
			formula:
				"n * resolution_credits[resolution] + reference_credits * (len(image_urls) + len(kling_elements))",
			input_credits: null,
			output_credits: null,
			parameters: {
				image_urls: "Optional 1-10 reference images. Each adds reference_credits once per task.",
				kling_elements:
					"Optional up to 7 elements with image_urls. Each element adds reference_credits once per task.",
				n: "Output count. 1-9 when enable_sequential is false (defaults to 1); 2-10 when true (defaults to 4).",
				resolution: "2K, 4K or 8K; defaults to 2K.",
			},
			reference_credits: price,
			type: "parameterized",
			unit: "image",
		},
		prices: {
			field: "resolution_credits",
			steps: [{ wire: "resolution", keys: ["2K", "4K", "8K"] }],
		},
	},
	{
		model: "grok-imagine-image-quality",
		kind: "per-image-by-resolution",
		rule: {
			credits: null,
			formula: "number_of_images * resolution_credits[resolution] + reference_image_count * 2",
			input_credits: null,
			input_image_credits: price,
			output_credits: null,
			type: "parameterized",
			unit: "image",
		},
		prices: { field: "resolution_credits", steps: [{ wire: "resolution", keys: ["1K", "2K"] }] },
	},
	{
		model: "grok-imagine-image-2.0",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula:
				"number_of_images * price_table[resolution][quality] + reference_image_count * input_image_credits",
			input_credits: null,
			input_image_credits: price,
			output_credits: null,
			type: "parameterized",
			unit: "image",
		},
		prices: {
			field: "price_table",
			steps: [
				{ wire: "resolution", keys: ["1K", "2K"] },
				{ wire: "quality", keys: ["low", "medium"] },
			],
		},
	},
	{
		model: "ideogram-v4.5",
		kind: "per-request-table",
		rule: {
			credits: null,
			formula: "n * quality_credits[quality]",
			input_credits: null,
			output_credits: null,
			type: "parameterized",
			unit: "image",
		},
		prices: {
			field: "quality_credits",
			steps: [{ wire: "quality", keys: ["high", "low", "medium"] }],
		},
	},
];

/** The reviewed form for a rate key, if one exists. */
export function priceFormFor(model: string): PriceForm | undefined {
	return priceForms.find((form) => form.model === model);
}

/** The request fields a form's table levels read, outermost first. */
export function formDims(form: PriceForm): string[] {
	return form.prices.steps.flatMap((step) => ("wire" in step ? [step.wire] : []));
}
