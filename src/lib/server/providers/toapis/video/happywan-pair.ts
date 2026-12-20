import { wanMediaAddress } from "../../../../shared/media-catalog/toapis-wan26";
import { isRecord } from "../../connection-check";
import type { requestImageJson, TaskObservation } from "../../image-job";
import { conflictingOutput, recordResultLinks, resultLinkUrl } from "../../result-links";
import { expiry } from "../image";

import { linkEnvelopes, toapisOutput } from "../result-links";
import {
	consistentTaskIdentity,
	heldFormat,
	states,
	task,
	videoBilling,
	videoQueryStatus,
} from "../video-task";

type Primary = { state: "available"; url: string } | { state: "missing" | "invalid" | "held" };
type Pair = readonly [video: Primary, frame: Primary];

// Like Jobs links, these private Save candidates belong only to the original
// observation. Neither a spread nor the single-video resultUrl can carry them.
const deliveries = new WeakMap<
	TaskObservation,
	{ taskId: string; pair: Pair | null; destinations?: Map<string, number> }
>();

// Reserve destinations only within this authenticated response. A held
// primary keeps its position without giving the writer access to its URL.
export function pairDestinations(observation: TaskObservation, taskId: string) {
	const delivery = deliveries.get(observation);
	const owners = delivery?.taskId === taskId && delivery.destinations;
	if (!owners) return;
	return (position: 1 | 2, url: string) => {
		const address = wanMediaAddress(new URL(url));
		if (!owners.has(address)) owners.set(address, position);
		return owners.get(address) === position;
	};
}

// Rejected completions can establish an empty first link window. Even
// those must come from the pair decoder and match the acknowledged task.
export function pairCompletion(observation: TaskObservation, taskId: string) {
	return deliveries.get(observation)?.taskId === taskId;
}

export function observedHappyWanPair(observation: TaskObservation, taskId: string) {
	const delivery = deliveries.get(observation);
	return delivery?.taskId === taskId ? delivery.pair : null;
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
		destinations,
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

// Offline qualification only. No transport and no inference from the presence
// of a frame field on a normal HappyWan reply. See SPEC-happywan-last-frame.
export function decodeHappyWanPair(
	response: Awaited<ReturnType<typeof requestImageJson>>,
	taskId: string,
	distinct: (url: string) => boolean,
): TaskObservation {
	const limits = videoQueryStatus(response);
	if ("kind" in limits) return limits;
	const result = task(response.body, null, "happywan");
	const state = result && states.get(result.status);
	if (
		response.ambiguous ||
		!result ||
		!state ||
		result.id !== taskId ||
		(state !== "failed" && result.error != null) ||
		!consistentTaskIdentity(result, "happywan", null, { wanMedia: false, checkMetadata: true })
	)
		return { kind: "paused", reason: "unknown-status", ...limits };
	const identity = { provider: "toapis", model: "happywan", taskId } as const;
	const media = result.result;
	const envelopes = linkEnvelopes(result, media, true);
	const expiresAt = expiry(result.expires_at);
	const observation: TaskObservation = {
		kind: "observed",
		state,
		billing: videoBilling(result.billing),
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
		deliveries.set(observation, { taskId, pair: null });
		observation.unsupportedVideoResult = true;
		recordResultLinks(observation, identity, envelopes, [], "rejected");
		return observation;
	}
	const { video, jpeg, files, destinations } = readPair(item, distinct);
	recordResultLinks(observation, identity, envelopes, files, "ordinary");
	const held = heldFormat(item) || heldFormat(result.generation, "output_format");
	deliveries.set(observation, {
		taskId,
		destinations,
		pair: [held && video.state === "available" ? { state: "held" } : video, jpeg],
	});
	return observation;
}
