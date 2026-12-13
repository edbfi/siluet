import { slotPlaceholder } from "../../../shared/image-studio/file-edit";
import { seedanceEditOperation as edit } from "../../../shared/media-catalog/registry";
import {
	type Mp4Facts,
	type Mp4StageDescriptor,
	parseMp4StageDescriptor,
} from "../../../shared/media-staging/descriptor";
import { parseVideo } from "../../../shared/video-studio/request";
import { saveDisclosure } from "../../../shared/video-studio/save-profile";
import { seedanceRequest } from "../../../shared/video-studio/seedance";
import { assetReviewDisclosure } from "../../../shared/video-studio/seedance-review";
import { editChargeDisclosure } from "../../../shared/video-studio/source-edit";
import { isRecord } from "../../providers/connection-check";
import { usableUploadUrl } from "../../providers/file-upload";
import { toapisVideoSubmitUrl } from "../../providers/toapis/video";
import {
	inputPictureFits,
	mp4InputMaximumSeconds,
	mp4InputMinimumSeconds,
	mp4MiniMinimumSeconds,
} from "../video-media/limits";
import type { FileDispatch } from "./request";

const placeholder = slotPlaceholder(1);
const placeholderHost = new URL(placeholder).hostname;
const frame = (url: string) => [{ role: "reference_video", url }];
export const localEditSave = { seconds: mp4InputMaximumSeconds, basis: "siluet" } as const;
export const localEditAcceptance =
	"I agree to let ToAPIs use this MP4. I accept the unknown charge even if Gallery cannot save the edit. I understand the 15-second Save limit and the one-second allowance for container rounding.";
/** These static disclosures can be kept with the job. Measurements stay in Review. */
export function localEditProfile(audio: boolean) {
	const input = audio ? "H.264 MP4 with optional AAC-LC audio" : "video-only H.264 MP4";
	return {
		id: audio ? "mp4-avc1-optional-aac-lc-v1" : "mp4-avc1-video-only-v1",
		disclosures: [
			"Queue sends your prompt to ToAPIs and uses the reviewed source clip. The edit follows the clip’s duration and framing. A 15-second source and its matching edit account for 30 seconds of media.",
			assetReviewDisclosure,
			`ToAPIs lists 2–30 seconds per clip and a 50 MB file limit. Siluet accepts one ${input} lasting 4–15 seconds. BytePlus refuses direct videos with real human faces. Enforcement on this route is unverified.`,
			editChargeDisclosure,
			saveDisclosure({ save: localEditSave }) as string,
		],
	};
}

export function clipDisclosure(stage: Mp4StageDescriptor, facts?: Mp4Facts, label = "Source clip") {
	if (!facts) return ["Siluet will measure the source clip when preparation finishes."];
	const original = stage.transform === "original";
	return [
		`${label} · ${facts.duration.toFixed(3)} seconds · ${facts.width} × ${facts.height} px · H.264 (avc1) · ${stage.size.toLocaleString("en-US")} bytes · ${original ? "original" : "cleaned"} MP4, ${facts.audio ? "AAC-LC audio" : "video only"}.`,
		original
			? "The original MP4 keeps its metadata and will be used unchanged."
			: `Siluet cleaned and verified the MP4 without re-encoding the ${facts.audio ? "video or audio" : "video"}.`,
		...(facts.audio
			? [
					"ToAPIs receives the source audio even when Generate audio is off. How it uses the soundtrack is unknown.",
				]
			: []),
	];
}

export function measuredClip(facts: Mp4Facts, audio = false, mini = false) {
	const { width, height, duration, codec } = facts;
	return (
		codec === "avc1" &&
		(facts.audio === undefined || (audio && facts.audio === "aac-lc")) &&
		Number.isInteger(width) &&
		Number.isInteger(height) &&
		inputPictureFits(width, height) &&
		(facts.miniDuration !== undefined) === mini &&
		duration >= (mini ? mp4MiniMinimumSeconds : mp4InputMinimumSeconds) &&
		duration <= mp4InputMaximumSeconds
	);
}
export function mp4Slots(stage: Mp4StageDescriptor) {
	return {
		slots: [{ kind: "file", stage }],
		files: [{ position: 1, stage }],
		handles: [{ stage, positions: [1] }],
	} as const;
}

// Only the standard edit may replace its single reference_video link with a staged clip.
export function parseLocalMp4(value: unknown, action: "review" | "submit") {
	if (!isRecord(value) || !isRecord(value.draft)) return null;
	const { frames, ...draft } = value.draft;
	if (!Array.isArray(frames) || frames.length !== 1) return null;
	const [slot] = frames;
	if (!isRecord(slot) || slot.kind !== "file" || Object.keys(slot).length !== 2) return null;
	const stage = parseMp4StageDescriptor(slot.stage);
	if (!stage || stage.generation === undefined) return null;
	const input = parseVideo({ ...value, draft: { ...draft, frames: frame(placeholder) } });
	if (!input || input.operation !== edit || !("video_with_roles" in input.body)) return null;
	if (action === "review" ? input.acceptTerms || "token" in value : typeof input.token !== "string")
		return null;
	const { prompt, resolution, generate_audio } = input.body;
	return {
		mp4: true,
		key: edit.key,
		input: { provider: "toapis", model: edit.key.model },
		draft: { prompt, resolution, generate_audio },
		body: input.body,
		options: input.options,
		...mp4Slots(stage),
		token: input.token,
		acceptTerms: input.acceptTerms,
		acceptUnknown: input.acceptTerms,
	} as const;
}
export type LocalMp4Request = NonNullable<ReturnType<typeof parseLocalMp4>>;
export function localMp4Send(live: LocalMp4Request, business: string): FileDispatch {
	const build = (urls: readonly string[]) => {
		const [url] = urls;
		if (
			urls.length !== 1 ||
			!usableUploadUrl(url, "video/mp4") ||
			new URL(url).hostname.replace(/\.$/, "") === placeholderHost
		)
			return null;
		const parsed = seedanceRequest(edit, { ...live.draft, frames: frame(url) }, live.draft.prompt);
		return parsed ? ({ url: toapisVideoSubmitUrl, body: parsed.body, business } as const) : null;
	};
	return {
		input: live.input,
		slots: live.slots,
		files: live.files,
		video: "toapis",
		build,
		accepts: (position, url) => position === 1 && !!build([url]),
	};
}
