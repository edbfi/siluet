import { createHash } from "node:crypto";
import { elementLimits, isKlingElementKey } from "../../../shared/gallery/kling-image-set";
import { elementSources, maxReferenceSlots } from "../../../shared/image-studio/references";
import { isMuseImage2Edit, museImage2Max } from "../../../shared/media-catalog/muse";
import { seedanceEditOperation } from "../../../shared/media-catalog/registry";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import {
	isStageGeneration,
	type StagedMediaDescriptor,
} from "../../../shared/media-staging/descriptor";
import type { InventoryKey } from "../../../shared/providers/inventory";
import { seedanceReferenceKind } from "../../../shared/video-studio/seedance-references";
import { isRecord } from "../../providers/connection-check";
import { opaqueId } from "../media-staging/opaque-id";
import type { FileStages, StageMode } from "../media-staging/stages";
import type { FileScope } from "./draft-review";

export type PendingReview = {
	handles: ReadonlySet<string>;
	ratioChosen: boolean;
	unresolved: string[];
};

/** Adapt only Review's local slot syntax to the existing closed operation parsers.
 * Ephemeral handles never enter the stage registry, a final token, or the response. */
export function projectPending(body: Record<string, unknown>, scope: FileScope) {
	if (!isRecord(body.draft)) return false;
	const draft = body.draft;
	const projected = new Map<string, StagedMediaDescriptor>();
	const handles = new Set<string>();
	for (const name of ["frames", "references", "guides"]) {
		const slots = draft[name];
		if (!Array.isArray(slots)) continue;
		if (
			slots.length > maxReferenceSlots &&
			(name !== "references" ||
				!isRecord(body.operationKey) ||
				draft.operation !== body.operationKey.operation ||
				draft.model !== body.operationKey.model ||
				Object.hasOwn(draft, "guides") ||
				(isMuseImage2Edit(body.operationKey)
					? slots.length > museImage2Max || Object.hasOwn(draft, "elementViews")
					: !isKlingElementKey(body.operationKey as InventoryKey) ||
						!elementSources(
							slots.length,
							draft.elementViews,
							...elementLimits(body.operationKey as InventoryKey),
						)))
		)
			return false;
		for (const [index, slot] of slots.entries()) {
			if (!isRecord(slot) || slot.kind !== "pending") continue;
			const { draft: id, generation } = slot;
			if (!opaqueId(id) || !isStageGeneration(generation) || Object.keys(slot).length !== 3)
				return false;
			const wav =
				name === "references" &&
				index === slots.length - 1 &&
				isRecord(body.operationKey) &&
				seedanceReferenceKind(body.operationKey) === "image-audio";
			const mp4 =
				isRecord(body.operationKey) &&
				((name === "frames" &&
					index === 0 &&
					(body.operationKey.operation === seedanceEditOperation.key.operation ||
						body.operationKey.operation === "video-extension")) ||
					(name === "references" && seedanceReferenceKind(body.operationKey) === "video"));
			let stage = projected.get(id);
			if (!stage) {
				const handle = crypto.randomUUID();
				stage = {
					draft: id,
					generation,
					handle,
					digest: createHash("sha256").update(handle).digest("hex"),
					size: 1,
					deadline: 0,
					...(mp4
						? { mime: "video/mp4" as const }
						: wav
							? { mime: "audio/wav" as const }
							: { mime: "image/jpeg" as const }),
					transform: "none",
				};
				projected.set(id, stage);
				handles.add(handle);
			}
			if (stage.generation !== generation) return false;
			slots[index] = { kind: "file", stage };
		}
	}
	if (handles.size) {
		if ("ratioChosen" in body && typeof body.ratioChosen !== "boolean") return false;
		scope.pending = { handles, ratioChosen: body.ratioChosen === true, unresolved: [] };
		delete body.ratioChosen;
	}
	return true;
}

/** Renew only real stages. Map refusal indexes back to the original handles. */
export async function reviewStages<D extends StagedMediaDescriptor>(
	stages: FileStages,
	scope: FileScope,
	expected: readonly D[],
	setting: CleaningSetting,
) {
	const pending = scope.pending;
	if (!pending) return stages.reviewAll(scope, expected, setting.revision);
	const indexes = expected.flatMap(({ handle }, i) => (pending.handles.has(handle) ? [] : [i]));
	const result = await stages.reviewAll(
		scope,
		indexes.map((i) => expected[i]),
		setting.revision,
	);
	if ("stale" in result) return { stale: result.stale.map((i) => indexes[i]) };
	let next = 0;
	const reviewed = expected.map((stage): StageMode & { descriptor: D } => {
		if (!pending.handles.has(stage.handle)) return result.reviewed[next++];
		return {
			descriptor: { ...stage, transform: setting.enabled ? "none" : "original" },
			revision: setting.revision,
			rotated: false,
			width: 0,
			height: 0,
		};
	});
	return { reviewed };
}
