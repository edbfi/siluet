import { layerOperation } from "../../../../shared/gallery/positioned-layers";
import { isPoyoHappyWan } from "../../../../shared/media-catalog/poyo-happywan";
import { isVideoJob } from "../../../db/image-job-store";
import type { Installation } from "../../../db/installation";
import { availableReviewSignerIn } from "../../../db/review-signature";
import type { CheckFetch } from "../../../providers/connection-check";
import { createPoyoImage } from "../../../providers/poyo/image";
import { readPoyoStatus } from "../../../providers/poyo/status";
import { createPoyoVideo } from "../../../providers/poyo/video";
import { contractReader, contractSetSave } from "../../queue/contract";
import { qualifiedLayers } from "../../queue/contracts/layer-delivery";
import { hasOriginalClaim, isProductionSeedream } from "../../queue/contracts/original-claim";
import { hasLayerBinding } from "../../queue/contracts/original-set-binding";
import { isPoyoInput, protectsPoyoInput, videoInputGuard } from "../../queue/contracts/poyo-input";
import { sharedVersion } from "../../queue/contracts/shared-video-binding";
import { contractPositionedSave } from "../../queue/positioned-contract";
import { isProductionH3, isSharedOriginal } from "../../queue/review-signature";
import { held, type StatusReader } from "./status";

export function poyoJobs(installation: Installation, read: CheckFetch = fetch) {
	const image = createPoyoImage(read);
	const video = createPoyoVideo(read);
	const statusReader: StatusReader =
		({ key, revision }) =>
		async (job, shared) => {
			if (job.provider !== "poyo") return held;
			const { contract, model, task_id } = job;
			const task = task_id ?? "";
			// Tracking authenticated the pinned status route before this read.
			if (isProductionH3(job.id))
				return readPoyoStatus(read, key, task, { kind: "h3-original", model });
			if (isSharedOriginal(job.id)) {
				if (!shared || job.revision !== revision) return held;
				if (sharedVersion(job.binding) === 6) {
					// The trial's own reader handles a task that is still open.
					if (model !== "seedance-1.0-pro" || job.state !== "completed") return held;
					return readPoyoStatus(
						read,
						key,
						task,
						"video",
						{ kind: "seedance-pro-text-original", model, distinctOutput: shared.distinctOutput },
						model,
					);
				}
				if (model !== "happywan" && model !== "happywan-prime") return held;
				return readPoyoStatus(
					read,
					key,
					task,
					"video",
					{ kind: "happywan-original", model, distinctOutput: shared.distinctOutput },
					model,
				);
			}
			if (isProductionSeedream(job.id))
				return readPoyoStatus(read, key, task, { kind: "seedream-original", model });
			if (job.operation === layerOperation || hasLayerBinding(job)) {
				if (job.revision !== revision) return held;
				// Tracking authenticates the claim and live task before invoking this reader.
				if (hasLayerBinding(job))
					return readPoyoStatus(read, key, task, qualifiedLayers().save, undefined, model);
				const layers = contractPositionedSave(contract, job);
				return layers && !isVideoJob(job) ? image.status(key, task, layers) : held;
			}
			const media = isVideoJob(job) ? "video" : "image";
			const reader = contractReader(contract, media, job.provider, job);
			if (protectsPoyoInput(job)) {
				if (media !== "video" || job.revision !== revision) return held;
				// Recognized input jobs can still recover status and billing with
				// the original credential even if their delivery contract is lost.
				if (!isPoyoInput({ ...job, route: "POST /api/generate/submit" })) return held;
				const guard =
					reader === "held"
						? undefined
						: videoInputGuard(job, await installation.use(availableReviewSignerIn));
				return video.status(key, task, {
					kind: "guarded-video",
					model,
					distinctOutput: guard?.distinctOutput,
					submittedFile: guard?.submittedFile,
				});
			}
			if (reader === "held") return held;
			const set = media === "image" ? contractSetSave(contract) : null;
			// Tracking verified the original claim against this job's model before the read.
			if (hasOriginalClaim(job))
				return readPoyoStatus(read, key, task, set ?? media, undefined, model);
			if (media === "video") {
				const strict =
					reader === "c2" ||
					isPoyoHappyWan({
						provider: job.provider,
						model,
						route: "POST /api/generate/submit",
						operation: job.operation ?? undefined,
					});
				return video.status(key, task, strict ? model : undefined);
			}
			return image.status(key, task, set ?? undefined);
		};
	return { image, video, statusReader };
}
