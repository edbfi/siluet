import { offeredFormats } from "../media-catalog/formats";
import { poyoOutputFormats } from "../media-catalog/poyo-formats";
import {
	type ReleasedImageOperation,
	releasedProviders,
	type SeedreamOperation,
	seedreamOperation,
	seedreamRoutes,
} from "../media-catalog/registry";
import { seedream55Formats, standardPromptSupported } from "../media-catalog/toapis/seedream-5.5";
import {
	parseReferenceUrl,
	publicReferenceUrlError,
	referenceCap,
	referenceFileError,
	type SeedreamReference,
} from "./references";

import {
	poyoAspectRatios,
	poyoPromptLimits,
	type SeedreamProvider,
	type SeedreamRatio,
	type seedreamBackgrounds,
	type seedreamResolutions,
	toapisPixelLimits,
	toapisPromptMax,
	type toapisSeedreamResolutions,
} from "./seedream-options";

export type { SeedreamOperation } from "../media-catalog/registry";

type AspectRatio = (typeof poyoAspectRatios)[number] | "auto";
type Resolution = (typeof toapisSeedreamResolutions)[number];
type Background = (typeof seedreamBackgrounds)[number];
type PixelSize = `${number}x${number}`;

export type SeedreamDraft = {
	provider: SeedreamProvider | null;
	operation: SeedreamOperation;
	prompt: string;
	references: SeedreamReference[];
	options: {
		aspectRatio: AspectRatio;
		resolution: Resolution;
		sizeMode: "tier" | "pixels" | "preset" | "resolution";
		toapisRatio?: SeedreamRatio;
		width: number | undefined;
		height: number | undefined;
		background: Background;
		/** One of the provider's offered formats, sent verbatim. */
		outputFormat: string;
		watermark: boolean;
		promptOptimization?: "standard";
	};
};

type CommonReviewInput = {
	operation: SeedreamOperation;
	prompt: string;
	references: readonly SeedreamReference[];
	background: Background;
	outputFormat: string;
};

export type SeedreamReviewInput = CommonReviewInput &
	(
		| {
				provider: "poyo";
				model: "seedream-5.5";
				aspectRatio: AspectRatio;
				resolution: (typeof seedreamResolutions)[number];
		  }
		| {
				provider: "toapis";
				model: "doubao-seedream-5-5";
				size?: Resolution | PixelSize | SeedreamRatio;
				resolution?: Resolution;
				aspectRatio?: SeedreamRatio;
				watermark: boolean;
				promptOptimization?: "standard";
		  }
	);

// Each provider's offered formats come from its own row data: Poyo.ai's derived row and the
// formats ToAPIs' page documents.
const formats = {
	poyo: poyoOutputFormats(seedreamRoutes.poyo.model),
	toapis: offeredFormats(seedream55Formats),
};

/** The output formats Seedream offers on a provider, with the one the composer preselects. */
export function seedreamFormats(provider: SeedreamProvider) {
	const offered = formats[provider];
	if (offered.state !== "offered")
		throw new Error(`Seedream on ${provider} offers no output format.`);
	return { values: offered.values, preselected: offered.preselected };
}

type DraftErrors = Partial<
	Record<"provider" | "prompt" | "size" | "outputFormat" | "references", string>
>;
type DraftValidation =
	| { ok: true; replayOnly?: true; input: SeedreamReviewInput; entry: ReleasedImageOperation }
	| { ok: false; errors: DraftErrors };

export function createSeedreamDraft(
	provider: SeedreamProvider | null = null,
	operation: SeedreamOperation = "generate",
): SeedreamDraft {
	return {
		provider,
		operation,
		prompt: "",
		references: [],
		options: {
			aspectRatio: operation === "edit" ? "auto" : "1:1",
			resolution: provider === "toapis" ? "3K" : "2K",
			sizeMode: "tier",
			width: 2048,
			height: 2048,
			background: "auto",
			outputFormat: seedreamFormats(provider ?? releasedProviders[0]).preselected,
			watermark: false,
		},
	};
}

export function switchSeedreamDraft(
	draft: SeedreamDraft,
	provider: SeedreamProvider | null,
	operation: SeedreamOperation = draft.operation,
): SeedreamDraft {
	if (draft.provider === provider && draft.operation === operation) return draft;
	return { ...createSeedreamDraft(provider, operation), prompt: draft.prompt };
}

function pixelSize(width: number | undefined, height: number | undefined): PixelSize | null {
	if (
		width === undefined ||
		height === undefined ||
		!Number.isSafeInteger(width) ||
		!Number.isSafeInteger(height) ||
		width <= 0 ||
		height <= 0
	) {
		return null;
	}
	const { minArea, maxArea, maxRatio } = toapisPixelLimits;
	const area = width * height;
	return area >= minArea &&
		area <= maxArea &&
		Math.max(width, height) <= maxRatio * Math.min(width, height)
		? `${width}x${height}`
		: null;
}

export function validateSeedreamDraft(
	draft: SeedreamDraft,
	eligibleProviders: readonly SeedreamProvider[] = releasedProviders,
	allowReplay = false,
): DraftValidation {
	const { provider, operation, options } = draft;
	const entry = provider && seedreamOperation(provider, operation);
	if (!entry || !eligibleProviders.includes(provider)) {
		return { ok: false, errors: { provider: "Connect an eligible provider in Settings." } };
	}

	const errors: DraftErrors = {};
	const staleOptimization = options.promptOptimization === "standard" && !standardPromptSupported;
	if (
		options.promptOptimization !== undefined &&
		(provider !== "toapis" ||
			options.promptOptimization !== "standard" ||
			(staleOptimization && !allowReplay))
	)
		errors.provider = "Prompt optimization is unavailable for this request.";
	const prompt = draft.prompt.trim();
	const { min, max } = poyoPromptLimits;
	if (!prompt) {
		errors.prompt = "Enter a prompt.";
	} else if (provider === "poyo") {
		const characters = Array.from(prompt).length;
		if (characters < min || characters > max) {
			errors.prompt = `Use ${min}–${max.toLocaleString("en-US")} characters for Poyo.ai.`;
		}
	}
	const overPromptLimit = provider === "toapis" && Array.from(prompt).length > toapisPromptMax;
	if (overPromptLimit && !allowReplay)
		errors.prompt = `Use up to ${toapisPromptMax.toLocaleString("en-US")} characters for this request.`;

	const references: SeedreamReference[] = [];
	if (operation === "edit") {
		if (draft.references.length < 1 || draft.references.length > referenceCap) {
			errors.references = `Add 1–${referenceCap} reference images.`;
		} else {
			for (const [index, reference] of draft.references.entries()) {
				const parsed = reference.kind === "url" ? parseReferenceUrl(reference.url) : reference;
				const error = parsed?.kind === "file" ? referenceFileError(provider, parsed.file) : null;
				if (!parsed || error) {
					errors.references = `Reference image ${index + 1}. ${error ?? publicReferenceUrlError}`;
					break;
				}
				references.push(parsed.kind === "file" ? { ...parsed } : parsed);
			}
		}
	}

	const { aspectRatio, resolution, background, outputFormat, watermark } = options;
	if (!seedreamFormats(provider).values.includes(outputFormat)) {
		errors.outputFormat = "Choose an output format this model offers.";
	} else if (background === "transparent" && outputFormat !== "png") {
		errors.outputFormat = "Choose PNG for a transparent background.";
	}
	if (provider === "poyo" && operation === "generate" && aspectRatio === "auto") {
		errors.size = "Choose a fixed aspect ratio for a new image.";
	}

	if (
		provider === "poyo" &&
		(resolution === "3K" ||
			options.toapisRatio !== undefined ||
			!["tier", "pixels"].includes(options.sizeMode))
	) {
		errors.size = "Choose a Poyo.ai resolution and aspect ratio.";
	}
	const ratio = options.toapisRatio;
	if (
		(ratio !== undefined && !poyoAspectRatios.includes(ratio)) ||
		(options.sizeMode === "pixels" && ratio !== undefined) ||
		(options.sizeMode === "preset" && ratio === undefined)
	)
		errors.size = "Choose a preset ratio or exact dimensions.";
	const exactSize = provider === "toapis" && options.sizeMode === "pixels";
	const size = exactSize ? pixelSize(options.width, options.height) : resolution;
	if (!size) {
		errors.size =
			"Use whole dimensions totaling 921,600–8,294,400 pixels with a ratio from 1:16 to 16:1.";
	}
	if (!size || Object.keys(errors).length) return { ok: false, errors };

	const input = { operation: entry.mode, prompt, references, background, outputFormat };
	if (provider === "poyo") {
		if (resolution === "3K") return { ok: false, errors: { size: "Choose a Poyo.ai resolution." } };
		return {
			ok: true,
			entry,
			input: { ...input, provider, model: seedreamRoutes.poyo.model, aspectRatio, resolution },
		};
	}
	// ToAPIs documents resolution with aspect_ratio for every tier, and size with aspect_ratio
	// specifically for 3K on the Seedream 5.5 generation page.
	const framing =
		options.sizeMode === "resolution" ||
		(options.sizeMode === "tier" && ratio && resolution !== "3K")
			? { resolution }
			: options.sizeMode === "preset"
				? { size: ratio }
				: { size };
	return {
		ok: true,
		...((overPromptLimit || staleOptimization) && { replayOnly: true as const }),
		entry,
		input: {
			...input,
			provider,
			model: seedreamRoutes.toapis.model,
			...framing,
			...(ratio && options.sizeMode !== "preset" && { aspectRatio: ratio }),
			...(options.promptOptimization && { promptOptimization: options.promptOptimization }),
			watermark,
		},
	};
}

export function buildSeedreamRequest(
	input: SeedreamReviewInput,
	referenceUrl: (reference: SeedreamReference, index: number) => string,
) {
	const { model, prompt, background, outputFormat } = input;
	const output = { background, output_format: outputFormat };
	const references =
		input.operation === "edit" ? { image_urls: input.references.map(referenceUrl) } : {};

	if (input.provider === "poyo") {
		return {
			method: "POST",
			url: `${seedreamRoutes.poyo.origin}${seedreamRoutes.poyo.path}`,
			body: {
				model,
				input: {
					prompt,
					size: input.aspectRatio,
					resolution: input.resolution,
					...output,
					enable_safety_checker: false,
					...references,
				},
			},
		} as const;
	}

	return {
		method: "POST",
		url: `${seedreamRoutes.toapis.origin}${seedreamRoutes.toapis.path}`,
		body: {
			model,
			prompt,
			...(input.size !== undefined && { size: input.size }),
			...(input.resolution !== undefined && { resolution: input.resolution }),
			...(input.aspectRatio !== undefined && { aspect_ratio: input.aspectRatio }),
			disable_nsfw: false,
			...(input.promptOptimization && {
				optimize_prompt_options: { mode: input.promptOptimization },
			}),
			metadata: { ...output, watermark: input.watermark },
			...references,
		},
	} as const;
}
