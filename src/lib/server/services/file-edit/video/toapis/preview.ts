import { redactPrompt } from "../../../../../shared/image-studio/review";
import { toapisAudioUploadUrl, toapisVideoUploadUrl } from "../../../../providers/toapis/upload";
import type { LocalMp4Request } from "../../local-mp4";
import { videoLabel } from "../../mini-mp4";
import { wavPreview, wavReferenceLabels } from "../../mini-wav";
import { frameFileLabels } from "../../video-frames";
import type { MiniFileRequest, ResolvedMini } from "./mini-request";

export function miniPreview(live: MiniFileRequest, body: ResolvedMini["body"], prompt: string) {
	const wav = "wav" in live;
	const shown =
		"miniMp4" in live
			? {
					...body,
					video_with_roles: live.files.map(({ position }) => ({
						role: "reference_video",
						url: `[Video reference ${position} MP4 upload]`,
					})),
				}
			: wav
				? wavPreview(body, live.slots.length)
				: {
						...body,
						image_with_roles: [{ role: "first_frame", url: "[Starting frame upload]" }],
					};
	return {
		preview: {
			...shown,
			prompt: redactPrompt(prompt),
			client_business_id: "[Siluet assigns a correlation ID at Queue]",
		},
		frames: wav || "miniMp4" in live ? [] : frameFileLabels(live, ["start"]),
		...("miniMp4" in live && {
			references: live.files.map((_, i) => `${videoLabel(live.files.length, i)} · local MP4`),
			uploadEndpoint: toapisVideoUploadUrl,
		}),
		...(wav && { references: wavReferenceLabels(live), uploadEndpoint: toapisAudioUploadUrl }),
		uploads: "miniMp4" in live ? live.uploads.length : 1,
	};
}

export function mp4Preview(live: LocalMp4Request) {
	return {
		preview: {
			...live.body,
			prompt: live.flash ? "[Prompt hidden]" : redactPrompt(live.draft.prompt),
			video_with_roles: [{ role: "reference_video", url: "[Source clip MP4 upload]" }],
			client_business_id: "[Siluet assigns a correlation ID at Queue]",
		},
		frames: ["Source clip · local MP4"],
		uploads: 1,
	};
}
