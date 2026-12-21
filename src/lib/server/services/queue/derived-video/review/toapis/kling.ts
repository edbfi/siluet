import { isKling4Media, isKling4Reference } from "#lib/shared/media-catalog/toapis-kling4.ts";
import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { unknownVideoPriceAcceptance } from "../../../../../../shared/video-studio/seedance-review";
import type { DerivedVideoWording } from "../common";
import {
	checkedContainerDisclosure,
	scalarWording,
	unstatedCountDisclosure,
	videoLimits,
} from "./disclosures";
import { admittedText } from "./model-pages";

export const kling4ImageHint =
	"Public HTTP or HTTPS link, up to 2,048 UTF-8 bytes. Use JPEG or PNG up to 30 MB, at least 300 px per side and a ratio from 2:5 to 5:2.";
export const kling4ReferenceGuide =
	"Use distinct images. Siluet cannot compare the files. None sets the starting frame.";

export function klingFrameHints(model: string) {
	if (model === "kling-v3-omni")
		return {
			link: "Public HTTP or HTTPS link, up to 2,048 UTF-8 bytes. Use JPEG or PNG, at least 300 px per side and a ratio from 2:5 to 5:2. The guide gives an unclear maximum of 10–50 MB per image. Use at most 10 MB.",
			note: "Mention the starting frame first in your prompt. The frame order follows the first mention of each image. ToAPIs does not say how it handles repeated mentions.",
		};
	if (model === "kling-4.0-flash")
		return {
			link: kling4ImageHint,
			note: "The video follows the starting frame’s shape. You can refer to it as @image_1 in your prompt.",
		};
	const turbo = model === "kling-3.0-turbo";
	const size =
		model === "kling-v3"
			? "The guide gives an unclear maximum of 10–50 MB per image. Use at most 10 MB."
			: `Use at most ${turbo ? 50 : 10} MB per image.`;
	const link = `Public HTTPS link, up to 2,048 UTF-8 bytes. Use JPEG or PNG, at least 300 px per side and a ratio from 2:5 to 5:2. ${size}`;
	const note = turbo
		? "ToAPIs automatically follows the starting frame’s shape."
		: "Siluet infers automatic framing from the input shape because ToAPIs specifies this for image-to-video.";
	return { link, note };
}

export function klingFrameWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): DerivedVideoWording {
	const { model, operation } = row.key;
	const admitted = admittedText[model];
	const { link, note } = klingFrameHints(model);
	const omni = model === "kling-v3-omni";
	const flash = model === "kling-4.0-flash";
	const refs = isKling4Reference(row.key);
	const kling4 = isKling4Media(row.key);
	const turbo = model === "kling-3.0-turbo";
	const pair =
		operation === "first-and-last-frame-to-video"
			? " Use matching shapes. ToAPIs does not say which frame takes precedence or how it handles different shapes. Its pair example uses pro."
			: "";
	const sound =
		model === "kling-v3"
			? `Audio is ${input?.audio ? "on" : "off"}. ToAPIs bills enabled audio at the Sound rate.`
			: turbo
				? "Turbo offers no audio setting. Siluet omits audio and mode. The text check returned an audio track. Silence is not guaranteed. ToAPIs recommends prompts up to 2,500 characters."
				: "Audio is off. Enabling it would force pro (1080p).";
	const tier = turbo ? "" : " This mode requests 720p.";
	const duration = input?.duration === undefined ? "" : ` · ${input.duration} seconds`;
	return {
		samePath: omni
			? `Kling v3 Omni · ${operation === "first-frame-to-video" ? "Starting frame" : "Starting and ending frames"}${duration} · ${input?.mode} (${input?.mode === "std" ? "720p" : "1080p"}) · ${input?.aspect_ratio}. Audio is ${input?.audio ? "on" : "off"}. ToAPIs bills enabled audio at the Sound rate. Audio off does not guarantee silence. ToAPIs gives no watermark default. Siluet infers the negative prompt belongs in metadata from its position in the guide.`
			: kling4
				? `Kling 4.0${flash ? " Flash" : ""} · ${refs ? `Reference images · ${input?.aspect_ratio}` : "Starting frame"}${duration} · ${flash ? "720p" : input?.resolution} SDR. ToAPIs accepts 3–${row.save?.seconds} seconds and gives no watermark default. There is no audio control. The text check returned an audio track. Silence is not guaranteed.`
				: `${model} · ${operation}${duration}.${tier} ${sound}`,
		evidence: row.page && { url: admitted.page, date: row.page.accessed, title: admitted.title },
		routing: omni
			? `Siluet tested the paired frames offline.${operation === "first-frame-to-video" ? " Starting frame only shares those checks and was not tested individually through the full lifecycle." : ""} ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}). Only the December 9 text check at toapis.com supports the MP4 assumption. New requests go to api.toapis.com. If the reply is unclear, use “Check submission” in Jobs to look up the reserved business ID without submitting again.`
			: kling4
				? `${refs ? `Siluet verified the Seedance 2.5 Ext reference path offline. ${flash ? "Flash" : "Kling 4.0"} references were not individually tested.` : "Siluet tested this starting frame mode offline."} ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}). Only the December 9 text check at toapis.com supports the MP4 assumption. New requests go to api.toapis.com. The text check received a “video” reply. If a ${refs ? "reference" : "frame"} request gets the same reply, Jobs shows “May have been submitted”. Click “Check submission” to look up the reserved business ID before tracking and automatic Save can start. Each click checks once without sending the request again.`
				: `kling-v3 is the offline representative for ${operation}.${model === "kling-v3" ? "" : " This operation is contract-covered and was not tested individually."} ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}). Only this model’s December 9 text check at toapis.com supports the inferred MP4 and acknowledgement. These frames and the new host api.toapis.com were untested in that check. The hosts may differ.${turbo ? "" : " The paid check did not test Prompt adherence."}`,
		output: `Siluet expects one clip. ${unstatedCountDisclosure} ${checkedContainerDisclosure}${kling4 || omni ? " With zero or multiple clips, there is no Save or provider link in Jobs. You may still be charged if tracking or delivery fails." : ""}`,
		save: `${saveDisclosure({ save: row.save ?? null })} ${videoLimits} Gallery checks for SDR AVC with optional AAC-LC and limits the MP4 metadata (moov) to 4 MiB.`,
		framing: refs
			? `Mention @image_1, @image_2 and so on in link order. ${kling4ReferenceGuide}`
			: omni
				? `${note} The three listed ratios may be incomplete. Use frames matching the selected ratio. ToAPIs does not say how it handles a mismatch. Gallery cannot save 4K yet.`
				: `${note} ToAPIs chooses the pixels.${pair}`,
		scalarOptions: scalarWording(row, input),
		d4: d4Wording("toapis", row.d4) ?? [],
		access: toapisAccessNote,
		references: [
			refs ? kling4ImageHint : link,
			"ToAPIs receives the full links, including queries and fragments. Siluet never opens them and cannot verify their contents or continued availability.",
		],
		price: refs
			? "The bundled price list has no rate for these Kling reference requests."
			: "The bundled price list has no rate for these Kling frame requests.",
		acceptance: unknownVideoPriceAcceptance,
	};
}
