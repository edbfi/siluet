import type { WatchedPage } from "./drift";

// Runware's Seedance 2.5 Markdown, read 2026-12-11. The table maps 1080p (16:9) to
// 1920 × 1080 for bytedance:seedance@2.5. C2 uses it as frame evidence for the
// Poyo.ai sample. Runware's outputFormat description applies to its own route.
export const seedanceHevcFramePage = {
	kind: "evidence-source",
	url: "https://runware.ai/docs/models/bytedance-seedance-2-5.md",
	note: "C2 Seedance 2.5 text frame evidence",
	sha256: "44a85ef0773288c8f7039e67edd6fab48e107261fa038135d635b7ee3c6518ad",
} as const satisfies WatchedPage;
