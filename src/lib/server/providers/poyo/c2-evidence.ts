import { createHash } from "node:crypto";
import { type C2Qualification, c2Admission } from "./c2-qualification";
import { poyoLayerEvidence } from "./layer-evidence";
import reissue from "./seedance-2.5-c2.2026-12-21-examples.json";
import { textFrameEvidence } from "./text-frame-evidence";

// Drift watches the full Runware Markdown used by the current issuance.
export const c2Host = reissue.host;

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
