import type { AdmittedPage } from "./descriptor";

export const seedream55Formats = { values: ["png", "jpeg"], default: "png" } as const;

/**
 * ToAPIs' Seedream 5.5 page, as far as G3 reads it: the output formats it documents for
 * `metadata.output_format`. G10a completes this descriptor with the page's other fields.
 * The digest is the SHA-256 of the page's Markdown rendering (`<url>.md`).
 */
export const seedream55Page = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/seedream-5.5/generation",
	accessed: "2026-12-04",
	markdownSha256: "baecf4584812ede41e2c0a8f6a9ca452249733a90c9636d8686286aa37f7935e",
	models: ["doubao-seedream-5-5"],
	outputFormat: {
		field: "metadata.output_format",
		...seedream55Formats,
		quote:
			"Accepts `png` or `jpeg`, defaulting to `png`. Transparency requires PNG and rejects JPEG.",
	},
} as const;

/**
 * Fields used by coverage and drift. The shipped Seedream 5.5 composer owns the offered
 * combinations; this descriptor is excluded from the derived Queue rows.
 * Its `disable_nsfw` (lines 39–48) is declared, and `false` is subject to account and regional
 * eligibility. The page documents no fallback, so the fallback wording shipped Seedream 5.5 shows
 * is Siluet's D4 policy text, not the page's (G10a D12, D14).
 */
export const seedream55Descriptor: AdmittedPage = {
	url: "https://docs.toapis.com/docs/en/api-reference/images/seedream-5.5/generation",
	accessed: "2026-12-04",
	markdownSha256: "baecf4584812ede41e2c0a8f6a9ca452249733a90c9636d8686286aa37f7935e",
	models: ["doubao-seedream-5-5"],
	status: {
		names: [
			{
				line: 148,
				quote: 'curl "https://toapis.com/v1/images/generations/TASK_ID" \\',
			},
		],
		links: [],
	},
	edit: {
		max: 10,
		countQuote: { line: 80, quote: "- Up to 10 reference images." },
		file: { maxBytes: 30000000, minSide: 15, maxPixels: 36000000, maxAspect: 16 },
		fileQuote: {
			line: 84,
			quote:
				"- Each reference image must be at most 30 MB, with aspect ratio in `[1/16, 16]`, width and height > 14 px, and total pixels ≤ 6000×6000 px.",
		},
	},
	origin: {
		line: 5,
		quote: "**API:** POST https://toapis.com/v1/images/generations",
	},
	oneOutput: {
		line: 74,
		quote:
			"Use `1` or omit it for one ordinary output image. This is not the layer count; omit it or use `1` for layer decomposition as well.",
	},
	d4: {
		state: "declared",
		accountRegion: true,
		quote: {
			line: 46,
			quote:
				"- `false`: Allow NSFW content generation (subject to account and regional eligibility)",
		},
	},
	count: 1,
	saveBound: {
		mode: "pixels",
		maxPixels: 8294400,
		quote: {
			line: 56,
			quote:
				"Accepts `1K`, `1.5K`, `2K`, `3K`, preset ratios (e.g. `16:9`, defaulting to `2K`), or explicit `WxH` pixels (`921600-8294400` px, ratio `1/16`-`16`; `>4624220` px bills as `3K`). `1K`/`1.5K`/`2K` alone do not fix ratio; `3K` is for ordinary generation/editing only and defaults to `2880x2880` (`1:1`) unless paired with `aspect_ratio`. Ordinary default: model config (or `2K`). Layer mode (`layer_decomposition=true`) defaults to `auto` and accepts only `auto`, `1K`, `1.5K`, `2K`, not `3K`, ratios, or explicit pixels. Examples using `2K`/`3K` are not layer defaults.",
		},
	},
	fields: [
		{
			wire: "prompt",
			kind: "free-text",
			quote: {
				line: 52,
				quote:
					"Text description, required for ordinary generation and editing. With `layer_decomposition` enabled, omit it to let the model identify elements automatically.",
			},
			gap: {
				state: "unknown",
				reason: "prompt limit not documented",
				question: 10,
			},
		},
		{
			wire: "size",
			kind: "enum",
			quote: {
				line: 56,
				quote:
					"Accepts `1K`, `1.5K`, `2K`, `3K`, preset ratios (e.g. `16:9`, defaulting to `2K`), or explicit `WxH` pixels (`921600-8294400` px, ratio `1/16`-`16`; `>4624220` px bills as `3K`). `1K`/`1.5K`/`2K` alone do not fix ratio; `3K` is for ordinary generation/editing only and defaults to `2880x2880` (`1:1`) unless paired with `aspect_ratio`. Ordinary default: model config (or `2K`). Layer mode (`layer_decomposition=true`) defaults to `auto` and accepts only `auto`, `1K`, `1.5K`, `2K`, not `3K`, ratios, or explicit pixels. Examples using `2K`/`3K` are not layer defaults.",
			},
			values: ["1K", "1.5K", "2K", "3K", "1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"],
			custom: {
				range: {
					minPixels: 921600,
					maxPixels: 8294400,
					maxAspect: 16,
				},
				pending: "class not yet qualified: custom size",
			},
		},
		{
			wire: "resolution",
			kind: "enum",
			quote: {
				line: 62,
				quote:
					'Optional resolution tier: `1K`, `1.5K`, `2K`, or `3K` (`3K` is not supported in layer decomposition mode). Combine with `aspect_ratio` to target a preset ratio (for example, `"resolution": "3K"` with `"aspect_ratio": "16:9"` outputs `3840x2160`). Cannot be combined with `size="auto"` or a conflicting `size` value.',
			},
			values: ["1K", "1.5K", "2K", "3K"],
			optional: true,
		},
		{
			wire: "aspect_ratio",
			kind: "enum",
			quote: {
				line: 68,
				quote:
					'Optional preset ratio (ordinary generation/editing only; omit when `layer_decomposition=true`): `1:1`, `4:3`, `3:4`, `16:9`, `9:16`, `3:2`, `2:3`, `21:9`. Defaults to `2K`; with `"resolution": "3K"` or `"size": "3K"`, maps to 3K dimensions (`1:1` `2880x2880`, `4:3` `3264x2448`, `3:4` `2448x3264`, `16:9` `3840x2160`, `9:16` `2160x3840`, `3:2` `3504x2336`, `2:3` `2336x3504`, `21:9` `4368x1872`). Do not combine with `size="auto"`, custom non-preset pixel `size`, or a different ratio in `size`.',
			},
			values: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"],
			optional: true,
		},
		{
			wire: "optimize_prompt_options",
			kind: "construct",
			quote: {
				line: 105,
				quote:
					'Prompt optimization options. Use `{"mode": "standard"}`. Seedream 5.5 rejects `fast`.',
			},
			gap: {
				state: "pending",
				reason: "uses nested object",
			},
		},
		{
			wire: "metadata.output_format",
			kind: "enum",
			quote: {
				line: 117,
				quote:
					"Accepts `png` or `jpeg`, defaulting to `png`. Transparency requires PNG and rejects JPEG. In layer mode, this controls only the base image; other layers are always transparent PNG.",
			},
			values: ["png", "jpeg"],
			default: "png",
		},
		{
			wire: "metadata.background",
			kind: "enum",
			quote: {
				line: 123,
				quote:
					"Accepts `auto`, `opaque`, or `transparent`. A transparent background cannot be combined with `output_format=jpeg`. With `transparent` and no format, PNG is selected.",
			},
			values: ["auto", "opaque", "transparent"],
		},
		{
			wire: "metadata.watermark",
			kind: "boolean",
			quote: {
				line: 131,
				quote:
					"Controls the visible `AI generated` watermark. Set `false` to disable it or `true` to enable it. This does not imply removal of provenance metadata or invisible markers.",
			},
			default: false,
		},
	],
	combinations: [],
	recorded: [],
};
