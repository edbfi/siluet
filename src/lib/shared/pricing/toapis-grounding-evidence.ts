/**
 * ToAPIs Gemini grounding billing evidence (G10a, re-sourced 2026-12-09).
 *
 * Until 2026-12-09 each API page stated "$0.014 per query". Since then the pages state only the
 * per-query billing and the 4-query deposit, and point to "the model pricing page" for the rate.
 * Read anonymously on 2026-12-09, the public model guide of each Official ID lists the rate in its
 * pricing table; the guide is rendered HTML that changes between reads, so it is cited by URL,
 * date and quote without a digest. Neither the guide nor the public catalog
 * (https://toapis.com/pricing) lists a grounding rate for `gemini-3.1-flash-image-preview`, so its
 * rate is unpublished. Grounding totals stay unknown either way and need consent
 * (docs/decisions.md, "Grounding on is unknown").
 */
export const toapisGroundingDepositQueries = 4;

const observedAt = "2026-12-09";

/** Where the per-query rate comes from, or why there is none. */
export type ToapisGroundingRate =
	| Readonly<{
			state: "published";
			usdPerExecutedQuery: string;
			url: string;
			observedAt: typeof observedAt;
			/** The guide's pricing-table row, its cells joined by " · ". */
			quote: string;
	  }>
	| Readonly<{ state: "unpublished"; observedAt: typeof observedAt; reason: string }>;

type ToapisGroundingBillingEvidence = Readonly<{
	model: string;
	/** The API page and its line stating the per-query billing and the deposit. */
	url: string;
	markdownSha256: string;
	observedAt: typeof observedAt;
	line: number;
	quote: string;
	rate: ToapisGroundingRate;
}>;

const depositQuote =
	"Billed per executed search query (see the model pricing page and your account configuration for current rates). A deposit of up to 4 queries is reserved when the request is submitted, and unused queries are refunded at settlement.";

/**
 * What Review states: the per-query USD rate each ID's public model guide lists. An ID with
 * grounding but no entry has no published rate.
 */
export const toapisGroundingUsdPerQuery: Readonly<Record<string, string>> = {
	"gemini-3-pro-image-official": "0.014",
	"gemini-3.1-flash-image-official": "0.014",
	"gemini-nano-banana-2.1-official": "0.014",
};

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
];

/** The grounding rate evidence for a ToAPIs ID, or undefined where the ID has no grounding. */
export function toapisGroundingRate(model: string): ToapisGroundingRate | undefined {
	return toapisGroundingBillingEvidence.find((evidence) => evidence.model === model)?.rate;
}
