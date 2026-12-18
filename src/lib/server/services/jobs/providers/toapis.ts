import { layerOperation } from "../../../../shared/gallery/positioned-layers";
import { imageCountFor } from "../../../../shared/media-catalog/image-counts";
import {
	isKlingNegativePrompt,
	klingFrameRoute,
} from "../../../../shared/media-catalog/legacy-kling-frames";
import { seedanceOperation } from "../../../../shared/media-catalog/registry";
import { toapisOrigin } from "../../../../shared/providers/toapis-origin";
import { isVideoJob } from "../../../db/image-job-store";
import type { Installation } from "../../../db/installation";
import { availableReviewSignerIn } from "../../../db/review-signature";
import type { CheckFetch } from "../../../providers/connection-check";
import { createToapisImage } from "../../../providers/toapis/image";
import { createToapisVideo } from "../../../providers/toapis/video";
import { contractReader, contractRecovery, contractSetSave } from "../../queue/contract";
import { distinctFrameOutput } from "../../queue/contracts/frame-input";
import { wanDelivery, wanStatusOnly, wanStatusProfile } from "../../queue/contracts/wan-input";
import { isSharedOriginal } from "../../queue/review-signature";
import { held, type StatusReader } from "./status";

export function toapisJobs(installation: Installation, read?: CheckFetch) {
	const image = createToapisImage(read);
	const video = createToapisVideo(read);
	const statusReader: StatusReader = ({ key, origin, revision }) => {
		if (!origin) return null;
		const auth = { key, origin };
		return async (job, shared) => {
			if (job.provider !== "toapis" || job.operation === layerOperation) return held;
			const { contract, model, task_id, business_id: business } = job;
			// Tracking authenticated the issued envelope, job and acknowledged task.
			if (isSharedOriginal(job.id)) {
				if (
					!shared ||
					origin !== toapisOrigin ||
					revision !== job.revision ||
					business !== null ||
					!task_id
				)
					return held;
				return video.status(auth, null, task_id, model, {
					strictMp4: "happywan-original",
					distinctOutput: shared.distinctOutput,
				});
			}
			const media = isVideoJob(job) ? "video" : "image";
			const reader = contractReader(contract, media, job.provider, job);
			const statusOnly = reader !== "current" && wanStatusOnly(job);
			if (statusOnly) {
				// The separate read contract only permits tracking the acknowledged task.
				if (revision !== job.revision) return held;
				return video.status(auth, null, task_id, model, {
					strictMp4: statusOnly === "media" ? "single-clip-frame" : undefined,
					withholdOutput: true,
				});
			}
			if (reader === "held") return held;
			if (media === "image") {
				const set = contractSetSave(contract);
				return image.status(
					auth,
					task_id ?? "",
					set ? { count: set.count, indexed: imageCountFor(job)?.order === "position" } : undefined,
					model === "muse-image" ? model : undefined,
				);
			}
			// Without a business ID only acknowledged, explicitly uncorrelated jobs can resume.
			const recovery = reader === "current" ? contractRecovery(contract) : null;
			if (
				(business === null && recovery?.mode !== "uncorrelated") ||
				(reader === "shipped" && model !== seedanceOperation.key.model)
			)
				return held;
			const signer =
				recovery?.frameInput || model === "wan2.6"
					? await installation.use(availableReviewSignerIn)
					: undefined;
			const wan = wanDelivery(job, signer);
			const withholdOutput = wan !== undefined && !wan.distinctOutput;
			// A damaged delivery contract can misstate audio presence in either direction.
			const profile = withholdOutput ? wanStatusProfile(job) : undefined;
			return video.status(auth, business, task_id, model, {
				container: recovery?.containerChecked ?? false,
				requireUniqueLookup: isKlingNegativePrompt({
					provider: job.provider,
					model,
					route: klingFrameRoute,
					operation: job.operation ?? undefined,
				}),
				flashEdit: recovery?.flashEdit ?? false,
				strictMp4:
					profile === "media"
						? "single-clip-frame"
						: profile === "text"
							? undefined
							: recovery?.strictMp4,
				withholdOutput,
				distinctOutput: wan
					? wan.distinctOutput
					: recovery?.frameInput
						? distinctFrameOutput(
								signer,
								job.id,
								recovery.frameInput.key,
								recovery.frameInput.proof,
								recovery.frameInput.references,
							)
						: undefined,
			});
		};
	};
	return { image, video, statusReader };
}
