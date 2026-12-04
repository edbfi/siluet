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
		values: ["png", "jpeg"],
		default: "png",
		quote:
			"Accepts `png` or `jpeg`, defaulting to `png`. Transparency requires PNG and rejects JPEG.",
	},
} as const;

/**
 * The page's `disable_nsfw` (lines 39–48): declared, "Default: true", and `false` is subject to
 * account and regional eligibility. The page documents no fallback, so the fallback wording
 * shipped Seedream 5.5 shows is Siluet's D4 policy text, not the page's (G10a D12, D14).
 */
export const seedream55Nsfw = {
	state: "declared",
	field: "disable_nsfw",
	line: 46,
	quote: "`false`: Allow NSFW content generation (subject to account and regional eligibility)",
	fallback: "not documented",
} as const;
