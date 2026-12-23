import { ratioFor, referenceFileShapeError } from "../../../../shared/image-studio/derived";
import type { StageDescriptor } from "../../../../shared/image-studio/file-edit";
import {
	isQwenWebpKey,
	withinQwenWebpDimensions,
} from "../../../../shared/image-studio/local-webp";
import {
	localReferenceLimit,
	referenceSlotLimit,
} from "../../../../shared/image-studio/references";
import { billedTierOf } from "../../../../shared/media-catalog/billed-tier";
import type { QueueReferences } from "../../../../shared/media-catalog/queue-row";
import type { InventoryKey } from "../../../../shared/providers/inventory";
import { withinGifDimensions } from "../../media-cleanup/gif";
import { withinWebpDimensions } from "../../media-cleanup/webp";
import type { StageMode } from "../../media-staging/stages";
import type { PendingReview } from "../pending";
import type { DerivedFileRequest, FileRequest } from "../request";
import type { StagedFiles } from "../staged-files";
import type { ResolvedImage } from "./resolution";

/**
 * More local files than the provider uploads in one request, refused before any token, row,
 * stage or upload is read. `claimFileSlots` never stored more, so no claimed job loses its replay.
 */
export function uploadRefusal(live: DerivedFileRequest) {
	const { provider } = live.input;
	const files = live.files.length;
	const limit = localReferenceLimit(provider, referenceSlotLimit(live.key));
	return files > limit ? ({ error: "uploads", provider, files, limit } as const) : null;
}

/** Only a pending first reference can still change the quoted tier or matched ratio. */
export function recordPendingReference(
	live: DerivedFileRequest,
	{ row, options }: ResolvedImage,
	pending: PendingReview,
) {
	const [first] = live.slots;
	if (first?.kind !== "file" || !pending.handles.has(first.stage.handle)) return;
	if (
		row.fields.some((field) => {
			const tier = billedTierOf(field, options);
			return tier && "atMost" in tier;
		})
	)
		pending.unresolved.push("price");
	if (!pending.ratioChosen && ratioFor(row, options, { width: 1, height: 1 })?.matched)
		pending.unresolved.push("aspect ratio");
}

/** Only the stage registry knows a file's prepared dimensions. Public links have no stage. */
export function shapeRefusal(
	live: StagedFiles,
	modes: readonly StageMode[],
	references: QueueReferences | undefined,
	key: InventoryKey,
	pending?: ReadonlySet<string>,
) {
	const index = modes.findIndex((mode, index) => {
		const { handle, mime } = live.files[index].stage;
		if (pending?.has(handle)) return false;
		if (referenceFileShapeError(references, mode)) return true;
		if (mime === "image/webp")
			return !(isQwenWebpKey(key) ? withinQwenWebpDimensions(mode) : withinWebpDimensions(mode));
		return mime === "image/gif" && !withinGifDimensions(mode);
	});
	return index === -1 ? null : { error: "invalid" as const, position: live.files[index].position };
}

/** Replace the staged descriptors in both the upload list and the ordered, signed slots. */
export function renewedReferences<T extends FileRequest | DerivedFileRequest>(
	live: T,
	reviewed: readonly { descriptor: StageDescriptor }[],
): T {
	const files = live.files.map((file, index) => ({ ...file, stage: reviewed[index].descriptor }));
	return {
		...live,
		files,
		slots: live.slots.map((slot, index) => {
			const file = files.find(({ position }) => position === index + 1);
			return file ? { kind: "file", stage: file.stage } : slot;
		}),
	};
}
