import { fileUploadRoutes, neutralFilename } from "../../../shared/image-studio/file-edit";
import type { SeedreamProvider } from "../../../shared/image-studio/seedream-options";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import {
	isFlashEditKey,
	seedanceEditOperation,
	seedreamRoutes,
} from "../../../shared/media-catalog/registry";
import { miniVideoReferenceLimits } from "../../../shared/media-catalog/toapis-mini";
import { parseMp4StageDescriptor } from "../../../shared/media-staging/descriptor";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import { seedanceReferenceKind } from "../../../shared/video-studio/seedance-references";
import type { CheckFetch } from "../../providers/connection-check";
import { filePost } from "../../providers/file-post";
import type { UploadFile, UploadOutcome } from "../../providers/file-upload";
import type { ReviewedImageRequest } from "../../providers/image-job";
import { createPoyoImage } from "../../providers/poyo/image";
import { interpretPoyoUpload } from "../../providers/poyo/upload";
import { createPoyoVideo, poyoVideoSubmitUrl } from "../../providers/poyo/video";
import { createToapisImage } from "../../providers/toapis/image";
import {
	interpretToapisUpload,
	toapisAudioUploadUrl,
	toapisVideoUploadUrl,
} from "../../providers/toapis/upload";
import {
	createToapisVideo,
	type ToapisVideoBody,
	toapisVideoSubmitUrl,
} from "../../providers/toapis/video";
import { answeredEarly, UploadTransportError } from "../../providers/upload-post";
import { ChangedStage, type StageChunks, stageChunkBytes } from "../media-staging/stage-readers";
import type { FileDispatch } from "./request";
import { transportOutcome } from "./upload-policy";

export function toapisUploadEndpoint(mime: UploadFile["mime"]) {
	if (mime === "video/mp4") return toapisVideoUploadUrl;
	if (mime === "audio/wav") return toapisAudioUploadUrl;
	return fileUploadRoutes.toapis;
}

export function uploadEndpoint(provider: SeedreamProvider, mime: UploadFile["mime"]) {
	if (provider === "toapis") return toapisUploadEndpoint(mime);
	return mime === "video/mp4" || mime === "audio/wav" ? null : fileUploadRoutes[provider];
}

/** Check the filled wire URL against the same fixed route before either dispatcher pins it. */
export function fileSubmitEndpoint(provider: SeedreamProvider, video: true | "toapis" | undefined) {
	if (video === "toapis") return provider === "toapis" ? toapisVideoSubmitUrl : null;
	if (video) return provider === "poyo" ? poyoVideoSubmitUrl : null;
	const route = seedreamRoutes[provider];
	return route.origin + route.path;
}

const uploadFilename = (mime: UploadFile["mime"]) =>
	mime === "video/mp4"
		? "source.mp4"
		: mime === "audio/wav"
			? "reference.wav"
			: neutralFilename(mime);

/** Only draft dispatch supplies a reviewed route for Mini and Flash. Legacy dispatch
 * retains the sole-source standard edit. Check every slot, including repeats. */
export function matchesSourceUpload(
	live: FileDispatch,
	model: string | null,
	operation: string | null,
	route?: string,
) {
	const { key } = seedanceEditOperation;
	const source = { provider: live.input.provider, model, route, operation };
	const edit =
		(live.input.provider === key.provider && model === key.model && operation === key.operation) ||
		isFlashEditKey(source);
	const mini = seedanceReferenceKind(source) === "video";
	if (!edit && !mini)
		return (
			!live.files.some(({ stage }) => stage.mime === "video/mp4") &&
			!live.slots.some((slot) => slot.kind === "file" && slot.stage.mime === "video/mp4")
		);
	return (
		live.video === "toapis" &&
		live.slots.length >= 1 &&
		live.slots.length <= (mini ? miniVideoReferenceLimits.max : 1) &&
		live.files.length === live.slots.length &&
		live.slots.every((slot, index) => {
			const file = live.files[index];
			return (
				file?.position === index + 1 &&
				slot.kind === "file" &&
				!!parseMp4StageDescriptor(file.stage) &&
				canonicalJson(slot.stage) === canonicalJson(file.stage)
			);
		})
	);
}

/**
 * Leg B progress. `onSent` reports the file bytes the transport has pulled so far, never the
 * multipart framing, and ends at the file size. Pulls lead the wire by the socket buffer, so this
 * is "read by the transfer", not "received". `onProduced` fires once the whole body is produced.
 */
export type UploadProgress = {
	readonly onSent?: (bytes: number) => void;
	readonly onProduced?: () => void;
};

/**
 * Upload one staged file from a verified buffer or an opened disk copy. It produces
 * small chunks as transport pulls them and stops producing once the request settles, so
 * this resolves only after the body has drained or stopped: the next file can then reuse
 * the buffer without reaching bytes still in flight.
 */
export async function uploadFile(
	provider: SeedreamProvider,
	key: string,
	file: UploadFile,
	bytes: Uint8Array<ArrayBuffer> | StageChunks,
	read: CheckFetch,
	progress: UploadProgress = {},
): Promise<UploadOutcome> {
	const url = uploadEndpoint(provider, file.mime);
	if (!url) {
		if (!(bytes instanceof Uint8Array)) await bytes.close().catch(() => {});
		return { kind: "unknown", reason: "policy", row: 1, sent: false, retry: false };
	}
	const boundary = `siluet-${crypto.randomUUID()}`;
	const prefix = Buffer.from(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${uploadFilename(file.mime)}"\r\nContent-Type: ${file.mime}\r\n\r\n`,
	);
	const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
	const buffered = bytes instanceof Uint8Array;
	const size = buffered ? bytes.length : file.size;
	let offset = 0;
	let diskFailure: UploadOutcome | undefined;
	let activePull: Promise<void> | undefined;
	// The stream serializes pulls. Cancellation can resolve read() before the
	// producer finishes its identity and digest checks. Settle that last pull first.
	async function stopPulls() {
		stopped = true;
		await activePull;
	}
	const transportFailure = (error: unknown) =>
		error instanceof UploadTransportError
			? transportOutcome(error.failure, error.unsent, produced)
			: transportOutcome("reset", false, produced);
	let started = false;
	let stopped = false;
	// The producer reached the end of the multipart body.
	let produced = false;
	const enqueue = (controller: ReadableStreamDefaultController<Uint8Array>, part: Uint8Array) => {
		if (stopped) return;
		controller.enqueue(part);
		offset += part.length;
		progress.onSent?.(offset);
	};
	const pullDisk = async (controller: ReadableStreamDefaultController<Uint8Array>) => {
		if (buffered) return;
		try {
			if (!started) {
				await bytes.verify();
				if (!stopped) {
					started = true;
					controller.enqueue(prefix);
				}
			} else {
				const chunk = await bytes.next(new Uint8Array(Math.min(stageChunkBytes, size - offset)));
				enqueue(controller, chunk);
			}
		} catch (error) {
			diskFailure =
				error instanceof ChangedStage
					? { kind: "stage-changed" }
					: { kind: "unknown", reason: "body-read", row: 12, retry: false };
			if (!stopped) controller.error(error);
		}
	};
	const body = new ReadableStream<Uint8Array>(
		{
			pull(controller) {
				if (stopped) {
					controller.error(new Error("Upload settled."));
					return;
				}
				if (!buffered && (!started || offset < size)) {
					activePull = pullDisk(controller);
					return activePull;
				}
				if (!started) {
					started = true;
					controller.enqueue(prefix);
					return;
				}
				if (buffered && offset < size) {
					enqueue(controller, bytes.slice(offset, Math.min(offset + stageChunkBytes, size)));
					return;
				}
				controller.enqueue(suffix);
				controller.close();
				produced = true;
				progress.onProduced?.();
			},
			cancel() {
				stopped = true;
			},
		},
		{ highWaterMark: 0 },
	);
	try {
		const response = await read(url, {
			method: "POST",
			redirect: "error",
			headers: {
				Authorization: `Bearer ${key}`,
				"content-type": `multipart/form-data; boundary=${boundary}`,
				"content-length": String(prefix.length + size + suffix.length),
			},
			body,
		});
		// Whether the body was complete when the response headers arrived, not after its JSON
		// was read: the pinned transport buffers the response first and says so.
		const complete = produced && !answeredEarly(response);
		if (!buffered) await stopPulls();
		const interpret = provider === "poyo" ? interpretPoyoUpload : interpretToapisUpload;
		const outcome = interpret(response.status, parseJson(await response.bytes()), file);
		if (diskFailure && (diskFailure.kind === "stage-changed" || outcome.kind !== "rejected"))
			return diskFailure;
		// A success before the whole body was produced cannot describe the reviewed file: row 4.
		return complete || outcome.kind === "rejected" || outcome.kind === "unknown"
			? outcome
			: transportOutcome("reset", false, false);
	} catch (error) {
		if (!buffered) await stopPulls();
		if (diskFailure)
			return {
				...diskFailure,
				...(error instanceof UploadTransportError && error.unsent && { sent: false }),
			};
		return transportFailure(error);
	} finally {
		// In-flight reads settle before the attempt gives back its descriptor.
		stopped = true;
		if (!buffered) await bytes.close().catch(() => {});
	}
}

function parseJson(bytes: Uint8Array): unknown {
	try {
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		return undefined;
	}
}

export function sendFileEdit(
	provider: SeedreamProvider,
	key: string,
	request: ReviewedImageRequest,
	read: CheckFetch = filePost(request.url, 30_000),
) {
	const adapter = provider === "poyo" ? createPoyoImage(read) : createToapisImage(read);
	return adapter.submit(key, request);
}

/** A frame job's video submission (G8c), always to Poyo.ai's pinned submit route. */
export type VideoFileRequest = {
	readonly url: typeof poyoVideoSubmitUrl;
	readonly body: PoyoVideoBody;
};

/** Submit a frame job's one video through Poyo.ai's video adapter, which pins the submit URL. */
export function sendFileVideo(
	key: string,
	request: VideoFileRequest,
	read: CheckFetch = filePost(poyoVideoSubmitUrl, 30_000),
) {
	return createPoyoVideo(read).submit(key, request.body);
}

export type ToapisFileVideoRequest = {
	readonly url: typeof toapisVideoSubmitUrl;
	readonly body: ToapisVideoBody;
	readonly business: string;
};

export function sendToapisFileVideo(
	key: string,
	request: ToapisFileVideoRequest,
	read: CheckFetch,
) {
	return createToapisVideo(read).submit(key, request.body, request.business);
}
