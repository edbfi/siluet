import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { unknownVideoPriceAcceptance } from "../../../../../../shared/video-studio/seedance-review";
import { isRecord } from "../../../../../providers/connection-check";
import type { DerivedVideoWording } from "../common";
import {
	checkedContainerDisclosure,
	scalarWording,
	uncorrelatedDisclosure,
	unstatedCountDisclosure,
	videoLimits,
} from "./disclosures";
import { admittedText } from "./model-pages";

export const wan26Hints = {
	audio:
		"Public HTTP or HTTPS link, up to 2,048 UTF-8 bytes. Use WAV or MP3, 3–30 seconds, up to 15 MB.",
	link: "Public HTTP or HTTPS link, up to 2,048 UTF-8 bytes. Use JPG/JPEG, PNG, BMP or WebP up to 10 MB, 360–2,000 pixels per edge and a ratio from 1:3 to 3:1.",
	note: "The image guides the video. ToAPIs does not promise an exact first frame or a matching shape.",
};

export const wan26AudioDisclosures = [
	wan26Hints.audio,
	"ToAPIs receives the full audio link, including the query and fragment. Siluet does not open the link or check the audio.",
	"ToAPIs does not say how the reference affects the result or the charge, even when you request silence.",
	"An ambiguous reply can leave Siluet unable to track a charged request.",
	"If you save prompts, Siluet also saves links you type into text fields such as the prompt, negative prompt or effect template. Run again leaves media fields empty.",
];

export function wan26FrameWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): DerivedVideoWording {
	const guide = admittedText[row.key.model];
	const ratio = input?.aspect_ratio
		? `Selected ratio ${input.aspect_ratio}.`
		: "The request leaves the ratio unset. The guide lists 16:9 as the default.";
	return {
		samePath: `Wan 2.6 · One image · ${input?.duration} seconds · ${input?.resolution}. ToAPIs accepts 2–15 seconds. Audio is ${input?.audio ? "on" : "off"}. Prompt extend is ${input?.prompt_extend ? "on" : "off"}.`,
		evidence: row.page && { url: guide.page, date: row.page.accessed, title: guide.title },
		references: [
			wan26Hints.link,
			"ToAPIs receives the full link, including the query and fragment. Siluet never opens it or checks the image.",
		],
		framing: `${wan26Hints.note} ${ratio} The ToAPIs guide says “When resolution is provided, resolution takes precedence.” How this affects the selected ratio is unverified. Gallery checks the actual clip.`,
		scalarOptions: [
			...scalarWording(row, input),
			...(!input?.prompt ? ["Prompt omitted."] : []),
			...(input?.seed === undefined ? ["ToAPIs gives no seed default or bounds."] : []),
			...(!isRecord(input?.metadata) || input.metadata.template === undefined
				? ["Effect template omitted."]
				: []),
			"ToAPIs lists no template names. Siluet limits the name to 4,000 UTF-8 bytes.",
		],
		routing: `Siluet tested this image mode offline. ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}). The December 9 text check at toapis.com requested 720p without disable_nsfw and returned a 1080p MP4. New requests go to api.toapis.com. The hosts may differ. The guide says generation.task, but the text reply used video. Siluet infers that a matching video reply also allows tracking an image request. A conflicting reply can leave a charge without a retrievable clip. ${uncorrelatedDisclosure}`,
		output: `Siluet assumes one clip. ${unstatedCountDisclosure} Zero or multiple clips mean no Save or provider link in Jobs. ${checkedContainerDisclosure}`,
		save: `${saveDisclosure({ save: row.save ?? null })} ${videoLimits}`,
		price:
			"ToAPIs charges per second by resolution. The bundled price list has no image-mode rate.",
		d4: d4Wording("toapis", row.d4) ?? [],
		access: toapisAccessNote,
		acceptance: unknownVideoPriceAcceptance,
	};
}
