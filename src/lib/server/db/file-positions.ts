import { readSetSave, sameSetSave } from "../../shared/gallery/image-set";
import {
	elementLimits,
	isKlingElementJob,
	isKlingElementKey,
	isKlingSet,
	klingSeriesSave,
} from "../../shared/gallery/kling-image-set";
import {
	elementSources,
	isLocalizedKey,
	localReferenceLimit,
	maxReferenceSlots,
	referenceCap,
	validSources,
} from "../../shared/image-studio/references";
import {
	isMuseImage2Edit,
	isMuseImage2EditJob,
	museImage2Max,
} from "../../shared/media-catalog/muse";
import type { ProviderId } from "../../shared/providers/connections";
import type { InventoryKey } from "../../shared/providers/inventory";
import { contracts, poyoImageAdapter } from "../services/queue/contracts/adapters";

export type FileOperation = {
	provider: ProviderId;
	model: string;
	operation: string | null;
	contract: string | null;
};

/** The link total is signed with the draft and retained alongside the role counts. */
export function localizedSources(key: InventoryKey, value: unknown, total: unknown) {
	const roles = validSources(value);
	if (
		roles &&
		"masks" in roles &&
		total === 2 + roles.guides &&
		isLocalizedKey(key) &&
		Object.keys(key).length === 4
	)
		return roles;
}

/**
 * The role counts a stored contract holds, or undefined, never throwing, for a NULL or unreadable
 * contract, a missing or malformed value, or counts that do not sum to the job's `total`
 * references. File jobs also check image_job.file_references. Link-only edits use the total
 * from the signed draft at claim. Jobs falls back to positions for unreadable counts.
 */
export function contractSources(
	contract: string | null,
	total: number | null,
	operation?: string | null,
) {
	if (contract === null) return undefined;
	try {
		const stored = JSON.parse(contract) as {
			v?: unknown;
			adapter?: unknown;
			operationKey?: InventoryKey;
			references?: unknown;
			save?: unknown;
			sources?: Record<string, unknown>;
		};
		const localized =
			operation === "localized-mask-image-edit" ||
			stored.operationKey?.operation === "localized-mask-image-edit" ||
			(stored.sources && "masks" in stored.sources);
		const elements = stored.sources && "elementViews" in stored.sources;
		if (localized || elements) {
			const { operationKey: key, references } = stored;
			if (
				stored.v !== 1 ||
				stored.adapter !== poyoImageAdapter ||
				!key ||
				(operation !== undefined && key.operation !== operation) ||
				typeof references !== "number" ||
				(total !== null && total !== references)
			)
				return undefined;
			if (localized) return localizedSources(key, stored.sources, references);
			if (
				!stored.sources ||
				Object.keys(key).length !== 4 ||
				!isKlingElementKey(key) ||
				Object.keys(stored.sources).length !== 2
			)
				return undefined;
			if (isKlingSet(key)) {
				const save = readSetSave(stored.save);
				if (!save || save.count > 10 || !sameSetSave(save, klingSeriesSave(save.count)))
					return undefined;
			}
			const roles = elementSources(references, stored.sources.elementViews, ...elementLimits(key));
			return roles && roles.references === stored.sources.references ? roles : undefined;
		}
		const sources = validSources(stored.sources);
		return sources && sources.references + sources.guides === total ? sources : undefined;
	} catch {
		return undefined;
	}
}

/** Count local slots before copy sharing. Muse uses ordinary images, Kling needs grouped views. */
export function validFilePositions(job: FileOperation, total: number, files: number) {
	if (job.operation === "localized-mask-image-edit") return false;
	if (!Number.isSafeInteger(total) || total < 1 || files > total) return false;
	if (isMuseImage2EditJob(job)) {
		if (!job.contract || total > museImage2Max) return false;
		try {
			const stored = JSON.parse(job.contract);
			return (
				stored?.v === 1 &&
				stored.adapter === contracts.toapis.image.adapter &&
				isMuseImage2Edit(stored.operationKey) &&
				Object.keys(stored.operationKey).length === 4 &&
				stored.result?.responseModel === job.model &&
				stored.sources === undefined &&
				stored.references === total
			);
		} catch {
			return false;
		}
	}
	if (files > localReferenceLimit(job.provider)) return false;
	if (!isKlingElementJob(job)) return total <= maxReferenceSlots;
	// O3 text uploads views alone, so its files always need their grouping.
	if (total <= referenceCap && job.operation !== "text-to-image") return true;
	const sources = contractSources(job.contract, total, job.operation);
	return !!sources && "elementViews" in sources;
}
