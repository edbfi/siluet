export const assetReviewDisclosure =
	"Asset review can keep the task queued for up to 20 minutes per round by default. Siluet checks for the first 10 minutes, then for 5 minutes after each 5-minute pause. Refresh status in Jobs can check sooner unless ToAPIs asks Siluet to wait. ToAPIs documents no video generation fee for a failed asset review. Jobs shows a refund only when billing confirms it.";

export const fallbackPriceDisclosure =
	"Fallback may be available on eligible accounts and regions. Its availability and price are unknown.";

export const unknownVideoPriceAcceptance =
	"I accept the unknown price and Gallery Save limitations.";

/** Seedance text generation guides checked on 2026-12-21. */
export function seedanceSearchDisclosure(requested: boolean) {
	return [
		requested
			? "Web search requested. ToAPIs may use your prompt for external queries. Recipients, retention, query count, citations and additional cost are unknown. Requesting search does not guarantee a search."
			: "Web search omitted.",
		"ToAPIs does not document the web search default. Siluet verified nested objects offline on MiniMax-Hailuo-02 using the schema read on 2026-12-14. Web search was not tested individually. Siluet checked the Seedance schema on 2026-12-21.",
	];
}
