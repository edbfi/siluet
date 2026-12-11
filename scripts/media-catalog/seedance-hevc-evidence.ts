import type { WatchedPage } from "./drift";

// Runware's Seedance 2.5 Markdown, read 2026-12-11. The table maps 1080p (16:9) to
// 1920 × 1080 for bytedance:seedance@2.5. C2 uses it as frame evidence for the
// Poyo.ai sample. Runware's outputFormat description applies to its own route.
export const seedanceHevcFramePage = {
	kind: "evidence-source",
	url: "https://runware.ai/docs/models/bytedance-seedance-2-5.md",
	note: "C2 Seedance 2.5 text frame evidence",
	quoted: {
		quotes: [],
		markdownModel: {
			title: "Seedance 2.5",
			id: "bytedance:seedance@2.5",
			section: "Compatibility & Validation",
			tableIntro: "The following dimension combinations are supported:",
			contextSha256: "c3ef96b572aff25ce250b2266b0a7d2715435e42a2e90b69423e57194dadb88d",
			tableSha256: "27cd4dcd408d8a5af86ca890c02907360d1aaa48432e0047d787356d26040599",
		},
	},
} as const satisfies WatchedPage;
