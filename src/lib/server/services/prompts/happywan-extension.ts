import { restoreHappyWanPrompt } from "../../../shared/video-studio/happywan-extension";
import type { happyWanExtension } from "../queue/happywan-extension";
import { prefillMessage } from "./restore-options";
import { bodySnapshot, type PromptDraft, type PromptSnapshot } from "./snapshot";

const operation = "video-extension";

/** Offline only. Project the validated build, including the version that produced its prompt. */
export function happyWanExtensionSnapshot({
	body,
	template,
}: NonNullable<ReturnType<typeof happyWanExtension>>): PromptSnapshot {
	const poyo = "input" in body;
	const { prompt, resolution, duration } = poyo ? body.input : body;
	return bodySnapshot(
		"video",
		{ provider: poyo ? "poyo" : "toapis", model: body.model, operation },
		{
			prompt,
			template,
			resolution,
			duration,
			...(poyo
				? { generate_audio: body.input.generate_audio }
				: { audio: body.audio, watermark: body.watermark }),
		},
	);
}

/** For an already eligible Run again row. The old source and Review never carry over. */
export function happyWanExtensionPrefill(saved: PromptDraft, prompt: string) {
	const { provider, model, options } = saved;
	if (
		saved.operation !== operation ||
		(provider !== "poyo" && provider !== "toapis") ||
		(model !== "happywan" && model !== "happywan-prime")
	)
		return null;

	const api = provider === "toapis";
	const { template, duration, resolution, watermark } = options;
	const audio = api ? options.audio : options.generate_audio;
	const text = restoreHappyWanPrompt(
		provider,
		typeof template === "string" ? template : "",
		prompt,
	);
	const draft = {
		...text,
		frames: [{ role: "reference_video", url: "" }],
		resolution: resolution === "480p" || resolution === "720p" ? resolution : "1080p",
		duration:
			typeof duration === "number" && Number.isInteger(duration) && duration >= 2 && duration <= 45
				? duration
				: 5,
		audio: typeof audio === "boolean" ? audio : true,
		...(api && { watermark: typeof watermark === "boolean" ? watermark : false }),
	};
	const changed =
		draft.resolution !== resolution ||
		draft.duration !== duration ||
		draft.audio !== audio ||
		(api && draft.watermark !== watermark);
	const requiresCorrection = text.direction === null;
	const message = prefillMessage(changed, true);
	return {
		model: {
			provider,
			model,
			operation,
			route: api ? "POST /v1/videos/generations" : "POST /api/generate/submit",
		} as const,
		draft,
		requiresCorrection,
		requiresReview: true,
		message: requiresCorrection
			? `Correct the saved prompt and choose a direction before Review. ${message}`
			: message,
	};
}
