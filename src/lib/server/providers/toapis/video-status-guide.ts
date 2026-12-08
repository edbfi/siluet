/**
 * The ToAPIs video status guide as reviewed (G11a admission review, re-read 2026-12-08). Count
 * notes bind this digest, and `catalog:drift` watches the page at it. A re-pin that records a new
 * digest here leaves every note bound to the old one stale until a review rebinds it.
 */
export const videoStatusGuide = {
	url: "https://docs.toapis.com/docs/en/api-reference/tasks/video-status.md",
	accessed: "2026-12-08",
	sha256: "db6d92181116c2626d5ac868a8d847715c66c1dcefcf82af6121f6cfac3077f7",
	/** The lines a one-output count note reads. */
	oneOutput: [
		{ line: 501, quote: "Get video from `result.data[0].url`" },
		{ line: 397, quote: "Video data array" },
	],
} as const;
