import { slotPlaceholder } from "../../../../shared/image-studio/file-edit";
import { promptEnvelope, promptProblem } from "../../../../shared/video-studio/prompt-limit";
import { seedanceResolutions } from "../../../../shared/video-studio/seedance";
import {
	type ExtensionModel,
	extensionDuration,
	extensionSeed,
} from "../../../../shared/video-studio/seedance-extension";
import { isRecord } from "../../connection-check";
import { usableUploadUrl } from "../../file-upload";

const placeholder = slotPlaceholder(1);
const placeholderHost = new URL(placeholder).hostname;

// Both generation pages, lines 34–159. The prompt limit is local. General
// controls (96–116) are inferred for extension. No media aliases, other
// roles, avatars, tools, callbacks, traces, draft or caller business IDs.
export function pendingExtensionDraft(input: unknown) {
	if (!isRecord(input)) return null;
	const { prompt, duration, resolution, generate_audio, watermark, seed, ...rest } = input;
	const text = typeof prompt === "string" && prompt.trim();
	const tier = seedanceResolutions.find(
		(value) => typeof resolution === "string" && value === resolution.toLowerCase(),
	);
	if (
		Object.keys(rest).length ||
		!text ||
		promptProblem(promptEnvelope, text) ||
		!tier ||
		(duration !== null && !extensionDuration(duration)) ||
		typeof generate_audio !== "boolean" ||
		typeof watermark !== "boolean"
	)
		return null;
	const draft = { prompt: text, duration, resolution: tier, generate_audio, watermark };
	if (!Object.hasOwn(input, "seed")) return draft;
	return extensionSeed(seed) ? { ...draft, seed } : null;
}

// Only a pending Review may leave the total unselected. A wire body always requires it.
export function extensionDraft(input: unknown) {
	const draft = pendingExtensionDraft(input);
	return draft && draft.duration !== null ? { ...draft, duration: draft.duration } : null;
}

export function extensionBody(model: ExtensionModel, input: unknown, assigned?: readonly string[]) {
	const draft = extensionDraft(input);
	if (!draft || (model !== "seedance-2-5" && model !== "seedance-2-5-flash")) return null;
	const url = assigned ? assigned[0] : placeholder;
	if (
		assigned &&
		(assigned.length !== 1 ||
			!usableUploadUrl(url, "video/mp4") ||
			new URL(url).hostname.replace(/\.$/, "") === placeholderHost)
	)
		return null;
	return {
		model,
		...draft,
		video_operation: "extend",
		aspect_ratio: "adaptive",
		video_with_roles: [{ url, role: "reference_video" }],
		output_format: "mp4",
		return_last_frame: false,
		disable_nsfw: false,
	} as const;
}
