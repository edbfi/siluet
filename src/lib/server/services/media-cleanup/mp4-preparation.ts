import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import {
	extensionMp4Profile,
	extensionMp4ProfileHeader,
	flashMp4ProfileHeader,
	type Mp4StageProfile,
	miniMp4ProfileHeader,
} from "../../../shared/media-staging/descriptor";
import { maxMp4AttachedBytes, maxMp4SentBytes } from "../../../shared/media-staging/limits";
import type { ExtensionModel } from "../../../shared/video-studio/seedance-extension";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import {
	localExtensionQualified,
	localFlashMp4Qualified,
	localMiniMp4Qualified,
	localMp4AudioQualified,
	localMp4Qualified,
} from "../file-edit/mp4-qualification";
import type { ReceivedSource } from "../media-staging/receive-source";
import type { ScratchPool } from "../media-staging/scratch";
import { ChangedStage } from "../media-staging/stage-readers";
import type { StreamedStageMedia } from "../media-staging/stages";
import { TruncatedVideoError, UnsupportedVideoError } from "../video-media/errors";
import {
	mp4InputMinimumSeconds,
	mp4InputSampleLimit,
	mp4MiniMinimumSeconds,
} from "../video-media/limits";
import { writeAt } from "../video-media/positional-io";
import { ChangedVideoSource, prepareMp4 } from "../video-media/prepare-mp4";
import { PreparationError } from "./preparation";
import { createStreamedPreparation, type StreamedPreparationOptions } from "./streamed-preparation";

// Only the video stsz can expand to one uint32 per sample. Each track's
// hdlr may need a missing name terminator. AAC fill changes in place.
const maxRemuxGrowth = 4 * mp4InputSampleLimit + 2;

const failures = {
	busy: ["Another file is being prepared.", "Retry after the current preparation finishes."],
	cancelled: ["MP4 preparation was cancelled.", "Select the file again to retry."],
	timeout: ["MP4 preparation timed out.", "Choose a smaller MP4 and try again."],
	failed: ["The MP4 could not be prepared.", "Select the file again to retry."],
} as const;

// Reconcile the entire attachment with the receipt, including bytes a remux would drop.
// When cleaning is off this pass also writes the original to the private stage.
async function verifyReceipt(
	source: ReceivedSource,
	original: FileHandle | undefined,
	check: () => void,
) {
	const digest = createHash("sha256");
	const buffer = Buffer.allocUnsafe(Math.min(source.size, 1024 * 1024));
	let offset = 0;
	while (offset < source.size) {
		check();
		const { bytesRead } = await source.file.read(
			buffer,
			0,
			Math.min(buffer.length, source.size - offset),
			offset,
		);
		if (!bytesRead) throw new ChangedStage();
		const chunk = buffer.subarray(0, bytesRead);
		digest.update(chunk);
		if (original) await writeAt(original, offset, chunk, check);
		offset += bytesRead;
	}
	if (digest.digest("hex") !== source.digest) throw new ChangedStage();
}

async function mp4Stage(
	source: ReceivedSource,
	cleaning: CleaningSetting,
	check: () => void,
	audio: boolean,
	profile?: "mini" | "flash" | ExtensionModel,
) {
	const mini = profile === "mini" || undefined;
	const flash = profile === "flash" || undefined;
	const extension = profile === "mini" || profile === "flash" ? undefined : profile;
	const { identity } = source;
	if (identity.size !== BigInt(source.size)) throw new ChangedStage();
	const checkIdentity = async () => {
		const current = await source.file.stat({ bigint: true });
		if (
			current.size !== identity.size ||
			current.mtimeNs !== identity.mtimeNs ||
			current.ctimeNs !== identity.ctimeNs
		)
			throw new ChangedStage();
	};
	const media: StreamedStageMedia<Mp4StageProfile> = {
		mime: "video/mp4",
		transform: cleaning.enabled ? "none" : "original",
		revision: cleaning.revision,
		rotated: false,
		width: 0,
		height: 0,
		size: Math.min(source.size + (cleaning.enabled ? maxRemuxGrowth : 0), maxMp4SentBytes),
		async write(file) {
			const cleaned = cleaning.enabled ? { file, digest: createHash("sha256") } : undefined;
			try {
				const prepared = await prepareMp4(source.path, {
					audio: audio || undefined,
					flash,
					mini,
					extension,
					stage: { source: identity, check, cleaned },
				});
				const { duration, miniDuration, width, height, bytes, tracks } = prepared;
				const measured = prepared.extension;
				if (extension !== measured?.model) throw new ChangedStage();
				await verifyReceipt(source, cleaned ? undefined : file, check);
				await checkIdentity();
				media.size = bytes;
				media.width = width;
				media.height = height;
				media.mp4 = {
					duration,
					...(miniDuration && { miniDuration }),
					...(measured && { extension: { profile: extensionMp4Profile, ...measured } }),
					...(flash && { flash }),
					width,
					height,
					codec: "avc1",
					...(tracks.some((track) => track.type === "audio") && { audio: "aac-lc" }),
				};
				return cleaned ? cleaned.digest.digest("hex") : source.digest;
			} catch (error) {
				// A concurrent write can also look like a truncated or unsupported MP4.
				if (error instanceof ChangedVideoSource) throw new ChangedStage();
				if (!(error instanceof TruncatedVideoError || error instanceof UnsupportedVideoError))
					throw error;
				await checkIdentity();
				// A same-size rewrite can share the receipt timestamp on coarse filesystems.
				await verifyReceipt(source, undefined, check);
				await checkIdentity();
				if (error instanceof TruncatedVideoError)
					throw new PreparationError("declined", [
						"The MP4 is incomplete.",
						"Select a complete file.",
					]);
				throw new PreparationError("declined", [
					"The clip is outside the supported MP4 profile.",
					`Choose a ${mini || extension ? mp4MiniMinimumSeconds : mp4InputMinimumSeconds}–15 second H.264 MP4 ${audio || extension ? "with optional AAC-LC audio" : "without audio"}, 24–60 fps and up to 50 MB after preparation. Use 300–6,000 px per edge, 407,696–8,847,360 pixels in total and a width-to-height ratio of 0.4–2.5.`,
				]);
			}
		},
	};
	return media;
}

export function createStreamedMp4Preparation(
	installation: RuntimeInstallation,
	scratch: ScratchPool,
	{
		audio = localMp4Qualified && localMp4AudioQualified,
		flash = localMp4Qualified && localFlashMp4Qualified,
		mini = localMp4Qualified && localMp4AudioQualified && localMiniMp4Qualified,
		extension = localExtensionQualified ? "header" : undefined,
		...options
	}: StreamedPreparationOptions & {
		audio?: boolean;
		mini?: boolean;
		flash?: boolean;
		extension?: ExtensionModel | "header";
	} = {},
) {
	return createStreamedPreparation<
		StreamedStageMedia<Mp4StageProfile>,
		"mini" | "flash" | ExtensionModel | undefined
	>(
		installation,
		scratch,
		{
			limit: maxMp4AttachedBytes,
			failure: (reason) => new PreparationError(reason, failures[reason]),
			select(headers) {
				const requested = headers.get(miniMp4ProfileHeader);
				const edit = headers.get(flashMp4ProfileHeader);
				const header = headers.get(extensionMp4ProfileHeader);
				// The guarded archive selects per request. A fixed test profile accepts no override.
				const model = extension === "header" ? header : extension;
				if (header !== null || model != null) {
					if (
						requested === null &&
						edit === null &&
						(header === null || extension === "header") &&
						(model === "seedance-2-5" || model === "seedance-2-5-flash")
					)
						return model;
				} else {
					if (requested === null && edit === null) return undefined;
					if (edit === null && requested === "1" && audio && mini) return "mini";
					if (requested === null && edit === "1" && flash) return "flash";
				}
				throw new PreparationError("declined", [
					"MP4 preparation profile unavailable.",
					"Select the file again to retry.",
				]);
			},
			prepare: (source, cleaning, check, selected) =>
				mp4Stage(source, cleaning, check, audio && selected !== "flash", selected),
		},
		options,
	);
}
