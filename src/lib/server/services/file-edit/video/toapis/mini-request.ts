import {
	miniImageAudioKey,
	miniLocalFrameKey,
} from "../../../../../shared/media-catalog/toapis-video-rows";
import type { StagedMediaDescriptor } from "../../../../../shared/media-staging/descriptor";
import { seedanceImageAudioCounts } from "../../../../../shared/video-studio/seedance-references";
import type { StageMode } from "../../../media-staging/stages";
import { fieldSnapshot } from "../../../prompts/snapshot";
import { toapisVideoJobContract } from "../../../queue/contract";
import type { DerivedVideoRows } from "../../../queue/derived-video";
import { type FileIntent, type FileScope, slotModes } from "../../draft-review";
import {
	type MiniMp4Request,
	miniMp4Profile,
	miniMp4Send,
	miniSlots,
	resolveMiniMp4,
} from "../../mini-mp4";
import { type MiniWavRequest, miniWavSend, resolveMiniWav, withWavStage } from "../../mini-wav";
import {
	type DerivedVideoFileRequest,
	miniFrameSend,
	miniFrameShapeAnswer,
	resolveMiniFrame,
	withStages,
} from "../../video-frames";

export type MiniFileRequest = DerivedVideoFileRequest | MiniWavRequest | MiniMp4Request;

export function resolveMiniFile(live: MiniFileRequest, videoRows: DerivedVideoRows) {
	return "miniMp4" in live
		? resolveMiniMp4(live, videoRows)
		: "wav" in live
			? resolveMiniWav(live, videoRows)
			: resolveMiniFrame(live, videoRows);
}
export type ResolvedMini = NonNullable<ReturnType<typeof resolveMiniFile>>;

export function miniIntent(live: MiniFileRequest, resolved: ResolvedMini): FileIntent {
	const wav = "wav" in live;
	return {
		roles:
			"miniMp4" in live
				? live.slots.map(() => "reference_video")
				: wav
					? live.slots.map(({ kind }) => (kind === "url" ? "reference_image" : "reference_audio"))
					: ["first_frame"],
		...("miniMp4" in live && { mp4Profile: miniMp4Profile }),
		key: live.key,
		snapshot: () =>
			fieldSnapshot("video", live.key, resolved.body, resolved.options, resolved.row.fields),
		contract: toapisVideoJobContract(
			"miniMp4" in live ? live.key : wav ? miniImageAudioKey : miniLocalFrameKey,
			resolved.row.contract,
			resolved.row.basis,
			undefined,
			"miniMp4" in live
				? { references: live.slots.length, submitObjects: resolved.row.submitObjects }
				: wav
					? {
							mediaCounts: seedanceImageAudioCounts(live.slots.length),
							submitObjects: resolved.row.submitObjects,
						}
					: undefined,
		),
	};
}

export function miniSubmission(live: MiniFileRequest, resolved: ResolvedMini, business: string) {
	const wav = "wav" in live;
	return {
		...miniIntent(live, resolved),
		send:
			"miniMp4" in live
				? miniMp4Send(live, resolved.row, business)
				: wav
					? miniWavSend(live, resolved.row, business)
					: miniFrameSend(live, resolved.row, business),
		claimed: live.handles,
		uploads:
			"miniMp4" in live ? live.uploads.map(({ position }) => position) : [live.files[0].position],
		video: { acceptTerms: live.acceptTerms === true, save: resolved.row.save?.seconds ?? null },
	};
}

/** Restore a distinct handle's reviewed descriptor in every slot it fills. */
export function renewMiniFiles(
	live: MiniFileRequest,
	modes: readonly (StageMode & { descriptor: StagedMediaDescriptor })[],
	pending: FileScope["pending"],
) {
	const wav = "wav" in live;
	const [mode] = modes;
	if (pending) {
		if ("miniMp4" in live && live.uploads.length > 1) pending.unresolved.push("upload count");
		pending.unresolved.push(
			"miniMp4" in live
				? "video properties"
				: wav
					? "audio properties"
					: "starting frame dimensions",
		);
	} else if (!wav && !("miniMp4" in live)) {
		const shape = miniFrameShapeAnswer(mode);
		if (shape) return shape;
	}
	const descriptor = mode.descriptor;
	if ("miniMp4" in live) {
		const renewed = slotModes(live.slots, modes).map((m) => m.descriptor);
		const group = renewed.every((d) => d.mime === "video/mp4") && miniSlots(renewed);
		return group && { ...live, ...group };
	}
	if ("wav" in live) return descriptor.mime === "audio/wav" && withWavStage(live, descriptor);
	return (
		descriptor.mime !== "video/mp4" &&
		descriptor.mime !== "audio/wav" &&
		withStages(live, [descriptor])
	);
}
