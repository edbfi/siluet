import { poyoHappyWanModels } from "../../../shared/media-catalog/poyo-happywan";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import { validateBody } from "../../../shared/media-catalog/schema";
import { klingReferences } from "../../../shared/video-studio/kling-references";
import { kling30PairTier, validKlingStandardShot } from "../../../shared/video-studio/kling30-pair";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import { type CheckFetch, isRecord } from "../connection-check";
import { isTaskId, type Rejection, requestImageJson, type Submission } from "../image-job";
import { reviewedRules } from "./catalog/rules";
import { videoDispositions } from "./catalog/video/dispositions";
import { klingGenerationMatches } from "./catalog/video/kling4";
import { queueSchemas } from "./queue-schemas";
import {
	clearOfErrors,
	consistentPoyoTask,
	isPoyoErrorEnvelope,
	isPoyoSubmitLimit,
	matchesPoyoIdentity,
	type PoyoMp4,
	readPoyoStatus,
} from "./status";
import { videoQueueRowFor } from "./video-queue";

/** Poyo.ai's submit route, the one address a video submission is sent to. */
export const poyoVideoSubmitUrl = "https://api.poyo.ai/api/generate/submit";

// A definite rejection is an error envelope with one of these business codes and types.
const reasons = new Map<string, Rejection>([
	["400:validation_error", "validation"],
	["400:invalid_request_error", "validation"],
	["400:content_too_long_error", "validation"],
	["400:file_format_error", "validation"],
	["400:content_moderation_error", "filtering"],
	["401:authentication_error", "authorization"],
	["402:insufficient_credits_error", "quota"],
	["403:permission_denied_error", "permission"],
]);
/** The documented `code:error.type` pairs, which diagnostics keeps without free-text inputs. */
export const poyoErrorCodes: readonly string[] = [...reasons.keys()];

// The Poyo video family: one Bearer JSON {model, input} submission per reviewed request.
// https://docs.poyo.ai/api-manual/video-series/h3-max.md
// https://docs.poyo.ai/api-manual/error-codes
export function createPoyoVideo(read: CheckFetch = fetch) {
	return {
		async submit(
			key: string,
			body: PoyoVideoBody,
			referenceKey?: QueueKey,
			issuer?: "h3-max-production-v1" | "shared-single-video-v1",
		): Promise<Submission> {
			if (!isRecord(body.input)) return { kind: "rejected", reason: "validation" };
			if (
				referenceKey ||
				Object.hasOwn(body.input, "kling_elements") ||
				(body.model === "kling-4.0" && Object.hasOwn(body.input, "reference_image_urls"))
			) {
				if (
					!referenceKey ||
					!(klingReferences(referenceKey) || kling30PairTier(referenceKey)) ||
					body.model !== referenceKey.model ||
					Object.keys(body).length !== 2
				)
					return { kind: "rejected", reason: "validation" };
				const row = videoQueueRowFor(referenceKey);
				const schemas = queueSchemas(referenceKey);
				if (
					!row ||
					!schemas ||
					!(kling30PairTier(referenceKey)
						? row.subjects && validKlingStandardShot(body.input, 2, true)
						: klingGenerationMatches(row, schemas)) ||
					validateBody(schemas, body.input, reviewedRules, {
						...referenceKey,
						dispositions: videoDispositions,
					}).length
				)
					return { kind: "rejected", reason: "validation" };
			}
			const strictHappyWan =
				issuer === "shared-single-video-v1" ||
				(body.input.reference_task_type === "extend" &&
					poyoHappyWanModels.some((id) => id === body.model));
			const response = await requestImageJson(read, poyoVideoSubmitUrl, key, {
				checkMembers: strictHappyWan,
				method: "POST",
				body,
			});
			if (strictHappyWan && response.ambiguous) return { kind: "unknown" };
			const value = response.body;
			if (isPoyoSubmitLimit(response.status, value))
				return { kind: "throttled", retryAfter: response.retryAfter };
			if (!isRecord(value)) return { kind: "unknown" };
			if (
				response.ok &&
				value.code === 200 &&
				clearOfErrors(value, strictHappyWan) &&
				isRecord(value.data) &&
				clearOfErrors(value.data, strictHappyWan) &&
				isTaskId(value.data.task_id) &&
				(!strictHappyWan || consistentPoyoTask(value, value.data.task_id, body.model)) &&
				(issuer !== "h3-max-production-v1" ||
					(matchesPoyoIdentity(value, value.data.task_id, body.model) &&
						matchesPoyoIdentity(value.data, value.data.task_id, body.model)))
			)
				return { kind: "accepted", taskId: value.data.task_id };
			if (
				!isPoyoErrorEnvelope(value) ||
				(response.status !== 200 && response.status !== value.code)
			)
				return { kind: "unknown" };
			const reason = reasons.get(`${value.code}:${value.error.type}`);
			// A body with frames could not be read as images (G8c): the frames are at fault, and so are a
			// reference body's references (G8b).
			const start = body.input.start_image_url;
			const media =
				(typeof start === "string" && start.length > 0) ||
				[
					body.input.image_urls,
					body.input.reference_image_urls,
					body.input.reference_video_urls,
				].some((value) => Array.isArray(value) && value.length > 0);
			if (media && value.code === 400 && value.error.type === "file_format_error")
				return { kind: "rejected", reason: "media-input" };
			return reason ? { kind: "rejected", reason } : { kind: "unknown" };
		},
		status: (key: string, taskId: string, mp4Model?: PoyoMp4) =>
			readPoyoStatus(read, key, taskId, "video", mp4Model),
	};
}
