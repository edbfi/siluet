import { fillTemplate } from "../../../../shared/image-studio/derived";
import { slotPlaceholder } from "../../../../shared/image-studio/file-edit";
import { bodySnapshot, fieldSnapshot } from "../../prompts/snapshot";
import { derivedImageCount, derivedImageFormat, imageJobContract } from "../../queue/contract";
import { validDerivedBody } from "../../queue/derived";
import { positionedContractFor } from "../../queue/positioned-contract";
import type { FileIntent } from "../draft-review";
import type { DerivedFileRequest, FileDispatch, FileRequest } from "../request";
import type { ResolvedImage } from "./resolution";

/** What an image edit claims: each file's stage once, at its own slot. */
export const imageClaim = (live: FileRequest | DerivedFileRequest) => ({
	claimed: live.files.map(({ position, stage }) => ({ stage, positions: [position] })),
	uploads: live.files.map(({ position }) => position),
});

export function seedreamIntent(live: FileRequest): FileIntent {
	return {
		key: live.entry.key,
		contract: null,
		snapshot: () =>
			bodySnapshot(
				"image",
				{
					provider: live.input.provider,
					model: live.input.model,
					operation: live.entry.key.operation,
				},
				live.request.body,
			),
	};
}

export function derivedIntent(live: DerivedFileRequest, resolved: ResolvedImage): FileIntent {
	const positioned = positionedContractFor(resolved.template);
	return {
		key: live.key,
		roles: live.slots.map((_, i) =>
			i < (live.draft.references?.length ?? 0) ? "reference" : "guide",
		),
		contract: positioned
			? JSON.stringify(positioned)
			: imageJobContract(
					resolved.row.key,
					resolved.row.contract,
					derivedImageFormat(resolved.template),
					resolved.sources,
					derivedImageCount(resolved.template),
				),
		snapshot: () =>
			fieldSnapshot(
				"image",
				resolved.row.key,
				resolved.template.body,
				resolved.options,
				resolved.row.fields,
			),
	};
}

/**
 * The dispatcher's send for a derived template: each upload's URL in its slot, then both
 * schemas again before the POST. A receipt is checked in its own slot before it is stored.
 */
export function derivedSend(
	live: DerivedFileRequest,
	{ schemas, template }: ResolvedImage,
): FileDispatch {
	const filled = (uploaded: (position: number) => string) => {
		const request = fillTemplate(
			template,
			Object.fromEntries(live.files.map(({ position }) => [position, uploaded(position)])),
		);
		return request && validDerivedBody(live.key, schemas, request) ? request : null;
	};
	return {
		input: live.input,
		slots: live.slots,
		files: live.files,
		build: (urls) => filled((position) => urls[position - 1]),
		accepts: (current, url) =>
			filled((position) => (position === current ? url : slotPlaceholder(position))) !== null,
	};
}
