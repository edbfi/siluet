import { geminiOutput } from "../media-catalog/gemini-output";
import { geminiSafety } from "../media-catalog/gemini-safety";
import { geminiThinking } from "../media-catalog/gemini-thinking";
import { imagesField } from "../media-catalog/image-counts";
import { promptOptimizationWire } from "../media-catalog/prompt-optimization";
import type { ComposerRow } from "../media-catalog/queue-row";
import { seedreamSearchWire } from "../media-catalog/seedream-search";
import { nanoThinkingWire } from "../media-catalog/toapis-nano";
import { toapisOrigin } from "../providers/toapis-origin";
import type { DerivedDraft } from "./derived";
import { slotPlaceholder } from "./file-edit";

export const toapisImageUrl = `${toapisOrigin}/v1/images/generations`;

type Options = DerivedDraft["options"];

/**
 * Build exactly the validated model options, collecting dotted fields into ToAPIs metadata. A row
 * that offers Images sends its count as `n`; any other row with a count field sends `n: 1`. A
 * sequential set turns its mode on and sends its count again as `max_images` (T3).
 */
export function buildToapisDerivedTemplate(row: ComposerRow, draft: DerivedDraft) {
	const top: Options = {};
	const metadata: Options = {};
	for (const { wire } of row.fields) {
		if (!Object.hasOwn(draft.options, wire)) continue;
		if (wire === promptOptimizationWire)
			metadata.optimize_prompt_options = { mode: draft.options[wire] };
		else if (wire === seedreamSearchWire) metadata.tools = [{ type: draft.options[wire] }];
		else if (wire === geminiThinking.budget)
			metadata.thinkingConfig = { thinkingBudget: draft.options[wire] };
		else if (wire === nanoThinkingWire || wire === geminiThinking.level)
			metadata.thinkingConfig = { thinkingLevel: draft.options[wire] };
		else if (wire === geminiOutput.mime)
			metadata.imageOutputOptions = {
				mimeType: draft.options[wire],
				...(Object.hasOwn(draft.options, geminiOutput.quality) && {
					compressionQuality: draft.options[geminiOutput.quality],
				}),
			};
		else if (wire === geminiOutput.quality) continue;
		else if (wire.startsWith("metadata.safetySettings.")) {
			// A validated pair always has a threshold. Emit once, in guide order.
			metadata.safetySettings ??= geminiSafety.flatMap(({ category, threshold, method }) =>
				Object.hasOwn(draft.options, threshold)
					? [
							{
								category,
								threshold: draft.options[threshold],
								...(Object.hasOwn(draft.options, method) && { method: draft.options[method] }),
							},
						]
					: [],
			);
		} else if (wire.startsWith("metadata.")) metadata[wire.slice(9)] = draft.options[wire];
		else top[wire] = draft.options[wire];
	}
	if (row.key.operation === "sequential-image-set") {
		metadata.sequential_image_generation = "auto";
		metadata.sequential_image_generation_options = { max_images: draft.options.n };
	}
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
		...row.fixed,
		...(row.count === 1 && !imagesField(row) && { n: 1 }),
		disable_nsfw: false,
		...(draft.references?.length && {
			image_urls: draft.references.map((slot, i) =>
				slot.kind === "url" ? slot.url : slotPlaceholder(i + 1),
			),
		}),
		...(Object.keys(metadata).length > 0 && { metadata }),
	};
	return { method: "POST", url: toapisImageUrl, body } as const;
}
