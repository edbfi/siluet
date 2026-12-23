import type { ComposerRow } from "../media-catalog/queue-row";
import type { ProviderId } from "../providers/connections";
import type { DerivedDraft } from "./derived";
import { mapElements } from "./element-fields";
import { slotPlaceholder } from "./file-edit";
import { buildPoyoDerivedTemplate, poyoImageUrl } from "./poyo-derived";
import { buildToapisDerivedTemplate, toapisImageUrl } from "./toapis-derived";

type TemplateBuilder = (
	row: ComposerRow,
	draft: DerivedDraft,
) => {
	method: "POST";
	url: string;
	body: { model: string };
};

const builders = {
	poyo: buildPoyoDerivedTemplate,
	toapis: buildToapisDerivedTemplate,
} satisfies Record<ProviderId, TemplateBuilder>;

export type ImageTemplate = ReturnType<(typeof builders)[keyof typeof builders]>;
type PoyoTemplate = ReturnType<typeof buildPoyoDerivedTemplate>;
type ToapisTemplate = ReturnType<typeof buildToapisDerivedTemplate>;

export function buildDerivedFor(row: ComposerRow, draft: DerivedDraft): ImageTemplate {
	return builders[row.key.provider](row, draft);
}

export function derivedPricedInput(request: ImageTemplate): Readonly<Record<string, unknown>> {
	switch (request.url) {
		case poyoImageUrl:
			return request.body.input;
		case toapisImageUrl: {
			const { model: _model, ...options } = request.body;
			return options;
		}
	}
}

/**
 * The template with each file slot's placeholder replaced by its upload's hosted URL, by 1-based
 * global slot position across `image_urls` and then `reference_image_urls`, or null when any slot
 * has no URL. The template itself is left unchanged.
 */
export function fillTemplate(
	template: PoyoTemplate,
	uploads: Readonly<Record<number, string>>,
): PoyoTemplate | null;
export function fillTemplate(
	template: ToapisTemplate,
	uploads: Readonly<Record<number, string>>,
): ToapisTemplate | null;
export function fillTemplate(
	template: ImageTemplate,
	uploads: Readonly<Record<number, string>>,
): ImageTemplate | null;
export function fillTemplate(
	template: ImageTemplate,
	uploads: Readonly<Record<number, string>>,
): ImageTemplate | null {
	const remaining = new Set(Object.keys(uploads));
	const fill = (list: readonly string[], offset: number) => {
		const filled: string[] = [];
		for (const [index, url] of list.entries()) {
			const position = offset + index + 1;
			const local = url === slotPlaceholder(position);
			if (local && !remaining.delete(String(position))) return null;
			const hosted = local ? uploads[position] : url;
			if (typeof hosted !== "string") return null;
			filled.push(hosted);
		}
		return filled;
	};
	switch (template.url) {
		case toapisImageUrl: {
			if (!template.body.image_urls) return template;
			const image_urls = fill(template.body.image_urls, 0);
			return image_urls && { ...template, body: Object.assign({}, template.body, { image_urls }) };
		}
		case poyoImageUrl: {
			const {
				image_urls: ordinary,
				reference_image_urls: guides,
				elements: named,
			} = template.body.input;
			// Elements alone still have views to fill.
			if (!ordinary && !named) return template;
			const urls = ordinary ?? [];
			const image_urls = fill(urls, 0);
			const reference_image_urls = guides && fill(guides, urls.length);
			if (!image_urls || reference_image_urls === null) return null;
			let offset = urls.length;
			let missing = false;
			const elements = mapElements(template.body.input, (views) => {
				const filled = fill(views, offset);
				offset += views.length;
				missing ||= !filled;
				return filled ?? [];
			});
			if (missing || (offset > urls.length && remaining.size)) return null;
			return {
				...template,
				body: {
					...template.body,
					input: {
						...template.body.input,
						...(ordinary && { image_urls }),
						...(reference_image_urls && { reference_image_urls }),
						...elements,
					},
				},
			};
		}
	}
}
