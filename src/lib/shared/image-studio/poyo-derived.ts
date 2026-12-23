import { imagesField } from "../media-catalog/image-counts";
import type { ComposerRow } from "../media-catalog/queue-row";
import type { DerivedDraft } from "./derived";
import { namedElement } from "./element-fields";
import { slotPlaceholder } from "./file-edit";
import { colorInput } from "./recraft-colors";
import { elementSources, isLocalizedKey, rowElementLimits } from "./references";

export const poyoImageUrl = "https://api.poyo.ai/api/generate/submit";

type DerivedInput = {
	enable_safety_checker?: false;
	prompt?: string;
	image_urls?: string[];
	mask_url?: string;
	reference_image_urls?: string[];
	kling_elements?: { element_input_urls: string[] }[];
	elements?: { frontal_image_url: string; reference_image_urls?: string[] }[];
} & DerivedDraft["options"];

/**
 * The exact request template a validated draft sends: the prompt (omitted when optional and
 * empty), its options in field order (an empty optional field is left out), the row's fixed values,
 * `image_urls` in slot order with `slotPlaceholder(n)` for each local file, the second localized
 * edit link in scalar `mask_url` instead of `image_urls`, any elements, then any guides in
 * `reference_image_urls` by their global positions (left out when empty), `n: 1` where the row
 * has a count field, and the D4 field as `false` unless the row is closed-absent. No defaults are
 * added.
 */
export function buildPoyoDerivedTemplate(row: ComposerRow, draft: DerivedDraft) {
	// Images is the count, so it is sent where the count goes (multi-output image sets spec).
	const images = imagesField(row);
	const options = Object.fromEntries(
		row.fields
			.filter((field) => field !== images && Object.hasOwn(draft.options, field.wire))
			.map(({ wire, kind }) => [
				wire,
				kind === "color" ? colorInput(wire, draft.options[wire] as string) : draft.options[wire],
			]),
	);
	if (row.key.operation === "image-translation" && options.source_language === "auto")
		delete options.source_language;
	const count = images ? draft.options[images.wire] : row.count;
	const references = draft.references?.map((reference, index) =>
		reference.kind === "url" ? reference.url : slotPlaceholder(index + 1),
	);
	const localized = isLocalizedKey(row.key);
	const named = row.references?.elements === "named";
	const roles = elementSources(
		references?.length ?? 0,
		draft.elementViews,
		...rowElementLimits(row.references),
	);
	const offset = roles?.references ?? references?.length ?? 0;
	let next = offset;
	const elements = roles?.elementViews.map((n) => {
		const start = next;
		next += n;
		return references?.slice(start, next) ?? [];
	});
	const guides = draft.guides?.map((reference, index) =>
		reference.kind === "url" ? reference.url : slotPlaceholder(offset + index + 1),
	);
	return {
		method: "POST",
		url: poyoImageUrl,
		body: {
			model: row.key.model,
			input: {
				...((draft.prompt || !row.prompt.optional) && { prompt: draft.prompt }),
				...options,
				...row.fixed,
				// A series without references leaves `image_urls` out: text-to-image mode.
				...(references?.length &&
					offset && { image_urls: references.slice(0, localized ? 1 : offset) }),
				...(localized && { mask_url: references?.[1] }),
				...(elements &&
					(named
						? { elements: elements.map(namedElement) }
						: {
								kling_elements: elements.map((element_input_urls) => ({ element_input_urls })),
							})),
				...(guides?.length && { reference_image_urls: guides }),
				...(count !== null && count !== undefined && { n: count }),
				// A closed-absent row omits the field after its acknowledgement (spec, D4).
				...(row.d4.d4 !== "closed-absent" && { enable_safety_checker: false }),
			} as DerivedInput,
		},
	} as const;
}
