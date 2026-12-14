import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../../shared/media-catalog/canonical";
import { happyWanInputs } from "../../../../../shared/media-catalog/poyo-happywan";
import type { VideoQueueRow } from "../../../../../shared/media-catalog/queue-row";
import type { RowSchemas } from "../../../../../shared/media-catalog/schema";
import { poyoLayerEvidence } from "../../layer-evidence";

export const happyWanStatus = {
	url: "https://docs.poyo.ai/api-manual/task-management/status.md",
	sha256: "540295769ceee3d41c3b866f45086b10514ade31487a3877d4a7db11766cdcbb",
};

// The status guide is watched once, through the shared Poyo.ai layer evidence.
// A re-pin must also close new claims made against an older generated row.
export function happyWanStatusCurrent() {
	return (
		happyWanStatus.url === poyoLayerEvidence.status.url &&
		happyWanStatus.sha256 === poyoLayerEvidence.status.sha256
	);
}

export const happyWanManual = {
	url: "https://docs.poyo.ai/api-manual/video-series/happywan.md",
	sha256: "f9930c26b9464ffc44cd2faefaa441fc170250d740f7f3060cd2ec8725c848a2",
};
export const happyWanCatalogDigest =
	"75893a2f0d1a356978ce024d7b9cc82c84c49d344b7f5812a57767c761d0ce5d";
export const happyWanMaker = {
	api: "https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-api-reference",
	guide: "https://www.alibabacloud.com/help/en/model-studio/happywan-guide",
};

// Check both complete input schemas, including duration's two branches and default.
// The rule attached to each hash admits only 2–45 s for these generation keys.
export function happyWanGenerationMatches(
	row: VideoQueueRow,
	schemas: RowSchemas,
	input: Readonly<Record<string, unknown>>,
) {
	return (
		happyWanStatusCurrent() &&
		!row.localFrames &&
		!!row.references === (row.key.operation === "reference-to-video") &&
		row.d4.d4 === "closed-absent" &&
		row.d4.closedBy === "both" &&
		row.save?.seconds === 45 &&
		row.save.basis === "provider" &&
		input.output_format === "mp4" &&
		input.return_last_frame === false &&
		input.reference_task_type ===
			(row.key.operation === "reference-to-video" ? "reference" : "auto") &&
		(["catalog", "rest"] as const).every((source) => {
			const entry = schemas[source];
			return (
				!!entry?.schema &&
				entry.sha256 === happyWanInputs[source] &&
				createHash("sha256").update(canonicalJson(entry.schema)).digest("hex") === entry.sha256
			);
		})
	);
}
