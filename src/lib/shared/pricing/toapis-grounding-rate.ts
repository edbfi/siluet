/**
 * What Review states about ToAPIs Gemini grounding: the deposit each request reserves, and the
 * per-query USD rate each ID's public model guide lists. An ID with grounding but no entry has no
 * published rate. The evidence lives server-side in `server/providers/toapis/grounding-evidence.ts`,
 * whose test keeps these values equal to it.
 */
export const toapisGroundingDepositQueries = 4;

export const toapisGroundingUsdPerQuery: Readonly<Record<string, string>> = {
	"gemini-3-pro-image-official": "0.014",
	"gemini-3.1-flash-image-official": "0.014",
	"gemini-nano-banana-2.1-official": "0.014",
	"gemini-nano-banana-3-official": "0.014",
};
