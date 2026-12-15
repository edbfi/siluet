import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../../shared/media-catalog/canonical";
import type { QueueKey, VideoQueueRow } from "../../../../../shared/media-catalog/queue-row";
import type { ReviewedRule, RowSchemas } from "../../../../../shared/media-catalog/schema";
import { poyoLayerEvidence } from "../../layer-evidence";
import { ff, flf, kling4Schemas, klingGeneration, r2v, text } from "./schemas";

export const kling4BillingBasis =
	"1ded27dadfd310c338f87e54e80a599a83452e32d59b71a740bdfb17c1662c5e";
export const kling4Manual = {
	url: "https://docs.poyo.ai/api-manual/video-series/kling-4-0.md",
	sha256: "1ad2a061eed40744ec4874e58d13b6d6a0795e11e6df4ce1525e31f37d71a193",
} as const;

// Kling 4.0's catalog allOf also describes editing, subjects, multi-shot prompts and HDR.
// Keep both schemas' ordinary property checks. Only the single-prompt branch can be sent.
const klingRule = {
	model: "kling-4.0",
	source: "catalog",
	schemaSha256: kling4Schemas.catalog,
} as const;
export const kling4Rules: readonly ReviewedRule[] = [
	...klingGeneration.map((operation): ReviewedRule => {
		const frame = operation === ff || operation === flf;
		const allowed = new Set([
			"prompt",
			"duration",
			"resolution",
			"dynamic_range",
			...(frame ? ["image_urls"] : ["aspect_ratio"]),
			...(operation === r2v ? ["reference_image_urls"] : []),
		]);
		return {
			...klingRule,
			id: `kling-4.0-generation-${operation}`,
			operations: [operation],
			field: null,
			constructs: ["allOf"],
			quote:
				"Mode priority is source video, non-empty references or subjects, first/last frames, then text.",
			check: (_, body) => {
				if (
					typeof body.prompt !== "string" ||
					!body.prompt.trim() ||
					Object.keys(body).length !== allowed.size ||
					Object.keys(body).some((key) => !allowed.has(key))
				)
					return "requires a single prompt and only the selected mode’s fields";
				if (body.dynamic_range !== "sdr") return "requires SDR";
				if (
					frame &&
					(!Array.isArray(body.image_urls) || body.image_urls.length !== (operation === ff ? 1 : 2))
				)
					return "requires the selected frames";
				if (
					operation === r2v &&
					(!Array.isArray(body.reference_image_urls) ||
						body.reference_image_urls.length < 1 ||
						body.reference_image_urls.length > 10 ||
						body.aspect_ratio === "auto")
				)
					return "requires one to ten images and an explicit ratio";
				if (
					body.resolution !== "720p" &&
					(frame || body.resolution !== "1080p" || body.aspect_ratio === "21:9")
				)
					return "unsupported output setting";
				return null;
			},
		};
	}),
	{
		...klingRule,
		id: "kling-4.0-duration",
		operations: klingGeneration,
		field: "duration",
		constructs: [],
		quote: "Generation defaults to 5 seconds",
		preselect: 5,
		check: () => null,
	},
	{
		...klingRule,
		id: "kling-4.0-text-ratio",
		operations: text,
		field: "aspect_ratio",
		constructs: [],
		quote: "Text defaults to 16:9",
		preselect: "16:9",
		check: () => null,
	},
];

export function isPoyoKling4(key: QueueKey) {
	return (
		key.provider === "poyo" &&
		key.model === "kling-4.0" &&
		key.route === "POST /api/generate/submit" &&
		klingGeneration.some((mode) => mode === key.operation)
	);
}

/** A matching schema label alone cannot vouch for a changed conditional branch. */
export function klingGenerationMatches(row: VideoQueueRow, schemas: RowSchemas) {
	return (
		poyoLayerEvidence.status.url === "https://docs.poyo.ai/api-manual/task-management/status.md" &&
		poyoLayerEvidence.status.sha256 ===
			"540295769ceee3d41c3b866f45086b10514ade31487a3877d4a7db11766cdcbb" &&
		row.basis === kling4BillingBasis &&
		row.fixed?.dynamic_range === "sdr" &&
		row.d4.d4 === "closed-absent" &&
		row.d4.closedBy === "both" &&
		row.save?.seconds === 30 &&
		row.save.basis === "provider" &&
		row.frames?.length ===
			(row.key.operation === ff ? 1 : row.key.operation === flf ? 2 : undefined) &&
		!!row.following === !!row.frames &&
		!!row.localFrames === !!row.frames &&
		!!row.references === (row.key.operation === r2v) &&
		(["catalog", "rest"] as const).every((source) => {
			const entry = schemas[source];
			return (
				!!entry?.schema &&
				entry.sha256 === kling4Schemas[source] &&
				createHash("sha256").update(canonicalJson(entry.schema)).digest("hex") === entry.sha256
			);
		})
	);
}
