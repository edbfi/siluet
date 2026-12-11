import type { WatchedPage } from "./drift";

// Runware's Seedance 2.5 Markdown, read 2026-12-11. The table maps 1080p (16:9) to
// 1920 × 1080 for bytedance:seedance@2.5. C2 uses it as frame evidence for the
// Poyo.ai sample. Runware's outputFormat description applies to its own route.
export const seedanceHevcFramePage = {
	kind: "evidence-source",
	url: "https://runware.ai/docs/models/bytedance-seedance-2-5.md",
	note: "C2 Seedance 2.5 text frame evidence",
	quoted: {
		quotes: ["# Seedance 2.5", "- **ID**: `bytedance:seedance@2.5`"],
		sections: [
			{
				from: "The following dimension combinations are supported:",
				to: "## Notes",
				sha256: "030a69a59c5632f14b9c8fb1eb74b6f302d1254effbcec40398e6caac38c8d6f",
			},
		],
	},
} as const satisfies WatchedPage;
