import { redactPrompt } from "../image-studio/review";
import {
	flashEditOperation,
	isFlashEditKey,
	type PoyoVideoOperation,
	poyoVideoOperations,
	releasedVideoOperations,
	resolveOperationKey,
	type SeedanceOperation,
	seedanceOperations,
} from "../media-catalog/registry";
import { h3MaxDisclosures } from "./h3-max";
import { type Frame, frameReviewLabels, keyframeDisclosures } from "./keyframes";
import { poyoVideoBody, poyoVideoOptions } from "./poyo-video";
import { promptEnvelope, promptProblem } from "./prompt-limit";
import { saveDisclosure } from "./save-profile";
import { seedanceRequest, videoDisclosures } from "./seedance";
import { editDisclosures, flashEditDisclosures } from "./source-edit";

const requestKeys = ["draft", "operationKey", "count", "retryLimit", "acceptTerms", "token"];

function videoOperation(key: unknown) {
	if (isFlashEditKey(key)) return flashEditOperation;
	const operation = resolveOperationKey(key);
	return releasedVideoOperations.find((entry) => entry === operation);
}

// One entry per Seedance mode, so a new mode cannot fall back to another's disclosures.
const seedanceDisclosures: Record<SeedanceOperation["mode"], readonly string[]> = {
	generate: videoDisclosures,
	animate: keyframeDisclosures,
	interpolate: keyframeDisclosures,
	edit: editDisclosures,
};

// One entry per Poyo.ai model, so a new one cannot inherit another's sentences.
const poyoDisclosures: Record<PoyoVideoOperation["modelId"], readonly string[]> = {
	"h3-max": h3MaxDisclosures,
};

/** Review's disclosures for one operation: its own, then its Save limit, if it has one. */
export function videoReviewDisclosures(operation: SeedanceOperation | PoyoVideoOperation) {
	const own =
		"descriptor" in operation
			? poyoDisclosures[operation.modelId]
			: operation === flashEditOperation
				? flashEditDisclosures
				: seedanceDisclosures[operation.mode];
	const save = saveDisclosure(operation);
	return save ? [...own, save] : [...own];
}

/** One reviewed video request, dispatched by its exact registry operation's provider. */
export function parseVideo(value: unknown) {
	if (
		!value ||
		typeof value !== "object" ||
		!("draft" in value) ||
		!("operationKey" in value) ||
		!("count" in value) ||
		value.count !== 1 ||
		!("retryLimit" in value) ||
		value.retryLimit !== 0 ||
		!("acceptTerms" in value) ||
		typeof value.acceptTerms !== "boolean"
	)
		return null;
	const operation = videoOperation(value.operationKey);
	const flash = operation === flashEditOperation;
	if (
		Object.keys(value).some((k) => !requestKeys.includes(k) && !(flash && k === "acceptUnknown")) ||
		(flash && "acceptUnknown" in value && typeof value.acceptUnknown !== "boolean")
	)
		return null;
	const d = value.draft;
	if (!operation || !d || typeof d !== "object" || !("prompt" in d) || typeof d.prompt !== "string")
		return null;
	const prompt = d.prompt.trim();
	// The operation's own limit: Poyo.ai's documented one, else Siluet's byte envelope.
	const limit = ("descriptor" in operation && operation.descriptor.prompt) || promptEnvelope;
	if (!prompt || promptProblem(limit, prompt)) return null;
	const terms = { acceptTerms: value.acceptTerms, token: "token" in value ? value.token : null };
	if (operation.key.provider === "poyo") {
		const poyo = poyoVideoOperations.find((entry) => entry === operation);
		const options = poyo && poyoVideoOptions(poyo.descriptor, d);
		if (!poyo || !options) return null;
		return {
			...terms,
			operation: poyo,
			body: poyoVideoBody(poyo.descriptor, prompt, options),
			options,
			frames: [] as Frame[],
			disclosures: videoReviewDisclosures(poyo),
		};
	}
	const seedance = flash
		? flashEditOperation
		: seedanceOperations.find((entry) => entry === operation);
	const request = seedance && seedanceRequest(seedance, d, prompt);
	if (!seedance || !request) return null;
	const disclosures = videoReviewDisclosures(seedance);
	const { seed, watermark } = request.options;
	if (watermark !== undefined)
		disclosures.unshift(
			watermark ? "Watermark on. ToAPIs does not document the watermark style." : "Watermark off.",
		);
	if (seed !== undefined)
		disclosures.unshift(
			`Seed ${seed}. ToAPIs gives no repeatability guarantee.${seed === -1 ? " The guide does not say whether -1 has a special meaning." : ""}`,
		);
	const long = request.options.duration > 10;
	if (long || request.options.tools) {
		const length = long
			? `${request.options.duration} seconds selected. Longer videos can cost more. `
			: "";
		const billing = request.options.tools
			? " No web search rate is published. Check provider billing for the final charge."
			: "";
		disclosures.unshift(
			`${length}ToAPIs reserves an estimated token deposit at submission and settles on actual token usage.${billing}`,
		);
	}
	return {
		...terms,
		...(flash && { acceptUnknown: "acceptUnknown" in value && value.acceptUnknown === true }),
		...request,
		operation: seedance,
		disclosures,
	};
}
export type VideoRequest = NonNullable<ReturnType<typeof parseVideo>>;

/** The outgoing request with the prompt redacted and each media URL replaced by its label. */
export function previewVideo({
	body,
	frames,
	operation,
}: Pick<VideoRequest, "body" | "frames" | "operation">) {
	if ("input" in body)
		return { ...body, input: { ...body.input, prompt: redactPrompt(String(body.input.prompt)) } };
	const labels = frameReviewLabels(frames);
	const masked = (media: readonly { role: string }[]) =>
		media.map(({ role }, i) => ({ url: labels[i], role }));
	return {
		...body,
		prompt:
			operation === flashEditOperation || "tools" in body
				? "[Prompt hidden]"
				: redactPrompt(body.prompt),
		...("image_with_roles" in body && { image_with_roles: masked(body.image_with_roles) }),
		...("video_with_roles" in body && { video_with_roles: masked(body.video_with_roles) }),
		client_business_id: "[Siluet assigns a correlation ID at Queue]",
	};
}
