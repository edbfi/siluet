import type { ProviderId } from "../../../../shared/providers/connections";
import type { Installation } from "../../../db/installation";
import { type CheckFetch, isRecord } from "../../../providers/connection-check";
import type { Submission } from "../../../providers/image-job";
import { echoesPrivateInput } from "../../diagnostics/text-redaction";
import type { VideoTarget } from "../../queue/video";
import { poyoJobs } from "./poyo";
import type { StatusReader } from "./status";
import { toapisJobs } from "./toapis";

/** Bind each provider's image and video transports to the same runtime fetch. */
export function jobAdapters(installation: Installation, read?: CheckFetch) {
	return {
		poyo: poyoJobs(read),
		toapis: toapisJobs(installation, read),
	} satisfies Record<ProviderId, { statusReader: StatusReader }>;
}

export type JobAdapters = ReturnType<typeof jobAdapters>;

export async function submitVideo(
	adapters: JobAdapters,
	key: string,
	target: VideoTarget,
	issuer?: "h3-max-production-v1",
): Promise<Submission> {
	switch (target.provider) {
		case "poyo":
			return adapters.poyo.video.submit(key, target.body, target.referenceKey, issuer);
		case "toapis": {
			const result = await adapters.toapis.video.submit(
				key,
				target.body,
				target.business,
				target.objects,
				target.statuses,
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
