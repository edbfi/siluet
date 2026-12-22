import { isExtMixed, isExtModel, isExtReference } from "#lib/shared/media-catalog/seedance-ext.ts";
import { hasExtFiles } from "#lib/shared/video-studio/ext-body.ts";
import type { ProviderId } from "../../../../shared/providers/connections";
import type { Installation } from "../../../db/installation";
import { type CheckFetch, isRecord } from "../../../providers/connection-check";
import type { Submission } from "../../../providers/image-job";
import type { ToapisVideoBody } from "../../../providers/toapis/video";
import { echoesPrivateInput } from "../../diagnostics/text-redaction";
import type { VideoTarget } from "../../queue/video";
import { poyoJobs } from "./poyo";
import type { StatusReader } from "./status";
import { toapisJobs } from "./toapis";

/** Bind each provider's image and video transports to the same runtime fetch. */
export function jobAdapters(installation: Installation, read?: CheckFetch) {
	return {
		poyo: poyoJobs(installation, read),
		toapis: toapisJobs(installation, read),
	} satisfies Record<ProviderId, { statusReader: StatusReader }>;
}

export type JobAdapters = ReturnType<typeof jobAdapters>;

// A withheld identifier must be recognized before the provider adapter discards
// conflicting or ambiguous fields. The approved operation selects this check.
function privateTaskId(body: ToapisVideoBody, key: string) {
	const metadata = isRecord(body.metadata) ? body.metadata : undefined;
	const texts = [body.prompt, metadata?.negative_prompt].filter(
		(value): value is string => typeof value === "string",
	);
	const frames = Array.isArray(body.image_with_roles)
		? body.image_with_roles.flatMap((entry: unknown) =>
				isRecord(entry) && typeof entry.url === "string" ? [entry.url] : [],
			)
		: [];
	if (Array.isArray(metadata?.image_list)) {
		for (const entry of metadata.image_list) {
			if (isRecord(entry) && typeof entry.image_url === "string") frames.push(entry.image_url);
		}
	}
	return (id: string, expandedDecimal = false) =>
		echoesPrivateInput(id, key, texts, frames, ["tsk_vid_", "video_"], expandedDecimal);
}

export async function submitVideo(
	adapters: JobAdapters,
	key: string,
	target: VideoTarget,
	issuer?: "h3-max-production-v1" | "shared-single-video-v1",
): Promise<Submission> {
	switch (target.provider) {
		case "poyo":
			return adapters.poyo.video.submit(key, target.body, target.referenceKey, issuer);
		case "toapis": {
			if (
				target.referenceKey ||
				(isExtModel(target.body.model) &&
					("reference_images" in target.body || hasExtFiles(target.body)))
			) {
				// A clip-only body has no images, so its clips or sounds name the mixed operation.
				if (
					target.referenceKey?.model !== target.body.model ||
					!(hasExtFiles(target.body)
						? isExtMixed(target.referenceKey)
						: isExtReference(target.referenceKey) && "reference_images" in target.body)
				)
					return { kind: "rejected", reason: "validation" };
			}
			const result = await adapters.toapis.video.submit(
				key,
				target.body,
				target.business,
				target.objects,
				target.statuses,
				target.checkTaskPrivacy ? privateTaskId(target.body, key) : undefined,
				issuer === "shared-single-video-v1" ? issuer : undefined,
			);
			// Accepted IDs enter durable job storage and polling URLs even with prompt storage off.
			const { body } = target;
			if (
				result.kind === "accepted" &&
				body.model === "wan2.6" &&
				("size" in body || "image_urls" in body)
			) {
				const metadata = isRecord(body.metadata) ? body.metadata : undefined;
				const media = [
					metadata?.audio_url,
					...(Array.isArray(body.image_urls) ? body.image_urls : []),
				].filter((value): value is string => typeof value === "string");
				const texts = [body.prompt, metadata?.negative_prompt, metadata?.template].filter(
					(value): value is string => typeof value === "string",
				);
				if (echoesPrivateInput(result.taskId, key, texts, media, ["tsk_vid_", "video_"]))
					return { kind: "unknown" };
			}
			return result;
		}
	}
}
