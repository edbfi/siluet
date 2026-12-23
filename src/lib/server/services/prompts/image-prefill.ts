import {
	type ComposerDraft,
	createGuideDraft,
	createReferenceDraft,
} from "#lib/shared/image-studio/composer-draft.ts";
import {
	chooseOption,
	createDerivedDraft,
	validateDerivedDraft,
} from "../../../shared/image-studio/derived";
import {
	createSeedreamDraft,
	seedreamFormats,
	validateSeedreamDraft,
} from "../../../shared/image-studio/seedream";
import {
	poyoAspectRatios,
	seedreamBackgrounds,
	seedreamResolutions,
	toapisSeedreamResolutions,
} from "../../../shared/image-studio/seedream-options";
import { createZImageDraft, zImageSizes } from "../../../shared/image-studio/z-image";
import { canonicalSize } from "../../../shared/media-catalog/custom-size";
import { geminiSafety } from "../../../shared/media-catalog/gemini-safety";
import { queueRows } from "../../../shared/media-catalog/image-queue";
import { type ReviewOnlyRow, reviewOnlyImageRows } from "../../../shared/media-catalog/picker";
import { releasedImageOperations, zImageModel } from "../../../shared/media-catalog/registry";
import { standardPromptSupported } from "../../../shared/media-catalog/toapis/seedream-5.5";
import { isHeldSeedream } from "../../../shared/media-catalog/toapis/seedream-holds";
import type { ProviderId } from "../../../shared/providers/connections";
import {
	prefillMessage,
	restoreOptions,
	sameModel,
	unavailableModelMessage,
} from "./restore-options";
import type { PromptDraft } from "./snapshot";

export function imagePrefill(
	saved: PromptDraft,
	prompt: string,
	defaultProvider: ProviderId | null,
	/** Whether the job's stored contract has elements. */
	elements = false,
	continued = false,
): { composer: ComposerDraft; message: string; held?: ReviewOnlyRow } {
	const shipped = releasedImageOperations.find(sameModel(saved));
	if (shipped) {
		const { provider } = shipped.key;
		const { mode } = shipped;
		if (shipped.modelId === zImageModel.id) {
			const request = createZImageDraft(mode, prompt);
			const size = zImageSizes.find((value) => value === saved.options.size);
			if (size) request.options.size = size;
			return {
				composer: { model: zImageModel.id, request, privateName: "" },
				message: prefillMessage(!size && saved.options.size !== undefined, mode === "edit"),
			};
		}
		const { request, changed } = seedreamPrefill(provider, mode, saved.options, prompt);
		return {
			composer: { model: "seedream-5.5", request, references: createReferenceDraft() },
			message: prefillMessage(changed, mode === "edit"),
		};
	}
	const row = queueRows.find(sameModel(saved));
	if (row) {
		const request = createDerivedDraft(row, prompt);
		const { options, changed } = restoreOptions(
			row.fields,
			request.options,
			saved,
			(options) => {
				const checked = validateDerivedDraft(row, { ...request, options });
				return checked.ok ? {} : checked.errors;
			},
			(options, wire, value) => chooseOption(row, options, wire, value).options,
		);
		// A malformed non-scalar method is discarded before validation can reset the pair.
		for (const { threshold, method } of geminiSafety) {
			if (Object.hasOwn(saved.options, method) && !Object.hasOwn(options, method))
				delete options[threshold];
		}
		const attach = !!row.references && (row.references.max > 0 || elements);
		return {
			composer: {
				model: "derived",
				provider: row.key.provider,
				request: { ...request, options },
				references: row.guides ? createGuideDraft() : createReferenceDraft(),
				sources: [],
				guideSources: [],
			},
			message: [
				prefillMessage(changed, attach),
				continued && "Run again leaves out the earlier conversation.",
				// A changed source can withdraw the offer and leave the rest of the model.
				elements &&
					!row.references?.elements &&
					"This model does not take elements now, so they are left out.",
			]
				.filter(Boolean)
				.join(" "),
		};
	}
	const held =
		saved.provider === "toapis" && isHeldSeedream(saved.model)
			? reviewOnlyImageRows.find(
					(row) => row.provider === saved.provider && row.model === saved.model,
				)
			: undefined;
	return {
		held,
		composer: {
			model: "seedream-5.5",
			request: { ...createSeedreamDraft(defaultProvider), prompt },
			references: createReferenceDraft(),
		},
		message: held
			? `New requests for ${held.model} on ToAPIs are on hold. Choose another model to use your prompt.`
			: unavailableModelMessage(saved),
	};
}

function seedreamPrefill(
	provider: ProviderId,
	mode: "generate" | "edit",
	saved: PromptDraft["options"],
	prompt: string,
) {
	const request = createSeedreamDraft(provider, mode);
	request.prompt = prompt;
	const options = { ...request.options };
	let changed = false;
	const take = <Value>(value: unknown, values: readonly Value[]): Value | undefined => {
		const match = values.find((choice) => choice === value);
		if (value !== undefined && match === undefined) changed = true;
		return match;
	};
	const metadata = provider === "toapis" ? "metadata." : "";
	options.background =
		take(saved[`${metadata}background`], seedreamBackgrounds) ?? options.background;
	options.outputFormat =
		take(saved[`${metadata}output_format`], seedreamFormats(provider).values) ??
		options.outputFormat;
	if (options.background === "transparent" && options.outputFormat !== "png") {
		options.outputFormat = "png";
		changed = true;
	}
	if (provider === "poyo") {
		const ratios = mode === "edit" ? [...poyoAspectRatios, "auto" as const] : poyoAspectRatios;
		options.aspectRatio = take(saved.size, ratios) ?? options.aspectRatio;
		options.resolution = take(saved.resolution, seedreamResolutions) ?? options.resolution;
	} else {
		const optimization = take(
			saved.optimize_prompt_options,
			standardPromptSupported ? (["standard"] as const) : [],
		);
		if (optimization) options.promptOptimization = optimization;
		options.watermark = take(saved["metadata.watermark"], [false, true]) ?? options.watermark;
		options.toapisRatio = take(saved.aspect_ratio, poyoAspectRatios);
		const pixels = canonicalSize(saved.size);
		const preset = poyoAspectRatios.find((ratio) => ratio === saved.size);
		if (pixels) {
			options.sizeMode = "pixels";
			Object.assign(options, pixels);
		} else if (preset) {
			options.sizeMode = "preset";
			options.toapisRatio = preset;
		} else if (saved.resolution !== undefined) {
			options.sizeMode = "resolution";
			options.resolution = take(saved.resolution, toapisSeedreamResolutions) ?? options.resolution;
		} else {
			options.resolution = take(saved.size, toapisSeedreamResolutions) ?? options.resolution;
		}
		const checked = validateSeedreamDraft({ ...request, options });
		if (!checked.ok && checked.errors.size) {
			changed = true;
			Object.assign(options, {
				sizeMode: request.options.sizeMode,
				width: request.options.width,
				height: request.options.height,
				toapisRatio: undefined,
			});
		}
	}
	request.options = options;
	return { request, changed };
}
