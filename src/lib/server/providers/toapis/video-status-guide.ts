/**
 * The ToAPIs video status guide as reviewed (G11a admission review, re-read 2026-12-08), re-pinned
 * after ToAPIs' host-only change of 2026-12-09. Count notes bind this digest, and `catalog:drift`
 * watches the page at it. A re-pin that records a new digest here leaves every note bound to the
 * old one stale until a review rebinds it.
 */
export const videoStatusGuide = {
	url: "https://docs.toapis.com/docs/en/api-reference/tasks/video-status.md",
	accessed: "2026-12-09",
	sha256: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	/** The lines a one-output count note reads. */
	oneOutput: [
		{ line: 501, quote: "Get video from `result.data[0].url`" },
		{ line: 397, quote: "Video data array" },
	],
} as const;
