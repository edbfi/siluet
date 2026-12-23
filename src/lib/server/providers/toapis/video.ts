import { isExtModel } from "#lib/shared/media-catalog/seedance-ext.ts";
import { isKling4Model } from "#lib/shared/media-catalog/toapis-kling4.ts";
import { isGeminiOmniModel } from "../../../shared/media-catalog/gemini-omni";
import { isHailuoModel } from "../../../shared/media-catalog/hailuo";
import { flashEditOperation, seedanceOperation } from "../../../shared/media-catalog/registry";
import { isSeedance2FrameModel } from "../../../shared/media-catalog/seedance-2-frames";
import { klingNegative } from "../../../shared/media-catalog/toapis/video/legacy-kling-frames";
import { isViduModel } from "../../../shared/media-catalog/vidu-frames";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import {
	hasExtFiles,
	validExtBody,
	validExtMixedBody,
} from "../../../shared/video-studio/ext-body";
import { type CheckFetch, isRecord } from "../connection-check";
import {
	imageResultUrl,
	isTaskId,
	requestImageJson,
	type Submission,
	type TaskObservation,
} from "../image-job";
import {
	conflictingOutput,
	conflictingResult,
	recordResultLinks,
	resultLinkUrl,
} from "../result-links";
import { expiry, type ToapisJobCredential } from "./image";
import { submitThrottled } from "./rate-limits";
import { linkEnvelopes, toapisOutput } from "./result-links";
import { decodeHappyWanPair } from "./video/happywan-pair";
import { decodePair, type SeedancePairRead, validSeedancePairRead } from "./video/pair-result";
import { fixedSeedancePair, isSeedancePairModel } from "./video/seedance-2-pair";
import { isViduFrameBody } from "./video/vidu-frames";

import {
	consistentTaskIdentity,
	happyWan,
	heldFormat,
	type SubmitObject,
	states,
	task,
	taskObject,
	videoBilling,
	videoProgress,
	videoQueryStatus,
} from "./video-task";

export type { SubmitObject } from "./video-task";

const path = "/v1/videos/generations";
export const toapisVideoSubmitUrl = `${toapisOrigin}${path}` as const;
/** Reviewed JSON fields for the unified video route. The adapter supplies the correlation ID. */
export type ToapisVideoBody = Readonly<Record<string, unknown>> & {
	readonly model: string;
	readonly client_business_id?: never;
};

type Observation = TaskObservation & {
	taskId?: string;
	progress?: number | null;
	fallback?: string | null;
	distinctOutput?: (url: string) => boolean;
	usage?: { inputSeconds?: number; outputSeconds?: number };
};
const taskIdentifiers = ["id", "task_id"] as const;
const acknowledgementFields = [
	...taskIdentifiers,
	"client_business_id",
	"model",
	"model_id",
	"object",
	"success",
	"status",
	"error",
];
const statusFields = [...acknowledgementFields, "billing", "result", "expires_at"];
const lookupFields = [...statusFields, "progress"];
const withheldTask = { kind: "unknown", reason: "private-task-id" } as const;

// JSON.parse already validated the token. Move the point on the original digits:
// even a parsed safe integer can be a rounded fraction.
function decimalForEchoCheck(token: string) {
	const sign = token.startsWith("-") ? "-" : "";
	const [coefficient, exponent = "0"] = token.slice(sign.length).split(/[eE]/);
	const [whole, fraction = ""] = coefficient.split(".");
	const digits = (whole + fraction).replace(/^0+/, "");
	if (!digits) return `${sign}0`;
	const point = digits.length - fraction.length + Number(exponent);
	let end = digits.length;
	while (digits[end - 1] === "0") end--;
	const significant = digits.slice(0, end);
	// Preserve every significant digit. A longer zero run cannot add a match
	// beyond the longest submitted field, even for an unbounded exponent.
	const zeros = (count: number) => "0".repeat(Math.min(count, klingNegative.maxLength));
	if (point >= end) return sign + significant + zeros(point - end);
	if (point <= 0) return `${sign}0.${zeros(-point)}${significant}`;
	return `${sign}${significant.slice(0, point)}.${significant.slice(point)}`;
}

type TaskEcho = (candidate: string, expandedDecimal?: boolean) => boolean;
function numericTaskEcho(token: string, privateTaskId: TaskEcho) {
	if (privateTaskId(token)) return true;
	const decimal = decimalForEchoCheck(token);
	return (
		(decimal !== token && privateTaskId(decimal, true)) ||
		(decimal === "-0" && privateTaskId("0", true))
	);
}

function frameOutput(
	item: Record<string, unknown>,
	distinct: ((url: unknown) => boolean) | undefined,
	extReference: boolean,
): Record<string, unknown> | null {
	if (!distinct?.(item.url)) return null;
	if (item.fallback_url == null || distinct(item.fallback_url)) return item;
	// Ext also drops unusable alternates. Other frame contracts drop only confirmed input echoes.
	if (!extReference && (typeof item.fallback_url !== "string" || !URL.canParse(item.fallback_url)))
		return null;
	return { ...item, fallback_url: undefined };
}

// A returned input cannot identify a clip or authorize its alternate.
// A missing primary can still leave a distinct alternate for Jobs.
function sharedOutput(item: Record<string, unknown>, distinct?: (url: unknown) => boolean) {
	if (!distinct) return null;
	const echoed = (url: unknown) => typeof url === "string" && URL.canParse(url) && !distinct(url);
	if (echoed(item.url)) return null;
	return echoed(item.fallback_url) ? { ...item, fallback_url: undefined } : item;
}

// tasks/video-status.md 451–452. Omitted usage is not evidence of settlement.
function happyWanUsage(value: unknown) {
	if (!isRecord(value)) return {};
	const input = value.input_seconds,
		output = value.output_seconds;
	const seconds = (n: unknown): n is number =>
		typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
	if (!seconds(input) && !seconds(output)) return {};
	return {
		usage: {
			...(seconds(input) && { inputSeconds: input }),
			...(seconds(output) && { outputSeconds: output }),
		},
	};
}

// A recognizable video item can lack a usable primary. An empty object,
// unrelated metadata or a malformed link field cannot establish that case.
function malformedFrameItem(item: Record<string, unknown>, primary: string | null) {
	return (
		(item.url == null && item.fallback_url == null && item.format == null) ||
		(item.url != null && typeof item.url !== "string") ||
		// Ignore an unusable backup link beside a valid primary. Without the
		// primary, a malformed backup cannot establish a retryable video item.
		(item.fallback_url != null &&
			(typeof item.fallback_url !== "string" || (!primary && !imageResultUrl(item.fallback_url))))
	);
}
function refusal(status: number, value: unknown, media: boolean): Submission {
	if (
		!isRecord(value) ||
		!isRecord(value.error) ||
		Object.keys(value).some((k) => !["error", "success", "request_id"].includes(k)) ||
		Object.keys(value.error).some((k) => !["code", "type", "message", "param"].includes(k)) ||
		[value.error.message, value.error.param, value.request_id].some(
			(field) => field != null && typeof field !== "string",
		) ||
		("success" in value && value.success !== false)
	)
		return { kind: "unknown" };
	const { code, type } = value.error;
	if (
		status === 400 &&
		(type === undefined ||
			type === "toapis_error" ||
			type === "invalid_request_error" ||
			type === code)
	) {
		// Only a request with media can establish a task-free media refusal.
		if (media && code === "invalid_private_assets")
			return { kind: "rejected", reason: "media-input" };
		if (code === "invalid_request" || code === "unsupported_value")
			return { kind: "rejected", reason: "validation" };
		if (code === "content_policy_violation") return { kind: "rejected", reason: "filtering" };
	}
	const authCodes: unknown[] = [
		undefined,
		null,
		"",
		"access_denied",
		"authentication_error",
		status,
	];
	if (
		(status === 401 || status === 403) &&
		authCodes.includes(code) &&
		(type === "authentication_error" ||
			type === "access_denied" ||
			((type === undefined || type === "toapis_error") &&
				(code === "access_denied" || code === "authentication_error")))
	)
		return { kind: "rejected", reason: "authorization" };
	return { kind: "unknown" };
}
// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation
// https://docs.toapis.com/docs/en/api-reference/tasks/video-status
export function createToapisVideo(read: CheckFetch = fetch) {
	return videoTransport(read, false);
}

// The offline fixture receives the serialized request body only. It cannot
// select the studio transport or receive the credential in a request header.
export function submitOfflineHappyWanPair(
	body: ToapisVideoBody,
	respond: (body: unknown) => Response | Promise<Response>,
) {
	if (
		body.model !== "happywan" ||
		body.return_last_frame !== true ||
		body.reference_task_type !== "auto" ||
		body.output_format !== "mp4" ||
		body.disable_nsfw !== false ||
		"client_business_id" in body
	)
		return Promise.resolve({ kind: "rejected", reason: "validation" } as const);
	const reply = offlineTransport(null, (init) => respond(JSON.parse(String(init.body))));
	return videoTransport(reply, true).submit("fixture", body, null);
}

/** Only the fixture receives these serialized bytes. The adapter supplies the correlation ID. */
export function submitOfflineSeedancePair(
	body: ToapisVideoBody,
	business: string,
	respond: (body: string) => Response | Promise<Response>,
) {
	if (
		!isSeedancePairModel(body.model) ||
		!fixedSeedancePair(body) ||
		body.return_last_frame !== true ||
		body.disable_nsfw !== false ||
		"client_business_id" in body ||
		!business
	)
		return Promise.resolve({ kind: "rejected", reason: "validation" } as const);
	const reply = offlineTransport(null, (init) => respond(String(init.body)));
	return videoTransport(reply, true).submit("fixture", body, business);
}

function offlineTransport(
	taskId: string | null,
	respond: (init: RequestInit) => Response | Promise<Response>,
): CheckFetch {
	const submit = taskId === null;
	const expected = submit ? toapisVideoSubmitUrl : `${toapisVideoSubmitUrl}/${taskId}`;
	return async (url, init) => {
		const { signal, method, body } = init;
		const headers = new Headers(init.headers);
		if (
			url !== expected ||
			headers.get("Authorization") !== "Bearer fixture" ||
			headers.get("Accept") !== "application/json" ||
			(submit
				? method !== "POST" ||
					headers.get("Content-Type") !== "application/json" ||
					typeof body !== "string"
				: method !== "GET" || headers.has("Content-Type") || body != null || !isTaskId(taskId))
		)
			throw Error("Unexpected offline pair request");
		if (!signal) throw Error("Missing request timeout");
		signal.throwIfAborted();
		const aborted = Promise.withResolvers<never>();
		const stop = () => aborted.reject(signal.reason);
		signal.addEventListener("abort", stop, { once: true });
		try {
			const result = await Promise.race([aborted.promise, (async () => respond(init))()]);
			if (!result.body) return result;
			// A mock response stream does not inherit fetch's request timeout.
			return new Response(result.body.pipeThrough(new TransformStream(), { signal }), result);
		} finally {
			signal.removeEventListener("abort", stop);
		}
	};
}

// Only the acknowledged task ID reaches the injected responder. Preserve
// the decoder’s private candidates through the status transaction.
export async function readOfflineHappyWanPair(
	taskId: string,
	respond: (taskId: string) => Response | Promise<Response>,
): Promise<TaskObservation> {
	const reply = await requestImageJson(
		offlineTransport(taskId, () => respond(taskId)),
		`${toapisVideoSubmitUrl}/${encodeURIComponent(taskId)}`,
		"fixture",
	);
	return decodeHappyWanPair(reply, taskId, () => true);
}

// Seedance Fast and Mini text only. The caller verifies the issued claim
// and original credential before asking the fixture to perform a bounded GET.
export async function readOfflineSeedancePair(
	{ model, business, taskId }: SeedancePairRead,
	respond: (id: string) => Response | Promise<Response>,
) {
	const expected = { model, business, taskId };
	if (!validSeedancePairRead(expected))
		return { kind: "paused", reason: "unknown-status", retryAfter: null } as const;
	const id = taskId ?? business;
	const reply = await requestImageJson(
		offlineTransport(id, () => respond(id)),
		`${toapisVideoSubmitUrl}/${encodeURIComponent(id)}`,
		"fixture",
	);
	return decodePair(reply, expected, () => true);
}

function videoTransport(read: CheckFetch, pair: boolean) {
	return {
		/**
		 * One POST. A row with business-ID recovery sends Siluet's ID; an uncorrelated row (decision
		 * 2) sends none and accepts the submit objects its page documents.
		 */
		async submit(
			key: string,
			body: ToapisVideoBody,
			business: string | null,
			objects: readonly SubmitObject[] = taskObject,
			statuses?: readonly string[],
			privateTaskId?: TaskEcho,
			issuer?: "shared-single-video-v1",
		): Promise<Submission> {
			const payload = business === null ? body : { ...body, client_business_id: business };
			// Single-video issuance never authorizes a second file.
			if (
				!pair &&
				(happyWan(body.model) || isSeedancePairModel(body.model)) &&
				"return_last_frame" in body &&
				body.return_last_frame !== false
			)
				return { kind: "rejected", reason: "validation" };
			const happyExtension = happyWan(body.model) && body.reference_task_type === "extend";
			if (issuer && (!happyWan(body.model) || business !== null || privateTaskId))
				return { kind: "rejected", reason: "validation" };
			if (happyExtension && business !== null) return { kind: "rejected", reason: "validation" };
			const extFiles = isExtModel(body.model) && hasExtFiles(body);
			const extReference = extFiles || (isExtModel(body.model) && "reference_images" in body);
			if (
				extReference &&
				(!business || !(extFiles ? validExtMixedBody(body) : validExtBody(body, body.model)))
			)
				return { kind: "rejected", reason: "validation" };
			const klingReference = isKling4Model(body.model) && "image_urls" in body;
			const grokReference =
				body.model === "grok-video-1.5" &&
				body.video_generation_mode === "reference_images_to_video";
			const grokFrame =
				body.model === "grok-video-1.5" &&
				body.video_generation_mode === "first_frame_image_to_video";
			const geminiFrame = isGeminiOmniModel(body.model) && "image_urls" in body;
			const horseFrame = body.model === "happyhorse-1.1" && body.action === "image-to-video";
			const wanMedia =
				body.model === "wan2.6" &&
				("image_urls" in body ||
					(isRecord(body.metadata) && typeof body.metadata.audio_url === "string"));
			const omniMedia =
				body.model === "kling-v3-omni" &&
				isRecord(body.metadata) &&
				Array.isArray(body.metadata.image_list);
			const hailuoFrame = isHailuoModel(body.model) && "image_urls" in body;
			const checkIdentity =
				pair ||
				!!issuer ||
				wanMedia ||
				omniMedia ||
				klingReference ||
				(body.model === "kling-4.0-flash" && "image_with_roles" in body) ||
				horseFrame ||
				happyExtension ||
				extReference ||
				grokFrame ||
				grokReference ||
				geminiFrame ||
				hailuoFrame ||
				isSeedance2FrameModel(body.model) ||
				(body.model === "seedance-2-5-flash" &&
					body.video_operation === "generate" &&
					"image_with_roles" in body) ||
				(body.video_operation === "extend" &&
					(body.model === "seedance-2-5" || body.model === "seedance-2-5-flash"));
			const numberTokens: string[] = [];
			const response = await requestImageJson(read, toapisVideoSubmitUrl, key, {
				checkMembers: privateTaskId ? { names: taskIdentifiers, numberTokens } : checkIdentity,
				method: "POST",
				body: payload,
			});
			// Inspect both candidates before accepting, refusing or discarding the envelope.
			// A repeated identifier hides its earlier value from JSON.parse.
			if (privateTaskId && isRecord(response.body)) {
				if (
					taskIdentifiers.some((name) => response.ambiguousFields?.has(name)) ||
					numberTokens.some((token) => numericTaskEcho(token, privateTaskId))
				)
					return withheldTask;
				for (const name of taskIdentifiers) {
					const value = response.body[name];
					if (typeof value === "string" && privateTaskId(value)) return withheldTask;
				}
				if (
					(!response.ok && response.ambiguous) ||
					acknowledgementFields.some((name) => response.ambiguousFields?.has(name))
				)
					return { kind: "unknown" };
			}
			// Even a refusal can hide a task behind a repeated JSON member.
			if (checkIdentity && response.ambiguous) return { kind: "unknown" };
			const result = task(
				response.body,
				business,
				payload.model,
				happyExtension || extReference || klingReference ? taskObject : objects,
			);
			// Rule 3: a `task_id` beside `id` names the same task, here and on every status read.
			// Rows with status criteria also reject an unlisted status or any `error` member.
			if (response.ok)
				return result &&
					result.error == null &&
					(!happyExtension || states.has(result.status)) &&
					(!wanMedia || states.has(result.status)) &&
					(!checkIdentity ||
						consistentTaskIdentity(result, body.model, business, {
							wanMedia,
							acknowledgement: true,
							checkMetadata: pair,
						})) &&
					(!("task_id" in result) || result.task_id === result.id) &&
					(!statuses ||
						(!("error" in result) &&
							(!("status" in result) || statuses.includes(result.status as string))))
					? { kind: "accepted", taskId: result.id }
					: { kind: "unknown" };
			if (submitThrottled(response.status, response.category, response.body))
				return { kind: "throttled", retryAfter: response.retryAfter };
			return refusal(
				response.status,
				response.body,
				isViduModel(body.model)
					? business === null && isViduFrameBody(body)
					: body.model === "magi-2"
						? body.video_generation_mode === "first_frame_image_to_video" && "image_urls" in body
						: klingReference ||
							extReference ||
							omniMedia ||
							"image_with_roles" in body ||
							"video_with_roles" in body ||
							(hailuoFrame &&
								business === null &&
								Array.isArray(body.image_urls) &&
								body.image_urls.length === 1) ||
							(body.model === "muse-video" && "image_urls" in body) ||
							(grokReference &&
								business === null &&
								Array.isArray(body.reference_images) &&
								body.reference_images.length > 0) ||
							(grokFrame && business === null && typeof body.image === "string") ||
							(wanMedia && business === null) ||
							((horseFrame || geminiFrame) &&
								business === null &&
								Array.isArray(body.image_urls) &&
								body.image_urls.length === 1) ||
							(happyWan(body.model) &&
								business === null &&
								body.reference_task_type === "reference" &&
								Array.isArray(body.reference_images) &&
								body.reference_images.length > 0) ||
							(body.model === "happyhorse-1.1" &&
								body.action === "reference-to-video" &&
								Array.isArray(body.reference_images) &&
								body.reference_images.length > 0),
			);
		},
		/**
		 * One read by the acknowledged task ID, or by the business ID before one is known. A row whose
		 * container a paid check settled holds a completed item whose `format` is not MP4.
		 */
		async status(
			{ key, origin }: ToapisJobCredential,
			business: string | null,
			taskId: string | null,
			expectedModel: string = seedanceOperation.key.model,
			{
				container = false,
				requireUniqueLookup = false,
				flashEdit = false,
				withholdOutput = false,
				strictMp4,
				distinctOutput,
				submittedFile,
			}: {
				container?: boolean;
				requireUniqueLookup?: boolean;
				flashEdit?: boolean;
				withholdOutput?: boolean;
				distinctOutput?: (url: unknown) => boolean;
				/** Names a returned clip or sound, so Jobs can explain why nothing was saved. */
				submittedFile?: (url: unknown) => boolean;
				strictMp4?:
					| "primary"
					| "allow-fallback"
					| "retry-missing-primary"
					| "single-clip-frame"
					| "seedance-frame"
					| "seedance-text"
					| "strict-frame"
					| "seedance-extension"
					| "happywan-extension"
					| "happywan-original";
			} = {},
		): Promise<Observation> {
			const happyExtension = strictMp4 === "happywan-extension";
			const sharedOriginal = strictMp4 === "happywan-original";
			const strictHappyWan = happyExtension || sharedOriginal;
			if (strictHappyWan && (!happyWan(expectedModel) || business !== null || !isTaskId(taskId)))
				return { kind: "paused", reason: "unknown-status", retryAfter: null };
			const extension = strictMp4 === "seedance-extension";
			if (
				extension &&
				(!distinctOutput ||
					!business ||
					(expectedModel !== "seedance-2-5" && expectedModel !== "seedance-2-5-flash"))
			)
				return { kind: "paused", reason: "held-contract", retryAfter: null };
			const id = taskId ?? business;
			if (id === null) return { kind: "paused", reason: "unknown-status", retryAfter: null };
			const response = await requestImageJson(
				read,
				`${origin}${path}/${encodeURIComponent(id)}`,
				key,
			);
			const limits = videoQueryStatus(response);
			if ("kind" in limits) return limits;
			const result = task(response.body, business, expectedModel);
			const state = result && states.get(result.status);
			const extReference = strictMp4 === "single-clip-frame" && isExtModel(expectedModel);
			const wanMedia = strictMp4 === "single-clip-frame" && expectedModel === "wan2.6";
			if (
				!result ||
				!state ||
				(taskId === null &&
					requireUniqueLookup &&
					!extReference && // Ext checks the retained envelopes and duplicate locations below.
					(lookupFields.some((field) => response.ambiguousFields?.has(field)) ||
						!consistentTaskIdentity(result, expectedModel, business, { wanMedia: false }))) ||
				(taskId ? result.id !== taskId : result.client_business_id !== business) ||
				("task_id" in result && result.task_id !== result.id) ||
				(state !== "failed" && result.error != null)
			)
				return { kind: "paused", reason: "unknown-status", ...limits };
			const media = result.result;
			const strictEdit = flashEdit && expectedModel === flashEditOperation.key.model;
			const seedanceText = strictMp4 === "seedance-text" && isSeedance2FrameModel(expectedModel);
			const seedanceFrame =
				strictMp4 === "seedance-frame" &&
				(expectedModel === flashEditOperation.key.model || isSeedance2FrameModel(expectedModel));
			const guarded =
				strictMp4 === "single-clip-frame" &&
				(extReference ||
					isGeminiOmniModel(expectedModel) ||
					expectedModel === "grok-video-1.5" ||
					expectedModel === "wan2.6" ||
					expectedModel === "kling-v3-omni" ||
					isKling4Model(expectedModel));
			const hailuoFrame = strictMp4 === "allow-fallback" && isHailuoModel(expectedModel);
			const singleClipFrame =
				guarded ||
				hailuoFrame ||
				(strictMp4 === "single-clip-frame" && expectedModel === "happyhorse-1.1");
			const completed = state === "completed";
			// Wan 2.6 with an image or reference audio discards non-video items before checking identity.
			// The task and result envelopes can still establish the charge.
			const discardNonVideo = wanMedia && (!isRecord(media) || media.type !== "video");
			const strictIdentity = singleClipFrame || seedanceFrame || extension || strictHappyWan;
			const singleClipEnvelopes =
				!strictIdentity || (singleClipFrame && completed)
					? linkEnvelopes(result, media, !discardNonVideo)
					: undefined;

			const discardedItems =
				(singleClipFrame || !strictIdentity) &&
				completed &&
				isRecord(media) &&
				Array.isArray(media.data) &&
				(discardNonVideo || media.data.length > 1);
			// Ignore duplicate result fields only if all are inside the discarded array.
			// Seedance text handles usage separately. A repeated token count loses only the count.
			const pathOfDuplicates = seedanceText
				? response.ambiguousFields?.get("result")
				: response.ambiguousArray;
			const discardedDuplicates =
				discardedItems &&
				pathOfDuplicates?.length === 2 &&
				pathOfDuplicates[0] === "result" &&
				pathOfDuplicates[1] === "data";
			const ambiguousStatus = strictIdentity
				? response.ambiguous && !discardedDuplicates
				: statusFields.some(
						(field) =>
							(field !== "result" || !discardedDuplicates) && response.ambiguousFields?.has(field),
					) ||
					(seedanceText && response.ambiguousFields?.has("generation"));
			if (
				ambiguousStatus ||
				!consistentTaskIdentity(result, expectedModel, business, {
					wanMedia,
					ignoreBusiness: !strictIdentity && business === null,
					singleClipEnvelopes,
				})
			)
				return { kind: "paused", reason: "unknown-status", ...limits };
			// Check the raw count before inspecting even the first item.
			const data = isRecord(media) ? media.data : undefined;
			const soleItem =
				!discardNonVideo && Array.isArray(data) && data.length === 1 && isRecord(data[0])
					? data[0]
					: null;
			const candidate =
				!withholdOutput && completed && isRecord(media) && media.type === "video" ? soleItem : null;
			// Exclude echoes before either Jobs link extraction or Gallery delivery.
			// Elsewhere only a job that signed its clips or sounds can name one. Its reader stays the same.
			const signedMedia = !guarded && !!submittedFile;
			const item =
				(strictHappyWan || extension || signedMedia) && candidate
					? sharedOutput(candidate, distinctOutput)
					: guarded && candidate
						? frameOutput(candidate, distinctOutput, extReference)
						: candidate;
			const output = item ? toapisOutput(item, "video") : undefined;
			const checkFrameOutput = seedanceFrame || seedanceText || singleClipFrame;
			const readUrl = strictHappyWan || checkFrameOutput ? resultLinkUrl : imageResultUrl;
			const resultUrl = item && readUrl(item.url);
			const unsupportedShape =
				completed &&
				(withholdOutput || strictEdit || strictMp4
					? !item ||
						heldFormat(item) ||
						// tasks/video-status.md:438 also reports the generated container.
						((checkFrameOutput || sharedOriginal) &&
							heldFormat(result.generation, "output_format")) ||
						(strictMp4 === "strict-frame"
							? malformedFrameItem(item, resultUrl)
							: !resultUrl && strictMp4 !== "retry-missing-primary")
					: container && heldFormat(soleItem));
			// Only a typed video can supply a clip. Check its role and outcome before Save.
			// A malformed result cannot establish an empty delivery or a new link deadline.
			// Shared originals keep strict identity checks even on discarded clips.
			const ordinaryOutput = !strictIdentity || sharedOriginal || extReference;
			// Ext references authorize just the clip. Even a usable primary cannot
			// identify the agreed delivery when either envelope offers another file.
			const extraFrame =
				extReference &&
				[media, soleItem].some(
					(field) =>
						isRecord(field) && ("last_frame_url" in field || "fallback_last_frame_url" in field),
				);
			const expiresAt = expiry(result.expires_at);
			const invalidExpiry = sharedOriginal && "expires_at" in result && expiresAt === null;
			const rejectedOutput =
				completed &&
				(!ordinaryOutput
					? (output !== undefined && conflictingOutput(output)) ||
						(isRecord(media) && conflictingResult(media))
					: extraFrame ||
						invalidExpiry ||
						(media != null && conflictingOutput(toapisOutput(media, "video"))) ||
						(data != null && (!Array.isArray(data) || (data.length > 0 && !item))) ||
						(soleItem !== null && conflictingOutput(toapisOutput(soleItem, "video"))));
			// A filtered extension can still supply an independent primary. Otherwise
			// the receipt echo settles billing only, preserving earlier Jobs links.
			const rejectedEcho =
				(extension || happyExtension) &&
				candidate !== item &&
				(rejectedOutput || !resultLinkUrl(resultUrl));
			const unsupportedVideoResult = unsupportedShape || rejectedOutput || rejectedEcho;
			const returnedInput =
				(guarded || signedMedia) && !!candidate && !!submittedFile?.(candidate.url);
			const tokens =
				(extReference || strictEdit || extension || seedanceFrame || seedanceText) &&
				!response.ambiguousFields?.has("usage") &&
				isRecord(result.usage)
					? result.usage.total_tokens
					: null;
			const observation: Observation = {
				kind: "observed",
				taskId: result.id,
				...(happyExtension && happyWanUsage(result.usage)),
				...(unsupportedVideoResult && { unsupportedVideoResult: true as const }),
				...(returnedInput && { returnedInput: true as const }),
				...((guarded || signedMedia) &&
					candidate &&
					submittedFile?.(candidate.fallback_url) && { returnedBackup: true as const }),
				state,
				progress: videoProgress(result.progress),
				billing: videoBilling(result.billing, tokens),
				// Only reviewed Seedance source paths map the provider reason.
				failureReason:
					(expectedModel === seedanceOperation.key.model || strictEdit || extension) &&
					state === "failed" &&
					isRecord(result.error) &&
					result.error.reason === "reference_media_unreadable"
						? "reference_media_unreadable"
						: null,
				expiresAt,
				resultUrl: unsupportedVideoResult ? null : resultUrl,
				...(guarded && distinctOutput && { distinctOutput }),
				fallback:
					!strictHappyWan &&
					strictMp4 !== "primary" &&
					!unsupportedVideoResult &&
					item &&
					(!strictMp4 || resultUrl)
						? readUrl(item.fallback_url)
						: null,
				...limits,
			};
			// Ordinary reads already checked all fields used to settle the charge.
			// A repeated progress field still prevents retaining links from that reply.
			const envelopes =
				(!strictIdentity ||
					!response.ambiguous ||
					((wanMedia || extReference) && discardedDuplicates)) &&
				(completed || state === "failed") &&
				(singleClipEnvelopes ?? linkEnvelopes(result, media, true));
			if (
				envelopes &&
				(business === null ||
					envelopes.every(
						(field) => !("client_business_id" in field) || field.client_business_id === business,
					))
			)
				recordResultLinks(
					observation,
					{ provider: "toapis", taskId: result.id, model: expectedModel },
					envelopes,
					extReference && rejectedOutput && soleItem
						? [{ entry: soleItem, url: undefined }]
						: output
							? [output]
							: [],
					!ordinaryOutput && !rejectedEcho
						? undefined
						: response.ambiguous || rejectedOutput || rejectedEcho
							? "rejected"
							: "ordinary",
				);
			return observation;
		},
	};
}
