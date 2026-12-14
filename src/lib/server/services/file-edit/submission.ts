import type { ProviderId } from "../../../shared/providers/connections";
import type { CheckFetch } from "../../providers/connection-check";
import { filePost } from "../../providers/file-post";
import type { ReviewedImageRequest, Submission } from "../../providers/image-job";
import { fileProviders } from "./file-providers";
import type { FileDispatch } from "./request";

/** Check the filled wire URL against the same fixed route before either dispatcher pins it. */
function fileSubmitEndpoint(provider: ProviderId, video: FileDispatch["video"]) {
	const adapter = fileProviders[provider];
	if (video !== undefined) return video === adapter.video ? adapter.videoUrl : null;
	return adapter.imageUrl;
}

export function sendFileEdit(
	provider: ProviderId,
	key: string,
	request: ReviewedImageRequest,
	read: CheckFetch = filePost(request.url, 30_000),
) {
	return fileProviders[provider].createImage(read).submit(key, request);
}

export type FileSenders = {
	edit?: typeof sendFileEdit;
	video?: typeof fileProviders.poyo.sendVideo;
	toapisVideo?: typeof fileProviders.toapis.sendVideo;
};

export type FileSubmission = {
	readonly request: NonNullable<ReturnType<FileDispatch["build"]>>;
	send(key: string, read: CheckFetch, senders: FileSenders): Promise<Submission>;
};

/** Bind the reviewed request to its sender before pinning. Only the send boundary calls it. */
export function buildFileSubmission(
	provider: ProviderId,
	live: FileDispatch,
	urls: readonly string[],
): FileSubmission | null {
	if (live.input.provider !== provider) return null;
	const request = live.build(urls);
	const endpoint = fileSubmitEndpoint(provider, live.video);
	if (!request || !endpoint || request.url !== endpoint) return null;
	if ("method" in request) {
		if (live.video !== undefined) return null;
		return {
			request,
			send: (key, read, { edit = sendFileEdit }) => edit(provider, key, request, read),
		};
	}
	if (live.video === undefined) return null;
	const adapter = fileProviders[provider];
	switch (adapter.video) {
		case true:
			if ("business" in request) return null;
			return {
				request,
				send: (key, read, { video = adapter.sendVideo }) => video(key, request, read),
			};
		case "toapis":
			if (!("business" in request)) return null;
			return {
				request,
				send: (key, read, { toapisVideo = adapter.sendVideo }) => toapisVideo(key, request, read),
			};
	}
}
