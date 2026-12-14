import { layerOperation } from "../../../../shared/gallery/positioned-layers";
import { isVideoJob } from "../../../db/image-job-store";
import type { CheckFetch } from "../../../providers/connection-check";
import { createPoyoImage } from "../../../providers/poyo/image";
import { createPoyoVideo } from "../../../providers/poyo/video";
import { contractReader, contractSetSave } from "../../queue/contract";
import { contractPositionedSave } from "../../queue/positioned-contract";
import { held, type StatusReader } from "./status";

export function poyoJobs(read?: CheckFetch) {
	const image = createPoyoImage(read);
	const video = createPoyoVideo(read);
	const statusReader: StatusReader =
		({ key }) =>
		async (job) => {
			if (job.provider !== "poyo") return held;
			const { contract, model, task_id } = job;
			const task = task_id ?? "";
			if (job.operation === layerOperation) {
				const layers = contractPositionedSave(contract, job);
				return layers && !isVideoJob(job) ? image.status(key, task, layers) : held;
			}
			const media = isVideoJob(job) ? "video" : "image";
			const reader = contractReader(contract, media, job.provider, job);
			if (reader === "held") return held;
			if (media === "video") return video.status(key, task, reader === "c2" ? model : undefined);
			const set = contractSetSave(contract);
			return image.status(key, task, set ? { kind: set.kind, count: set.count } : undefined);
		};
	return { image, video, statusReader };
}
