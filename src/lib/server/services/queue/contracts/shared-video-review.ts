import { isDeepStrictEqual } from "node:util";
import { happyWanFrame } from "../../../../shared/media-catalog/happywan";
import { videoQueueRevision } from "../../../../shared/media-catalog/video-queue";
import { happyWanManual, happyWanStatus } from "../../../providers/poyo/catalog/video/happywan";
import { poyoVideoSubmitUrl } from "../../../providers/poyo/video";
import { toapisVideoSubmitUrl } from "../../../providers/toapis/video";
import {
	contentCredentialsByteLimit,
	happyWanPreviewTrial,
	movieByteLimit,
	videoByteLimit,
} from "../../video-media/limits";
import type { DerivedVideoWording } from "../derived-video/review/common";
import { referenceStatements } from "../derived-video/review/poyo/references";
import { happyWanFraming } from "../derived-video/review/toapis/happywan";
import type { ResolvedVideo } from "../derived-video/rows";
import { capture, MiB, qualifiedBudget, qualifiedRevision } from "./original-delivery";

// Each trial operation has its own reviewed contract. Never resolve a saved job against live rows.
const rows: Record<
	"poyo" | "toapis",
	Record<"happywan" | "happywan-prime", Readonly<Record<string, string>>>
> = {
	poyo: {
		happywan: {
			"text-to-video": "971dd5620502610c3b8da99844e2d1ceefb8cdd7f82728eb29269287e47d0eab",
			"first-frame-to-video": "8f4a6c55656e9934442cf61743732765dad9ed3b3767d8a093b27e057154d916",
			"first-and-last-frame-to-video":
				"bac702ad7607500870733b9c646010713b124733b0eb247cffb582fcf1af3839",
			"reference-to-video": "1c2e0487afbb393544e86cd4386e27f5f20ca068dc52fd2c89b6c99a6d7de14b",
		},
		"happywan-prime": {
			"text-to-video": "320729083a2a7ba0b414570614a4404239be93976dda8da0a75968e4290ec272",
			"first-frame-to-video": "cf66384dda515321883bd9b384b6e0ab70940166670817d61da80c682d8cc654",
			"first-and-last-frame-to-video":
				"a70a0f5ad6e448c7c65894f53ffe3eb140b29a40a6028bed7d79d95172098673",
			"reference-to-video": "9280f4f05612c98be303eb47e5903dc5c354bc926cb6c4d066e6ca788a432638",
		},
	},
	toapis: {
		happywan: {
			"text-to-video": "5f2ef5992a6acc146a0e4a9c83d5454587c258910021b6c3424b5e99a06a915b",
			"first-frame-to-video": "7c23d3c7c7cb40c84d9f3244c178d0f4aadb6edc5f5500502283fcfbbd4407d4",
			"first-and-last-frame-to-video":
				"020f15b13317d27a0d6c3acc99821b0aebbf79565b72b5457d1e7e57a64c819b",
			"multimodal-reference-to-video":
				"3fd15767da1f0110757179118ee7a0e98a6f8679277d6b00bf7fbd85332b3393",
		},
		"happywan-prime": {
			"text-to-video": "194f3b7e4ed6b8db328b767de721018fa2fc9f188f5c990e03ee24fc306a858e",
			"first-frame-to-video": "fca0424049263eb2b25cac2ea2971e531083970bf11e3e9dec55388dd8a2aa25",
			"first-and-last-frame-to-video":
				"6545ef137c5eada2d1b00fa36720a4a192eee545e579ce1806c1ff242fc9697f",
			"multimodal-reference-to-video":
				"7c5abeca40ff3f60eb304e942d1a185bd15ebceb1f30bd3d9f08d07da05973fd",
		},
	},
};
const providerEvidence = {
	poyo: {
		origin: "https://api.poyo.ai",
		submit: "https://api.poyo.ai/api/generate/submit",
		guide: "f9930c26b9464ffc44cd2faefaa441fc170250d740f7f3060cd2ec8725c848a2",
		status: "540295769ceee3d41c3b866f45086b10514ade31487a3877d4a7db11766cdcbb",
	},
	toapis: {
		origin: "https://api.toapis.com",
		submit: "https://api.toapis.com/v1/videos/generations",
		guide: "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c",
		status: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	},
};

const preview = {
	version: "happywan-avc-sdr-v1",
	seconds: 45,
	allowance: 1,
	bytes: 64 * MiB,
	movieBytes: 4 * MiB,
	contentCredentialsBytes: MiB,
	displayed: { edge: 2206, area: 2_088_960 },
	coded: { edge: 2208, area: 2_119_680 },
	videoSamples: 2760,
	audioSamples960: 2317,
};
const notice = [
	"Allow 512 MiB for one original and another 512 MiB for each local export. Keep an additional 512 MiB free, plus space for other saves and uploads.",
	"Preview requires a verified AVC SDR MP4 with optional AAC-LC audio, up to 64 MiB, 2,206 pixels per edge and 2,088,960 total pixels. The 45-second limit allows one extra second for rounding.",
	"You can export a saved original from Jobs even if preview is unavailable. The provider may charge even if Save fails.",
].join(" ");

function compatiblePreview() {
	const { bounds, displayed, coded } = happyWanPreviewTrial;
	return (
		qualifiedBudget(capture) &&
		capture.bytes === 512 * MiB &&
		videoByteLimit === preview.bytes &&
		movieByteLimit === preview.movieBytes &&
		contentCredentialsByteLimit === preview.contentCredentialsBytes &&
		bounds.presented === preview.seconds + preview.allowance &&
		bounds.video === preview.videoSamples &&
		bounds.audio(960) === preview.audioSamples960 &&
		isDeepStrictEqual(displayed, preview.displayed) &&
		isDeepStrictEqual(coded, preview.coded)
	);
}

const delivery = {
	version: "shared-single-video-v1",
	capture,
	exportBytes: capture.bytes,
	freeBytes: 512 * MiB,
	preview,
	notice,
};

// Store only fixed wire options. Prompts never enter the delivery contract.
function inputCounts(
	provider: string,
	model: string,
	operation: string,
	frames: number,
	references: number,
	audio: boolean,
) {
	if (!Number.isInteger(references) || typeof audio !== "boolean") return false;
	if (operation === (provider === "poyo" ? "reference-to-video" : "multimodal-reference-to-video"))
		return (
			frames === 0 &&
			references >= 1 &&
			references <= 50 &&
			(!audio || provider === "toapis" || model === "happywan")
		);
	if (references !== 0 || audio) return false;
	switch (operation) {
		case "text-to-video":
			return frames === 0;
		case "first-frame-to-video":
			return frames === 1;
		case "first-and-last-frame-to-video":
			return frames === 2;
		default:
			return false;
	}
}

// Verify the actual ordered input fields. Only counts enter the profile. The per-job
// target digest covers every link, its position and role, and the optional prompt.
function mediaInput(resolved: ResolvedVideo) {
	const { provider, frames, references, row } = resolved;
	const poyo = provider === "poyo";
	const { operation, model } = row.key;
	const input: Readonly<Record<string, unknown>> = resolved.input;
	const audio = poyo ? input.reference_audio_urls : input.audio_with_roles;
	if (
		!inputCounts(provider, model, operation, frames.length, references.length, audio !== undefined)
	)
		return null;
	const fields: Record<string, unknown> = {};
	if (input.prompt !== undefined || operation === "text-to-video") {
		if (typeof input.prompt !== "string" || !input.prompt.trim()) return null;
		fields.prompt = input.prompt;
	}
	if (frames.length) {
		if (poyo) fields.image_urls = frames;
		else
			fields.image_with_roles = frames.map((url, i) => ({
				url,
				role: i === 0 ? "first_frame" : "last_frame",
			}));
	}
	if (references.length) fields[poyo ? "reference_image_urls" : "reference_images"] = references;
	if (audio !== undefined) {
		if (!Array.isArray(audio) || audio.length !== 1) return null;
		const url = poyo ? audio[0] : audio[0]?.url;
		if (typeof url !== "string" || !url) return null;
		if (poyo) fields.reference_audio_urls = [url];
		else fields.audio_with_roles = [{ url, role: "reference_audio" }];
	}
	return { fields, referenceAudio: audio !== undefined };
}
function generationSettings(
	provider: "poyo" | "toapis",
	model: string,
	references: number,
	input: Readonly<Record<string, unknown>>,
) {
	const { duration, resolution } = input;
	if (
		typeof duration !== "number" ||
		!Number.isInteger(duration) ||
		(duration < 2 && !(duration === -1 && provider === "toapis")) ||
		duration > 45 ||
		(resolution !== "480p" && resolution !== "720p" && resolution !== "1080p")
	)
		return null;
	const common = {
		duration,
		resolution,
		output_format: "mp4",
		reference_task_type: references ? "reference" : "auto",
		return_last_frame: false,
	} as const;
	if (provider === "poyo") {
		const { aspect_ratio, generate_audio } = input;
		if (typeof aspect_ratio !== "string" || typeof generate_audio !== "boolean") return null;
		return { ...common, aspect_ratio, generate_audio };
	}
	const { ratio, audio, watermark } = input;
	if (typeof ratio !== "string" || typeof audio !== "boolean" || typeof watermark !== "boolean")
		return null;
	return { ...common, model, ratio, audio, watermark, disable_nsfw: false };
}

export function sharedVideoReview(resolved: ResolvedVideo) {
	const { row, provider, frames, references } = resolved;
	const input: Readonly<Record<string, unknown>> = resolved.input;
	const { model, operation, route } = row.key;
	if (
		(model !== "happywan" && model !== "happywan-prime") ||
		!Object.hasOwn(rows[provider][model], operation) ||
		row.key.provider !== provider
	)
		return;
	const poyo = provider === "poyo";
	const evidence = providerEvidence[provider];
	if (
		row.contract !== rows[provider][model][operation] ||
		row.save?.seconds !== preview.seconds ||
		!compatiblePreview()
	)
		return null;
	if (poyo) {
		if (
			route !== "POST /api/generate/submit" ||
			videoQueueRevision !== qualifiedRevision ||
			poyoVideoSubmitUrl !== evidence.submit ||
			new URL(poyoVideoSubmitUrl).origin !== evidence.origin ||
			happyWanManual.sha256 !== evidence.guide ||
			happyWanStatus.sha256 !== evidence.status
		)
			return null;
	} else if (
		route !== "POST /v1/videos/generations" ||
		toapisVideoSubmitUrl !== evidence.submit ||
		new URL(toapisVideoSubmitUrl).origin !== evidence.origin ||
		row.basis !== evidence.guide ||
		row.countNote?.statusGuide !== evidence.status ||
		row.recovery !== "uncorrelated" ||
		!isDeepStrictEqual(row.submitObjects, ["generation.task"]) ||
		row.submitStatuses !== undefined
	)
		return null;
	const media = mediaInput(resolved);
	const settings = generationSettings(provider, model, references.length, input);
	if (!settings || !media || !isDeepStrictEqual(input, { ...media.fields, ...settings }))
		return null;
	const ratio = poyo ? input.aspect_ratio : input.ratio;
	const frame = happyWanFrame({ resolution: input.resolution, ratio });
	if (!frame && ratio !== "adaptive") return null;
	return {
		issuer: "shared-original",
		version: 1,
		kind: "single-video",
		profile: "happywan-generation-v1",
		operationKey: row.key,
		rowDigest: row.contract,
		evidence,
		settings,
		result: { count: 1, roles: ["video"] },
		frames: frames.length,
		references: references.length,
		referenceAudio: media.referenceAudio,
		correlation: null,
		delivery,
		framing: !frame
			? "The provider chooses the frame based on your inputs and prompt."
			: `${poyo ? "Alibaba Cloud" : "ToAPIs"} lists ${frame.width.toLocaleString("en-US")} × ${frame.height.toLocaleString("en-US")} pixels for this setting.`,
	} as const;
}

export function originalWording(
	written: DerivedVideoWording,
	profile: NonNullable<ReturnType<typeof sharedVideoReview>>,
	resolved: ResolvedVideo,
): DerivedVideoWording {
	const poyo = resolved.provider === "poyo";
	const { row, input } = resolved;
	const fixed = poyo && resolved.input.aspect_ratio !== "adaptive";
	const framing = poyo
		? [
				profile.framing,
				fixed &&
					profile.frames &&
					"Siluet infers that Alibaba’s fixed ratios apply to this Poyo.ai frame request. The frame examples use adaptive.",
				profile.frames && "Siluet sends linked frames without opening them.",
			]
				.filter(Boolean)
				.join(" ")
		: happyWanFraming(row, input, profile.framing);
	return {
		...written,
		framing,
		references:
			poyo && profile.references ? referenceStatements(row, input, true) : written.references,
		save: profile.delivery.notice,
		output:
			profile.operationKey.provider === "toapis"
				? written.output
				: "Expect one MP4 video. The codec and file size are not guaranteed.",
	};
}

// Recovery uses the reviewed v1 facts even after the live projection changes.
export function issuedHappyWanGeneration(
	profile: NonNullable<ReturnType<typeof sharedVideoReview>>,
	job: { provider: string; model: string; operation: string | null },
) {
	const { provider, model, operation } = job;
	return (
		(provider === "poyo" || provider === "toapis") &&
		(model === "happywan" || model === "happywan-prime") &&
		profile.profile === "happywan-generation-v1" &&
		profile.operationKey.provider === provider &&
		profile.operationKey.model === model &&
		profile.operationKey.operation === operation &&
		operation !== null &&
		inputCounts(
			provider,
			model,
			operation,
			profile.frames,
			profile.references,
			profile.referenceAudio,
		) &&
		profile.operationKey.route ===
			(provider === "poyo" ? "POST /api/generate/submit" : "POST /v1/videos/generations") &&
		isDeepStrictEqual(
			profile.settings,
			generationSettings(provider, model, profile.references, profile.settings),
		) &&
		profile.rowDigest === rows[provider][model][operation] &&
		isDeepStrictEqual(profile.evidence, providerEvidence[provider]) &&
		isDeepStrictEqual(profile.delivery, delivery) &&
		profile.result.count === 1 &&
		isDeepStrictEqual(profile.result.roles, ["video"]) &&
		profile.correlation === null
	);
}
