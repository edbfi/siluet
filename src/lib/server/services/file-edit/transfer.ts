import { fileUploadRoutes, neutralFilename } from "../../../shared/image-studio/file-edit";
import type { SeedreamProvider } from "../../../shared/image-studio/seedream-options";
import { seedreamRoutes } from "../../../shared/media-catalog/registry";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import type { CheckFetch } from "../../providers/connection-check";
import { filePost } from "../../providers/file-post";
import type { UploadFile, UploadOutcome } from "../../providers/file-upload";
import type { ReviewedImageRequest } from "../../providers/image-job";
import { createPoyoImage } from "../../providers/poyo/image";
import { interpretPoyoUpload } from "../../providers/poyo/upload";
import { createPoyoVideo, poyoVideoSubmitUrl } from "../../providers/poyo/video";
import { createToapisImage } from "../../providers/toapis/image";
import { interpretToapisUpload, toapisAudioUploadUrl } from "../../providers/toapis/upload";
import {
	createToapisVideo,
	type ToapisVideoBody,
	toapisVideoSubmitUrl,
} from "../../providers/toapis/video";
import { answeredEarly, UploadTransportError } from "../../providers/upload-post";
import { transportOutcome } from "./upload-policy";

// Bytes copied out of the shared dispatch buffer per pull.
const chunkBytes = 65_536;

export const uploadEndpoint = (provider: SeedreamProvider, mime: UploadFile["mime"]) =>
	mime === "audio/wav" && provider === "toapis" ? toapisAudioUploadUrl : fileUploadRoutes[provider];

/** Check the filled wire URL against the same fixed route before either dispatcher pins it. */
export function fileSubmitEndpoint(provider: SeedreamProvider, video: true | "toapis" | undefined) {
	if (video === "toapis") return provider === "toapis" ? toapisVideoSubmitUrl : null;
	if (video) return provider === "poyo" ? poyoVideoSubmitUrl : null;
	const route = seedreamRoutes[provider];
	return route.origin + route.path;
}

const uploadFilename = (mime: UploadFile["mime"]) =>
	mime === "audio/wav" ? "reference.wav" : neutralFilename(mime);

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
 * Upload one staged file from the dispatcher's buffer. The body copies the buffer out in
 * small chunks as transport pulls them and stops producing once the request settles, so
 * this resolves only after the body has drained or stopped: the next file can then reuse
 * the buffer without reaching bytes still in flight.
 */
export async function uploadFile(
	provider: SeedreamProvider,
	key: string,
	file: UploadFile,
	bytes: Uint8Array<ArrayBuffer>,
	read: CheckFetch,
	progress: UploadProgress = {},
): Promise<UploadOutcome> {
	const url = uploadEndpoint(provider, file.mime);
	const boundary = `siluet-${crypto.randomUUID()}`;
	const prefix = Buffer.from(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${uploadFilename(file.mime)}"\r\nContent-Type: ${file.mime}\r\n\r\n`,
	);
	const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
	let offset = 0;
	let started = false;
	let stopped = false;
	// The producer reached the end of the multipart body.
	let produced = false;
	const body = new ReadableStream<Uint8Array>(
		{
			// Nothing is produced before the transport asks: the prefix is the first pull.
			pull(controller) {
				if (stopped) {
					controller.error(new Error("Upload settled."));
					return;
				}
				if (!started) {
					started = true;
					controller.enqueue(prefix);
					return;
				}
				if (offset < bytes.length) {
					const end = Math.min(offset + chunkBytes, bytes.length);
					controller.enqueue(bytes.slice(offset, end));
					offset = end;
					progress.onSent?.(offset);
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
				"content-length": String(prefix.length + bytes.length + suffix.length),
			},
			body,
		});
		// Whether the body was complete when the response headers arrived, not after its JSON
		// was read: the pinned transport buffers the response first and says so.
		const complete = produced && !answeredEarly(response);
		const interpret = provider === "poyo" ? interpretPoyoUpload : interpretToapisUpload;
		const outcome = interpret(response.status, parseJson(await response.bytes()), file);
		// A success before the whole body was produced cannot describe the reviewed file: row 4.
		return complete || outcome.kind === "rejected" || outcome.kind === "unknown"
			? outcome
			: transportOutcome("reset", false, false);
	} catch (error) {
		return error instanceof UploadTransportError
			? transportOutcome(error.failure, error.unsent, produced)
			: transportOutcome("reset", false, produced);
	} finally {
		// From here on, no chunk of this buffer reaches the body.
		stopped = true;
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
