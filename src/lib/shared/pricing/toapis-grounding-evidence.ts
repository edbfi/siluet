/** Retained ToAPIs Gemini grounding billing evidence (G10a, observed 2026-12-04).
 *
 * The page captures are retained outside the source tree. These hashes identify the
 * exact Markdown captures used for the quoted billing terms.
 */
/** Billing terms shared by all admitted grounding-capable rows. */
export const toapisGroundingBillingTerms = {
	usdPerExecutedQuery: "0.014",
	depositQueries: 4,
} as const;

const observedAt = "2026-12-04";
type ToapisGroundingBillingEvidence = Readonly<{
	observedAt: typeof observedAt;
	model: string;
	url: string;
	markdownSha256: string;
	line: number;
	quote: string;
}> &
	typeof toapisGroundingBillingTerms;

export const toapisGroundingBillingEvidence: readonly ToapisGroundingBillingEvidence[] = [
	{
		model: "gemini-3-pro-image-official",
		url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3-pro-image-official/generation",
		markdownSha256: "c556f4cb574c6e80ce9bf52e851f931f1c436d1ed4298854e736a0ec08ed1887",
		line: 135,
		quote:
			"Billed per executed search query at $0.014 per query. A deposit of up to 4 queries is reserved when the request is submitted, and unused queries are refunded at settlement.",
		observedAt,
		...toapisGroundingBillingTerms,
	},
	{
		model: "gemini-3.1-flash-image-preview",
		url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3.1-flash/generation",
		markdownSha256: "9187dfa3b654cb503804b826e4f4478ff01a3e69eb9eca7f798635e628cfe831",
		line: 125,
		quote:
			"Billed per executed search query at $0.014 per query. A deposit for up to 4 queries is reserved at submission; unused queries are refunded at settlement.",
		observedAt,
		...toapisGroundingBillingTerms,
	},
	{
		model: "gemini-3.1-flash-image-official",
		url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3.1-flash-official/generation",
		markdownSha256: "5100934ab83d389bf808a28f139be20fce81d29bdc37ba942bee874f1a597dd3",
		line: 132,
		quote:
			"Billed per executed search query at $0.014 per query. A deposit of up to 4 queries is reserved when the request is submitted, and unused queries are refunded at settlement.",
		observedAt,
		...toapisGroundingBillingTerms,
	},
	{
		model: "gemini-nano-banana-2.1-official",
		url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-2.1-official/generation",
		markdownSha256: "ef02ebfc15a894967633a164cb6f229c7c59e2c09439a7b72caf33fc70bd4534",
		line: 127,
		quote:
			"Billed per executed search query at $0.014 per query. A deposit for up to 4 queries is reserved when the request is submitted; unused queries are refunded at settlement.",
		observedAt,
		...toapisGroundingBillingTerms,
	},
];
