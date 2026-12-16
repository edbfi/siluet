import type { HappyWanExtension } from "../../../../shared/video-studio/happywan-extension";

// HappyWan generation, lines 11–119 and 312–341. Use only the canonical fields.
// No prior task, caller business ID or smart duration in the one-way trial.
export function toapisHappyWanExtension(
	{ model, resolution, duration, prompt, url, audio }: HappyWanExtension,
	watermark: boolean,
) {
	return {
		model,
		prompt,
		reference_task_type: "extend",
		video_with_roles: [{ url, role: "reference_video" }],
		resolution,
		duration,
		ratio: "adaptive",
		audio,
		watermark,
		disable_nsfw: false,
		output_format: "mp4",
		return_last_frame: false,
	};
}
