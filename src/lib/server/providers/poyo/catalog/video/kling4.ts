import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../../shared/media-catalog/canonical";
import type { QueueKey, VideoQueueRow } from "../../../../../shared/media-catalog/queue-row";
import type { ReviewedRule, RowSchemas } from "../../../../../shared/media-catalog/schema";
import { klingLink, withinKlingLimits } from "../../../../../shared/video-studio/kling-references";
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
const publicWireLink = (value: unknown) => klingLink(value) && value === value.trim();

// The closed image branch satisfies oneOf and OpenAPI's single-property rule.
// No element can match contains(element_input_video_urls), so the count is zero.
function subjectViews(value: unknown): number[] | null {
	if (!Array.isArray(value) || !value.length || value.length > 7) return null;
	const counts: number[] = [];
	for (const subject of value) {
		if (
			!subject ||
			typeof subject !== "object" ||
			Object.keys(subject).length !== 1 ||
			!Object.hasOwn(subject, "element_input_urls")
		)
			return null;
		const links = subject.element_input_urls;
		if (
			!Array.isArray(links) ||
			links.length < 2 ||
			links.length > 4 ||
			!Array.from(links).every(publicWireLink)
		)
			return null;
		counts.push(links.length);
	}
	return counts;
}
function referenceBody(body: Readonly<Record<string, unknown>>) {
	const links = body.reference_image_urls;
	const start = Object.hasOwn(body, "image_urls");
	const views = Object.hasOwn(body, "kling_elements") ? subjectViews(body.kling_elements) : [];
	return (
		views &&
		Array.isArray(links) &&
		Array.from(links).every(publicWireLink) &&
		(!start ||
			(Array.isArray(body.image_urls) &&
				body.image_urls.length === 1 &&
				publicWireLink(body.image_urls[0]))) &&
		withinKlingLimits(links.length, Number(start), views) &&
		body.aspect_ratio !== "auto"
	);
}
export const kling4Rules: readonly ReviewedRule[] = [
	...(["catalog", "rest"] as const).map(
		(source): ReviewedRule => ({
			...klingRule,
			source,
			schemaSha256: kling4Schemas[source],
			id: `kling-4.0-image-subjects-${source}`,
			operations: [r2v],
			field: "kling_elements",
			constructs:
				source === "catalog"
					? ["nested object", "contains", "minContains", "maxContains"]
					: ["nested object"],
			quote:
				source === "catalog"
					? "Up to 7 position-based image or video subjects"
					: "Use @Element1, @Element2, and so on in the prompt.",
			check: (value) =>
				subjectViews(value) ? null : "requires two to four public views per subject",
		}),
	),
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
					[...allowed].some((key) => !Object.hasOwn(body, key)) ||
					Object.keys(body).some(
						(key) =>
							!allowed.has(key) &&
							!(operation === r2v && (key === "image_urls" || key === "kling_elements")),
					)
				)
					return "requires a single prompt and only the selected mode’s fields";
				if (body.dynamic_range !== "sdr") return "requires SDR";
				if (
					frame &&
					(!Array.isArray(body.image_urls) || body.image_urls.length !== (operation === ff ? 1 : 2))
				)
					return "requires the selected frames";
				if (operation === r2v && !referenceBody(body))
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
