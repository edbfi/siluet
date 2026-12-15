import { fillTemplate } from "../../../../shared/image-studio/derived-request";
import { filePlaceholder, slotPlaceholder } from "../../../../shared/image-studio/file-edit";
import { poyoImageUrl } from "../../../../shared/image-studio/poyo-derived";
import { parseReferenceUrl, slotLabel } from "../../../../shared/image-studio/references";
import { bodySnapshot, fieldSnapshot } from "../../prompts/snapshot";
import { derivedImageOutput, imageJobContract } from "../../queue/contract";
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
	const { format, count } = derivedImageOutput(resolved.template);
	const positioned = positionedContractFor(resolved.template);
	return {
		key: live.key,
		roles: live.slots.map((_, i) =>
			live.draft.elementViews
				? slotLabel(i + 1, resolved.sources)
				: i < (live.draft.references?.length ?? 0)
					? "reference"
					: "guide",
		),
		contract: positioned
			? JSON.stringify(positioned)
			: imageJobContract(
					resolved.row.key,
					resolved.row.contract,
					format,
					resolved.sources,
					count,
					live.slots.length,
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
	{ schemas, template, sources }: ResolvedImage,
): FileDispatch {
	const elements = sources && "elementViews" in sources ? sources : undefined;
	const host = new URL(filePlaceholder).hostname;
	const usable = (url: string) => {
		const parsed = parseReferenceUrl(url);
		return parsed && parsed.url === url && parsed.hostname.replace(/\.$/, "") !== host;
	};
	const filled = (uploaded: (position: number) => string) => {
		const request = fillTemplate(
			template,
			Object.fromEntries(live.files.map(({ position }) => [position, uploaded(position)])),
		);
		return request && validDerivedBody(live.key, schemas, request) ? request : null;
	};
	return {
		...(elements && { elements }),
		input: live.input,
		slots: live.slots,
		files: live.files,
		build: (urls) => {
			const request = filled((position) => urls[position - 1]);
			if (!elements) return request;
			if (!request || request.url !== poyoImageUrl || urls.length !== live.slots.length)
				return null;
			const { image_urls, kling_elements } = request.body.input;
			if (
				image_urls?.length !== elements.references ||
				kling_elements?.length !== elements.elementViews.length ||
				kling_elements.some(
					(group, i) => group.element_input_urls.length !== elements.elementViews[i],
				)
			)
				return null;
			const actual = [
				...image_urls,
				...kling_elements.flatMap((group) => group.element_input_urls),
			];
			if (actual.length !== urls.length || actual.some((url, i) => url !== urls[i] || !usable(url)))
				return null;
			return request;
		},
		accepts: (current, url) =>
			(!elements || (live.files.some((file) => file.position === current) && !!usable(url))) &&
			filled((position) => (position === current ? url : slotPlaceholder(position))) !== null,
	};
}
