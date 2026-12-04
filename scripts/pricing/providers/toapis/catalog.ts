// The public ToAPIs pages the collector reads: the credit conversion and one model guide per
// priced model, named by its guide slug where it differs from the model ID.

export const conversionSourceUrl = "https://toapis.com/pricing";
const creditsPerUsd = "200";

export type PricingPage = { html: string; cacheAgeSeconds: number | null };

/** How a model guide prices its model. */
export type GuideSpec = Readonly<{
	model: string;
	/** The guide's URL slug, `https://toapis.com/model-guide/<slug>`. */
	slug: string;
	/** The guide's heading. */
	title: string;
	unit: "request" | "million-total-tokens";
	/** The parameters that select a rate, as the guide's quote rows name them. */
	tier: readonly string[];
	/** Parameters every quote row carries with this one value. */
	fixed?: Readonly<Record<string, string>>;
}>;

/** The guides of the shipped models. A run fails when either is unreadable. */
export const requiredGuides = [
	{
		model: "doubao-seedream-5-5",
		slug: "doubao-seedream-5-5",
		title: "Seedream 5.5",
		unit: "request",
		tier: ["resolution"],
	},
	{
		model: "seedance-2-5",
		slug: "seedance-2-5",
		title: "Seedance 2.5",
		unit: "million-total-tokens",
		tier: ["has_video_input", "resolution"],
		// Every row is quoted at the 30-second duration; the token rate is the same at any length.
		fixed: { duration: "30" },
	},
] as const satisfies readonly GuideSpec[];

export function readCreditConversion({ html }: PricingPage): typeof creditsPerUsd {
	let display = "";
	const canonical: (string | null)[] = [];
	new HTMLRewriter()
		.on('head link[rel="canonical"]', {
			element(element) {
				canonical.push(element.getAttribute("href"));
			},
		})
		.on('main a[href="/dashboard/billing"]', {
			text(chunk) {
				display += chunk.text;
			},
		})
		.transform(html);
	if (canonical.length !== 1 || canonical[0] !== conversionSourceUrl) {
		throw new Error("Unexpected ToAPIs canonical URL for credit conversion.");
	}
	// The page advertises one credit ≈ $0.005. Review the conversion if this changes.
	if (!/^1 credit\s*≈\s*\$0\.005$/.test(display.trim())) {
		throw new Error("The ToAPIs public credit conversion has changed or is missing.");
	}
	return creditsPerUsd;
}
