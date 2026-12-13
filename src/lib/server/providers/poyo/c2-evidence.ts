import { createHash } from "node:crypto";
import { type C2Qualification, c2Admission } from "./c2-qualification";
import { poyoLayerEvidence } from "./layer-evidence";
import { textFrameEvidence } from "./text-frame-evidence";

// Runware's 2026-12-11 Markdown corroborates the 1,920 × 1,080 frame for
// bytedance:seedance@2.5. Only Poyo.ai's retained sample establishes its codec.
export const c2Host = {
	url: "https://runware.ai/docs/models/bytedance-seedance-2-5.md",
	sha256: "44a85ef0773288c8f7039e67edd6fab48e107261fa038135d635b7ee3c6518ad",
} as const;

// BytePlus publishes both Seedance 2.5 and 2.0 in the same 1080p table row.
// Drift hashes the embedded Markdown, excluding the page's dynamic markup.
const dimensions = textFrameEvidence["seedance-2"].vendor[0];

export function c2Evidence(provider: string): C2Qualification {
	return {
		pins: {
			provider,
			status: poyoLayerEvidence.status.sha256,
			maker: createHash("sha256").update(dimensions.escapedRow).digest("hex"),
			host: c2Host.sha256,
		},
		issuers: [c2Admission],
	};
}
