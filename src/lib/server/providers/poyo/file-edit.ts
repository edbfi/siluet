import { fileUploadRoutes } from "../../../shared/image-studio/file-edit";
import { seedreamRoutes } from "../../../shared/media-catalog/registry";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import type { CheckFetch } from "../connection-check";
import { filePost } from "../file-post";
import type { UploadFile } from "../file-upload";
import { createPoyoImage } from "./image";
import { interpretPoyoUpload, poyoUploadPolicy } from "./upload";
import { createPoyoVideo, poyoVideoSubmitUrl } from "./video";

export type VideoFileRequest = {
	readonly url: typeof poyoVideoSubmitUrl;
	readonly body: PoyoVideoBody;
};

export function sendFileVideo(
	key: string,
	request: VideoFileRequest,
	read: CheckFetch = filePost(poyoVideoSubmitUrl, 30_000),
) {
	return createPoyoVideo(read).submit(key, request.body);
}

export const poyoFileEdit = {
	provider: "poyo",
	uploadEndpoint: (mime: UploadFile["mime"]) =>
		mime === "video/mp4" || mime === "audio/wav" ? null : fileUploadRoutes.poyo,
	uploadContract: (_mime: UploadFile["mime"], profile: string) => profile,
	interpretUpload: interpretPoyoUpload,
	uploadPolicy: poyoUploadPolicy,
	mp4Limit: () => 0,
	imageUrl: seedreamRoutes.poyo.origin + seedreamRoutes.poyo.path,
	createImage: createPoyoImage,
	video: true,
	videoUrl: poyoVideoSubmitUrl,
	sendVideo: sendFileVideo,
} as const;
