import {
	referenceFileByteLimit,
	referenceFileShapeError,
} from "#lib/shared/image-studio/derived.ts";
import { fileLimitMessage } from "#lib/shared/image-studio/file-edit.ts";
import { type SlotSources, slotLabel } from "#lib/shared/image-studio/references.ts";
import type { QueueReferences } from "#lib/shared/media-catalog/queue-row.ts";
import type { PricingProvider } from "#lib/shared/pricing/feeds.ts";
import { capitalised } from "#lib/shared/text.ts";
import type { LocalCopies } from "../../studio/local-copy.svelte.ts";

/** Check staged files against the model, naming guides after the primary references. */
export function fileAvailability(
	localCopies: LocalCopies,
	localFileTotal: number,
	uploadProvider: PricingProvider,
	references?: QueueReferences,
	sources?: SlotSources,
) {
	const localFiles = localCopies.files;
	if (
		localFiles.length === localFileTotal &&
		localFiles.every(({ copy }) => copy.stage || copy.pendingSlot)
	) {
		if (!references?.file) return null;
		const limit = referenceFileByteLimit(uploadProvider, references);
		for (const { position, copy } of localFiles) {
			const size = copy.stage?.size ?? 0;
			if (size > limit)
				return fileLimitMessage(
					{ provider: uploadProvider, size, limit, position },
					copy.cleaned ? "cleaned copy" : "file",
					false,
					sources,
				);
			const problem = copy.shape && referenceFileShapeError(references, copy.shape);
			if (problem)
				return `${capitalised(slotLabel(position, sources))} ${problem}. Choose another image.`;
		}
		return null;
	}
	const waiting = localFiles.find(({ copy }) => !copy.stage);
	const status = waiting && localCopies.statusAt(waiting.position);
	if (localFiles.length === 1) return status || "Preparing the attached file…";
	return status
		? `${capitalised(slotLabel(waiting.position, sources))}: ${status}`
		: "Preparing the attached files…";
}
