import { fillTemplate } from "../../../../shared/image-studio/derived-request";
import { mapElements } from "../../../../shared/image-studio/element-fields";
import { isPublicReferenceUrl, slotPlaceholder } from "../../../../shared/image-studio/file-edit";
import { poyoImageUrl } from "../../../../shared/image-studio/poyo-derived";
import { slotLabel } from "../../../../shared/image-studio/references";
import { isMuseImage2Edit } from "../../../../shared/media-catalog/muse";
import { bodySnapshot, fieldSnapshot } from "../../prompts/snapshot";
import { derivedImageOutput, imageJobTerms } from "../../queue/contract";
import { validDerivedBody } from "../../queue/derived";
import { positionedContractFor } from "../../queue/positioned-contract";
import type { FileIntent } from "../draft-review";
import type { DerivedFileRequest, FileDispatch, FileRequest } from "../request";
import type { Relationship } from "./nano";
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

export function derivedIntent(
	live: DerivedFileRequest,
	resolved: ResolvedImage,
	relation?: Relationship,
): FileIntent {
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
			: JSON.stringify({
					...imageJobTerms(
						resolved.row.key,
						resolved.row.contract,
						format,
						resolved.sources,
						count,
						live.slots.length,
					),
					...relation,
				}),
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
) {
	const muse = isMuseImage2Edit(live.key);
	const elements = sources && "elementViews" in sources ? sources : undefined;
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
			if (muse) {
				const actual =
					request && request.url !== poyoImageUrl ? request.body.image_urls : undefined;
				return Array.isArray(actual) &&
					actual.length === live.slots.length &&
					actual.length === urls.length &&
					new Set(actual).size === actual.length &&
					actual.every((url, i) => url === urls[i] && isPublicReferenceUrl(url))
					? request
					: null;
			}
			if (!elements) return request;
			if (!request || request.url !== poyoImageUrl || urls.length !== live.slots.length)
				return null;
			const { image_urls = [] } = request.body.input;
			const groups: (readonly string[])[] = [];
			mapElements(request.body.input, (views) => {
				groups.push(views);
				return [...views];
			});
			if (
				image_urls.length !== elements.references ||
				groups.length !== elements.elementViews.length ||
				groups.some((views, i) => views.length !== elements.elementViews[i])
			)
				return null;
			const actual = [...image_urls, ...groups.flat()];
			if (
				actual.length !== urls.length ||
				actual.some((url, i) => url !== urls[i] || !isPublicReferenceUrl(url))
			)
				return null;
			return request;
		},
		accepts: (current, url) =>
			(!(elements || muse) ||
				(live.files.some((file) => file.position === current) && isPublicReferenceUrl(url))) &&
			filled((position) => (position === current ? url : slotPlaceholder(position))) !== null,
	} satisfies FileDispatch;
}
