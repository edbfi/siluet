import { imagesField } from "../media-catalog/image-counts";
import type { ComposerRow } from "../media-catalog/queue-row";
import type { DerivedDraft } from "./derived";
import { slotPlaceholder } from "./file-edit";

type Options = DerivedDraft["options"];

/**
 * Build exactly the validated model options and fixed values, collecting dotted ones into ToAPIs
 * metadata. A row that offers Images sends its count as `n`; any other row with a count field sends
 * `n: 1`. A sequential set also sends its count as `max_images` (T3).
 */
export function buildToapisDerivedTemplate(row: ComposerRow, draft: DerivedDraft) {
	const top: Options = {};
	const metadata: Options = {};
	const values = { ...draft.options, ...row.fixed };
	for (const wire of [...row.fields.map((field) => field.wire), ...Object.keys(row.fixed ?? {})]) {
		if (!Object.hasOwn(values, wire)) continue;
		if (wire.startsWith("metadata.")) metadata[wire.slice(9)] = values[wire];
		else top[wire] = values[wire];
	}
	if (row.key.operation === "sequential-image-set")
		metadata.sequential_image_generation_options = { max_images: draft.options.n };
	const body: Options & {
		model: string;
		prompt: string;
		metadata?: Options;
		image_urls?: string[];
		input?: never;
	} = {
		model: row.key.model,
		prompt: draft.prompt,
		...top,
		...(row.count === 1 && !imagesField(row) && { n: 1 }),
		disable_nsfw: false,
		...(draft.references?.length && {
			image_urls: draft.references.map((slot, i) =>
				slot.kind === "url" ? slot.url : slotPlaceholder(i + 1),
			),
		}),
		...(Object.keys(metadata).length > 0 && { metadata }),
	};
	return { method: "POST", url: "https://toapis.com/v1/images/generations", body } as const;
}
