import {
	referenceFileByteLimit,
	referenceFileShapeError,
} from "#lib/shared/image-studio/derived.ts";
import { fileLimitMessage } from "#lib/shared/image-studio/file-edit.ts";
import { capitalised, type SlotSources, slotLabel } from "#lib/shared/image-studio/references.ts";
import type { QueueReferences } from "#lib/shared/media-catalog/queue-row.ts";
import type { PricingProvider } from "#lib/shared/pricing/feeds.ts";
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

export function referenceRequirement({ min, max }: { min: number; max: number }) {
	const offline = "Other formats stay available for offline Review.";
	// Optional references: Queue requires none, so it states what it takes.
	if (!min)
		return max === 1
			? `Queue takes one optional reference, a public image URL or a local JPEG or PNG file. ${offline}`
			: `Queue takes up to ${max} references, each a public image URL or a local JPEG or PNG file. ${offline}`;
	const range = min === max ? `${max}` : `${min}–${max}`;
	return `Queue requires ${range} public image ${max === 1 ? "URL or local JPEG or PNG file" : "URLs or local JPEG and PNG files"}. ${offline}`;
}
