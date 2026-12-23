import { wanMediaAddress } from "../../../../shared/media-catalog/toapis-wan26";
import { isRecord } from "../../connection-check";
import { isTaskId, type requestImageJson, type TaskObservation } from "../../image-job";
import { conflictingOutput, recordResultLinks, resultLinkUrl } from "../../result-links";
import { expiry } from "../image";
import { linkEnvelopes, toapisOutput } from "../result-links";
import {
	consistentTaskIdentity,
	heldFormat,
	states,
	task,
	videoBilling,
	videoProgress,
	videoQueryStatus,
} from "../video-task";
import { isSeedancePairModel } from "./seedance-2-pair";

type Primary = { state: "available"; url: string } | { state: "missing" | "invalid" | "held" };
type Pair = readonly [video: Primary, frame: Primary];

type Delivery = {
	readonly pair: Pair | null;
	readonly reserve?: (position: 1 | 2, url: string) => boolean;
};
type PairObservation = TaskObservation & { taskId?: string; progress?: number | null };
export type SeedancePairRead = { model: string; business: string; taskId: string | null };
type Identity = { model: string; business: string | null; taskId: string };

export function validSeedancePairRead({ model, business, taskId }: SeedancePairRead) {
	return (
		typeof model === "string" &&
		isSeedancePairModel(model) &&
		isTaskId(business) &&
		(taskId === null || isTaskId(taskId))
	);
}

// The decoded video and frame are private to the original observation and
// its exact identity. Neither a spread nor the single-video URL carries them.
const deliveries = new WeakMap<TaskObservation, Identity & { delivery: Delivery }>();

export function observedSeedancePair(
	observation: TaskObservation,
	expected: SeedancePairRead & { taskId: string },
) {
	const source = deliveries.get(observation);
	if (
		source &&
		source.business !== null &&
		source.business === expected.business &&
		source.model === expected.model &&
		source.taskId === expected.taskId
	)
		return source.delivery;
}

export function happyWanDelivery(observation: TaskObservation, taskId: string) {
	const source = deliveries.get(observation);
	if (source?.model === "happywan" && source.taskId === taskId) return source.delivery;
}

function readPair(item: Record<string, unknown>, distinct: (url: string) => boolean) {
	function candidate(raw: unknown) {
		const url = resultLinkUrl(raw);
		return url && distinct(url) ? { url, address: wanMediaAddress(new URL(url)) } : null;
	}
	const clip = candidate(item.url);
	const frame = candidate(item.last_frame_url);
	const otherClip = candidate(item.fallback_url);
	const otherFrame = candidate(item.fallback_last_frame_url);
	// Compare the original four addresses together. A withheld primary must
	// never reappear as an alternate after matching the other primary.
	function alternate(link: typeof clip, other: typeof clip) {
		if (
			!link ||
			link.address === other?.address ||
			link.address === clip?.address ||
			link.address === frame?.address
		)
			return;
		return link.url;
	}
	function primary(raw: unknown, link: typeof clip, other: typeof clip): Primary {
		if (raw === undefined) return { state: "missing" };
		if (!link || link.address === other?.address) return { state: "invalid" };
		return { state: "available", url: link.url };
	}
	// Jobs distinguishes an absent URL (null) from a rejected one. Redact
	// the latter to an invalid string before handing over the candidates.
	function forJobs(value: Primary) {
		return value.state === "available" ? value.url : value.state === "missing" ? null : "";
	}
	const video = primary(item.url, clip, frame);
	const jpeg = primary(item.last_frame_url, frame, clip);
	const destinations = new Map<string, number>();
	if (clip) destinations.set(clip.address, 1);
	if (frame) destinations.set(frame.address, 2);
	return {
		video,
		jpeg,
		// Held primaries still own their positions throughout redirect handling.
		reserve(position: 1 | 2, url: string) {
			const address = wanMediaAddress(new URL(url));
			if (!destinations.has(address)) destinations.set(address, position);
			return destinations.get(address) === position;
		},
		files: [
			{
				entry: item,
				url: forJobs(video),
				alternate: alternate(otherClip, otherFrame),
			},
			{
				entry: item,
				url: forJobs(jpeg),
				alternate: alternate(otherFrame, otherClip),
			},
		],
	};
}

// Offline only. ToAPIs tasks/video-status.md 26–30, 337–475 and 561–566
// describe both files, identity, usage, billing and expiry. Require a top-level business ID on
// lookup. After attachment the task ID suffices unless an echo conflicts.
export function decodePair(
	response: Awaited<ReturnType<typeof requestImageJson>>,
	expected: string | SeedancePairRead,
	distinct: (url: string) => boolean,
): PairObservation {
	const limits = videoQueryStatus(response);
	if ("kind" in limits) return limits;
	const {
		model,
		business,
		taskId: requested,
	} = typeof expected === "string"
		? { model: "happywan", business: null, taskId: expected }
		: expected;
	const result = task(response.body, business, model);
	const state = result && states.get(result.status);
	if (
		response.ambiguous ||
		!result ||
		!state ||
		(typeof expected !== "string" && !validSeedancePairRead(expected)) ||
		(requested === null ? result.client_business_id !== business : result.id !== requested) ||
		(state !== "failed" && result.error != null) ||
		!consistentTaskIdentity(result, model, business, { wanMedia: false, checkMetadata: true })
	)
		return { kind: "paused", reason: "unknown-status", ...limits };
	const taskId = result.id;
	const identity = { provider: "toapis", model, taskId } as const;
	const media = result.result;
	const envelopes = linkEnvelopes(result, media, true);
	const expiresAt = expiry(result.expires_at);
	const observation: PairObservation = {
		kind: "observed",
		state,
		...(business !== null && { taskId, progress: videoProgress(result.progress) }),
		billing: videoBilling(
			result.billing,
			business !== null && isRecord(result.usage) ? result.usage.total_tokens : null,
		),
		failureReason: null,
		resultUrl: null,
		expiresAt,
		...limits,
	};
	if (state !== "completed") {
		if (state === "failed") recordResultLinks(observation, identity, envelopes, [], "rejected");
		return observation;
	}
	const data = isRecord(media) && media.type === "video" ? media.data : null;
	const item = Array.isArray(data) && data.length === 1 ? data[0] : null;
	if (
		("expires_at" in result && expiresAt === null) ||
		!isRecord(item) ||
		conflictingOutput(toapisOutput(media, "video")) ||
		conflictingOutput(toapisOutput(item, "video"))
	) {
		deliveries.set(observation, { taskId, model, business, delivery: { pair: null } });
		observation.unsupportedVideoResult = true;
		recordResultLinks(observation, identity, envelopes, [], "rejected");
		return observation;
	}
	const { video, jpeg, files, reserve } = readPair(item, distinct);
	recordResultLinks(observation, identity, envelopes, files, "ordinary");
	const held = heldFormat(item) || heldFormat(result.generation, "output_format");
	deliveries.set(observation, {
		taskId,
		model,
		business,
		delivery: {
			reserve,
			pair: [held && video.state === "available" ? { state: "held" } : video, jpeg],
		},
	});
	return observation;
}
