import { referenceFileByteLimit } from "../../../shared/image-studio/derived";
import type { QueueReferences } from "../../../shared/media-catalog/queue-row";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import type { StagedMediaDescriptor } from "../../../shared/media-staging/descriptor";
import {
	maxLocalWebpBytes,
	maxMp4SentBytes,
	maxWavSentBytes,
} from "../../../shared/media-staging/limits";
import type { FileDispatch } from "./request";

export type StagedFiles = Pick<FileDispatch, "files">;

/** A staged copy agrees with the setting: cleaned while cleaning is on, original while off. */
export const matchesCleaning = (setting: CleaningSetting, live: StagedFiles) =>
	live.files.every(({ stage }) => setting.enabled === (stage.transform !== "original"));

export const slotByteLimit = (configured: number, mime: StagedMediaDescriptor["mime"]) => {
	if (mime === "video/mp4") return maxMp4SentBytes;
	if (mime === "audio/wav") return maxWavSentBytes;
	return mime === "image/webp" ? Math.min(configured, maxLocalWebpBytes) : configured;
};

/** The first file slot over its effective byte limit, refused before anything is sent. */
export function sizeRefusal(
	live: Pick<FileDispatch, "files" | "input">,
	references?: QueueReferences,
) {
	const provider = live.input.provider;
	const configured = referenceFileByteLimit(provider, references);
	const over = live.files.find(({ stage }) => stage.size > slotByteLimit(configured, stage.mime));
	return over
		? ({
				error: "limit",
				provider,
				limit: slotByteLimit(configured, over.stage.mime),
				size: over.stage.size,
				position: over.position,
			} as const)
		: null;
}
