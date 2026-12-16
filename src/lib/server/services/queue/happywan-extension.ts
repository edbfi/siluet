import {
	type HappyWanExtension,
	happyWanPrompt,
} from "../../../shared/video-studio/happywan-extension";
import { readFrames } from "../../../shared/video-studio/keyframes";
import { isRecord } from "../../providers/connection-check";
import {
	happyWanExtensionSchemasMatch,
	poyoHappyWanExtension,
} from "../../providers/poyo/catalog/video/happywan-extension";
import { toapisHappyWanExtension } from "../../providers/toapis/video/happywan-extension";

// Offline wire qualification only. These four keys have no Queue admission.
export function happyWanExtension(key: unknown, draft: unknown) {
	if (!isRecord(key) || !isRecord(draft)) return null;
	const { provider, model, route, operation, ...other } = key;
	if (
		Object.keys(other).length ||
		operation !== "video-extension" ||
		(model !== "happywan" && model !== "happywan-prime") ||
		!(
			(provider === "poyo" && route === "POST /api/generate/submit") ||
			(provider === "toapis" && route === "POST /v1/videos/generations")
		)
	)
		return null;
	const { prompt, direction, frames, duration, resolution, audio, ...options } = draft;
	if (
		typeof duration !== "number" ||
		!Number.isInteger(duration) ||
		duration < 2 ||
		duration > 45 ||
		(resolution !== "480p" && resolution !== "720p" && resolution !== "1080p") ||
		typeof audio !== "boolean"
	)
		return null;
	const text = happyWanPrompt(provider, direction, prompt);
	const source = readFrames(["reference_video"], frames);
	if (!text || "error" in source) return null;
	const { url, hostname } = source.frames[0];
	const request: HappyWanExtension = {
		model,
		resolution,
		duration,
		audio,
		prompt: text.prompt,
		url,
	};
	const hidden = { ...request, prompt: "[Prompt hidden]", url: "[Source clip URL hidden]" };
	const { template, instruction, description } = text;
	const review = { template, instruction, description, direction: text.direction, hostname };
	if (provider === "poyo") {
		if (Object.keys(options).length) return null;
		const body = poyoHappyWanExtension(request);
		if (!happyWanExtensionSchemasMatch(model, body.input)) return null;
		return { ...review, body, preview: poyoHappyWanExtension(hidden) };
	}
	const { watermark, ...rest } = options;
	if (typeof watermark !== "boolean" || Object.keys(rest).length) return null;
	return {
		...review,
		body: toapisHappyWanExtension(request, watermark),
		preview: toapisHappyWanExtension(hidden, watermark),
	};
}
