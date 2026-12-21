import {
	flashEditOperation,
	type SeedanceOperation,
	seedanceOperation,
} from "../media-catalog/registry";
import { readFrames } from "./keyframes";
// ToAPIs Seedance 2.5 generation guide, lines 54–64. Edits follow the source.
export const seedanceDuration = { minimum: 4, maximum: 30 } as const;
// ToAPIs Seedance 2.5 generation guide, lines 108–116. Also used for extension.
export const seedanceSeedLimits = { minimum: -1, maximum: 0xffffffff } as const;
export function seedanceSeed(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= seedanceSeedLimits.minimum &&
		value <= seedanceSeedLimits.maximum
	);
}
export const videoRatios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
/** The tiers ToAPIs Seedance offers; the default is the largest (G16). */
export const seedanceResolutions = ["480p", "720p"] as const;
export const videoDisclosures = [
	"The total charge is unknown. Fallback may be available on eligible accounts and regions. Its route and price are unknown.",
];
export const videoDefaults = {
	prompt: "",
	aspect_ratio: "16:9",
	duration: 5,
	resolution: "720p",
	generate_audio: true,
};
const keyframeDraftKeys = ["prompt", "duration", "resolution", "generate_audio", "frames"];
// An edit's length and framing follow its source, so the draft carries neither.
const editDraftKeys = ["prompt", "resolution", "generate_audio", "frames"];

/** The reviewed Seedance body and pricing options of an exact draft, or null. */
export function seedanceRequest(operation: SeedanceOperation, d: object, prompt: string) {
	const media = operation.roles.length > 0;
	const edit = operation.mode === "edit";
	const keys = edit ? editDraftKeys : media ? keyframeDraftKeys : null;
	// ToAPIs accepts only -1 for an edit: its length matches the source.
	const duration = edit
		? -1
		: "duration" in d &&
				typeof d.duration === "number" &&
				Number.isInteger(d.duration) &&
				d.duration >= seedanceDuration.minimum &&
				d.duration <= seedanceDuration.maximum
			? d.duration
			: null;
	const tier = "resolution" in d && d.resolution;
	const normalizedTier =
		operation === flashEditOperation && typeof tier === "string" ? tier.toLowerCase() : tier;
	const resolution = seedanceResolutions.find((value) => value === normalizedTier);
	const controls: { seed?: number; watermark?: boolean; tools?: "web_search" } = {};
	if ("tools" in d) {
		if (operation !== seedanceOperation || d.tools !== "web_search") return null;
		controls.tools = d.tools;
	}
	if (!edit) {
		if ("seed" in d) {
			if (!seedanceSeed(d.seed)) return null;
			controls.seed = d.seed;
		}
		if ("watermark" in d) {
			if (typeof d.watermark !== "boolean") return null;
			controls.watermark = d.watermark;
		}
	}
	if (
		Object.keys(d).some(
			(k) =>
				!Object.hasOwn(controls, k) &&
				(keys ? !keys.includes(k) : !Object.hasOwn(videoDefaults, k)),
		) ||
		duration === null ||
		!resolution ||
		!("generate_audio" in d) ||
		typeof d.generate_audio !== "boolean"
	)
		return null;
	// ToAPIs requires adaptive framing for edits and first/last-frame tasks; the media sets it.
	const ratio = media
		? "adaptive"
		: "aspect_ratio" in d && videoRatios.find((r) => r === d.aspect_ratio);
	const parsed = media ? readFrames(operation.roles, "frames" in d && d.frames) : null;
	if (!ratio || (parsed && "error" in parsed)) return null;
	const frames = parsed?.frames ?? [];
	const { tools, ...settings } = controls;
	const options = {
		video_operation: edit ? "edit" : "generate",
		duration,
		aspect_ratio: ratio,
		resolution,
		generate_audio: d.generate_audio,
		output_format: "mp4",
		return_last_frame: false,
		disable_nsfw: false,
		...settings,
	} as const;
	const model = operation.key.model;
	const roles = frames.map(({ url, role }) => ({ url, role }));
	// Pricing sees the scalar choice. Only the text request serializes the tool array.
	const body = edit
		? { model, prompt, ...options, video_with_roles: roles }
		: media
			? { model, prompt, ...options, image_with_roles: roles }
			: { model, prompt, ...options, ...(tools && { tools: [{ type: tools }] }) };
	return { body, options: { ...options, ...(tools && { tools }) }, frames };
}
export type SeedanceBody = NonNullable<ReturnType<typeof seedanceRequest>>["body"];
