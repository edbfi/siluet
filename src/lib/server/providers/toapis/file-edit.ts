import { fileUploadRoutes } from "../../../shared/image-studio/file-edit";
import {
	isFlashEditKey,
	seedanceEditOperation,
	seedreamRoutes,
} from "../../../shared/media-catalog/registry";
import { miniVideoReferenceLimits } from "../../../shared/media-catalog/toapis-mini";
import { seedanceReferenceKind } from "../../../shared/video-studio/seedance-references";
import type { CheckFetch } from "../connection-check";
import type { UploadFile } from "../file-upload";
import { createToapisImage } from "./image";
import {
	interpretToapisUpload,
	toapisAudioUploadUrl,
	toapisUploadPolicy,
	toapisVideoUploadUrl,
} from "./upload";
import { createToapisVideo, type ToapisVideoBody, toapisVideoSubmitUrl } from "./video";

function toapisUploadEndpoint(mime: UploadFile["mime"]) {
	if (mime === "video/mp4") return toapisVideoUploadUrl;
	if (mime === "audio/wav") return toapisAudioUploadUrl;
	return fileUploadRoutes.toapis;
}

/** Only draft dispatch supplies a reviewed route for Mini and Flash. Legacy dispatch
 * retains the sole-source standard edit. */
function mp4Limit(model: string | null, operation: string | null, route?: string) {
	const { key } = seedanceEditOperation;
	const source = { provider: key.provider, model, route, operation };
	if (seedanceReferenceKind(source) === "video") return miniVideoReferenceLimits.max;
	if ((model === key.model && operation === key.operation) || isFlashEditKey(source)) return 1;
	return 0;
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

export const toapisFileEdit = {
	provider: "toapis",
	uploadEndpoint: toapisUploadEndpoint,
	uploadContract: toapisUploadEndpoint,
	interpretUpload: interpretToapisUpload,
	uploadPolicy: toapisUploadPolicy,
	mp4Limit,
	imageUrl: seedreamRoutes.toapis.origin + seedreamRoutes.toapis.path,
	createImage: createToapisImage,
	video: "toapis",
	videoUrl: toapisVideoSubmitUrl,
	sendVideo: sendToapisFileVideo,
} as const;
