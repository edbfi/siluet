import type { ProviderId } from "../../../../shared/providers/connections";
import type { Installation } from "../../../db/installation";
import type { CheckFetch } from "../../../providers/connection-check";
import type { Submission } from "../../../providers/image-job";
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

export function submitVideo(
	adapters: JobAdapters,
	key: string,
	target: VideoTarget,
	issuer?: "h3-max-production-v1",
): Promise<Submission> {
	switch (target.provider) {
		case "poyo":
			return adapters.poyo.video.submit(key, target.body, target.referenceKey, issuer);
		case "toapis":
			return adapters.toapis.video.submit(
				key,
				target.body,
				target.business,
				target.objects,
				target.statuses,
			);
	}
}
