// Reviewed billing forms for derived Poyo.ai rows (catalog engine spec, "Pricing"). Each form
// matches one pinned billing block exactly and projects it at its own operation: text-to-video
// sends no input video and no references and generates; text-to-image sends no references and one
// image; an edit sends its references, which a per-reference charge counts by role. The collector
// emits every billing cell of that operation from the form, and `queue-build.ts` binds the row's
// `price` from the same form.
// Billing at https://github.com/PoyoAPI/poyo-devtools/blob/51e1b3557cb54ff486c8781af96f687e151aa3b3/artifacts/capability-catalog.json
// The 22 December re-pin leaves all collected rates and their basis digests unchanged.

import type { QueueOperation } from "../../../../src/lib/shared/media-catalog/queue-row.ts";
import type { PriceForm } from "./forms/billing.ts";
import { imageForms } from "./forms/image.ts";
import { frameAndReferenceForms, h3MaxFrameForms, omniClipForm } from "./forms/video-frames.ts";
import { videoInputModeForms } from "./forms/video-input.ts";
import { outputSecondForms } from "./forms/video-output.ts";
import { durationTableForms, singleOptionForms } from "./forms/video-request.ts";
import { requestedSecondForms } from "./forms/video-requested-seconds.ts";
import { grokFrameForm, resolutionForms } from "./forms/video-resolution.ts";
import { klingSoundForms, resolutionSoundForms } from "./forms/video-sound.ts";

export { type FormPage, type FormStep, type PriceForm, price } from "./forms/billing.ts";

const textVideoForms: readonly PriceForm[] = [
	...resolutionForms,
	...videoInputModeForms,
	...resolutionSoundForms,
	...singleOptionForms,
	...klingSoundForms,
	...durationTableForms,
];

export const priceForms: readonly PriceForm[] = [
	...h3MaxFrameForms,
	omniClipForm,
	grokFrameForm,
	...outputSecondForms,
	...requestedSecondForms,
	...textVideoForms,
	...imageForms,
	...frameAndReferenceForms(textVideoForms),
];

const textOperations: readonly QueueOperation[] = ["text-to-image", "text-to-video"];

/**
 * The reviewed form for one queued operation, if one exists. A form without an operation prices
 * only text-to-image or text-to-video, so a model's text and edit forms never price each other.
 */
export function priceFormFor(model: string, operation: QueueOperation): PriceForm | undefined {
	return priceForms.find(
		(form) =>
			form.model === model &&
			(form.operation === undefined
				? textOperations.includes(operation)
				: form.operation === operation),
	);
}

/** An operation's feed key: the model for text, `<model>:<operation>` for every other. */
export function rateKeyFor(model: string, operation: QueueOperation): string {
	return textOperations.includes(operation) ? model : `${model}:${operation}`;
}

/** The request fields a form's table levels read, outermost first: a sent field or a tier. */
export function formDims(form: PriceForm): (string | { tier: string })[] {
	return form.prices.steps.flatMap<string | { tier: string }>((step) =>
		"wire" in step ? [step.wire] : "tier" in step ? [{ tier: step.tier }] : [],
	);
}
