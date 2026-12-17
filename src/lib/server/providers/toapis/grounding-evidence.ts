/**
 * ToAPIs Gemini grounding billing evidence (G10a, re-sourced 2026-12-09).
 *
 * For billable search, the API pages originally stated "$0.014 per query". On 2026-12-09 they
 * listed per-query billing and the 4-query deposit, pointing to the model pricing page for the rate.
 * Read anonymously on 2026-12-09, the public model guide of each Official ID lists the rate in its
 * pricing table; the guide is rendered HTML that changes between reads, so it is cited by URL,
 * date and quote without a digest. Neither the guide nor the public catalog
 * (https://toapis.com/pricing) lists a grounding rate for `gemini-3.1-flash-image-preview`, so its
 * rate is unpublished. Grounding totals stay unknown either way and need consent
 * (docs/decisions.md, "Grounding on is unknown"). Review reads only the deposit count and the
 * published rates, from `shared/pricing/toapis-grounding-rate.ts`; the test keeps them equal.
 */
const observedAt = "2026-12-09";

/** Standard's generation guide includes search in the image rate (see also lines 790, 795–797). */
export const nanoStandardGroundingEvidence = {
	model: "gemini-nano-banana-3",
	url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3/generation",
	markdownSha256: "d63bcd6200269a7cd2e43aba6601deea9c440ed09f41190bcf501bb7365ee74f",
	observedAt: "2026-12-12",
	line: 454,
	quote:
		"In standard generation and reference editing, you can enable web and image search grounding (`metadata.grounding`), tune reasoning depth (`metadata.thinkingConfig.thinkingLevel`), set reference image fidelity (`metadata.media_resolution`), and choose top-level `output_format` at no extra surcharge. Note that Standard edition responses do not return `grounding_metadata` citation links",
} as const;

/** Where the per-query rate comes from, or why there is none. */
type ToapisGroundingRate =
	| Readonly<{
			state: "published";
			usdPerExecutedQuery: string;
			url: string;
			observedAt: string;
			/** The guide's pricing-table row, its cells joined by " · ". */
			quote: string;
	  }>
	| Readonly<{ state: "unpublished"; observedAt: typeof observedAt; reason: string }>;

type ToapisGroundingBillingEvidence = Readonly<{
	model: string;
	/** The API page and its line stating the per-query billing and the deposit. */
	url: string;
	markdownSha256: string;
	observedAt: string;
	line: number;
	quote: string;
	rate: ToapisGroundingRate;
}>;

const depositQuote =
	"Billed per executed search query (see the model pricing page and your account configuration for current rates). A deposit of up to 4 queries is reserved when the request is submitted, and unused queries are refunded at settlement.";

const guideRow = {
	state: "published",
	usdPerExecutedQuery: "0.014",
	observedAt,
	quote: "Web search (Grounding) · 2.8 credits / query · $0.014 / query",
} as const;

export const toapisGroundingBillingEvidence: readonly ToapisGroundingBillingEvidence[] = [
	{
		model: "gemini-3-pro-image-official",
		url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3-pro-image-official/generation",
		markdownSha256: "0135fb6feaa60c4b1724d98299e374d95836c2d8033a467d17d511b55485097e",
		observedAt,
		line: 135,
		quote: depositQuote,
		rate: { ...guideRow, url: "https://toapis.com/model-guide/gemini-3-pro-image-official" },
	},
	{
		model: "gemini-3.1-flash-image-preview",
		url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3.1-flash/generation",
		markdownSha256: "2e4fa2bc388b84d2b87e582b207c7e5b165ad2c089923b8a0e497f0ddbde54f9",
		observedAt,
		line: 125,
		quote: depositQuote,
		rate: {
			state: "unpublished",
			observedAt,
			reason:
				"https://toapis.com/model-guide/gemini-3-1-flash-image-preview and https://toapis.com/pricing list no grounding add-on for this ID",
		},
	},
	{
		model: "gemini-3.1-flash-image-official",
		url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-3.1-flash-official/generation",
		markdownSha256: "6de977fb52a139f8413f60f2a7365569a934edbffb8590c4670990129cc8f10e",
		observedAt,
		line: 132,
		quote: depositQuote,
		rate: { ...guideRow, url: "https://toapis.com/model-guide/gemini-3-1-flash-image-official" },
	},
	{
		model: "gemini-nano-banana-2.1-official",
		url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-2.1-official/generation",
		markdownSha256: "0c3ea44e12d130484c9970d174178580fc6354153af44f074d663b47a3b0657f",
		observedAt,
		line: 127,
		quote: depositQuote,
		rate: { ...guideRow, url: "https://toapis.com/model-guide/gemini-nano-banana-2-1-official" },
	},
	{
		model: "gemini-nano-banana-3-official",
		url: "https://docs.toapis.com/docs/en/api-reference/images/gemini-nano-banana-3-official/generation",
		markdownSha256: "bbcfc6f6b51db49d842a40e67ecdaf6fa0f6a52dfc3c45312584225867d634cf",
		observedAt: "2026-12-12",
		line: 176,
		quote:
			"Billed per executed search query at `$0.014` per query; a deposit for up to `4` queries is reserved on submission and unused queries are refunded at settlement.",
		rate: {
			...guideRow,
			observedAt: "2026-12-11",
			url: "https://toapis.com/model-guide/gemini-nano-banana-3-official",
		},
	},
];
