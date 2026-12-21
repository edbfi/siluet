import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { sameQueueKey, type VideoQueueRow } from "../../../shared/media-catalog/queue-row";
import type { FrameBound } from "./catalog/frames/evidence";

export const seedanceProTextKey = {
	provider: "poyo",
	model: "seedance-1.0-pro",
	route: "POST /api/generate/submit",
	operation: "text-to-video",
} as const;

export type SeedanceProTextEvidence = {
	readonly openapi: string;
	readonly modelPage: string;
	readonly bytePlus: string;
	readonly bound: FrameBound;
};

// Offline only. Bind the entire held row as well as the two changes. A copied
// 720p digest cannot authorize a different hold, default, price or Save limit.
export function seedanceProTextCandidate(
	held: VideoQueueRow,
	evidence: SeedanceProTextEvidence,
): VideoQueueRow | undefined {
	if (!sameQueueKey(held.key, seedanceProTextKey) || held.cells?.held.length !== 1) return;
	const target = held.cells.held[0];
	if (target?.state !== "pending" || !target.envelope || target.cell.resolution !== "1080p") return;
	const cells = { ...held.cells, offered: [...held.cells.offered, target.cell], held: [] };
	const fields = held.fields.map((field) =>
		field.wire === "resolution" ? { ...field, preselect: "1080p" } : field,
	);
	const contract = createHash("sha256")
		.update(canonicalJson({ held, evidence, fields, cells }))
		.digest("hex");
	if (contract !== "fa7dd08fee639a81d8a5aa49eea9212fb3253366a93f8c83b5587103e3b18759") return;
	return { ...held, fields, cells, contract };
}
