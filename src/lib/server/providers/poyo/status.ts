import { poyoLayerModel } from "../../../shared/gallery/positioned-layers";
import { parseReferenceUrl } from "../../../shared/image-studio/references";
import { poyoHappyWanModels } from "../../../shared/media-catalog/poyo-happywan";
import { type CheckFetch, isRecord } from "../connection-check";
import {
	decimalText,
	imageResultUrl,
	isTaskId,
	requestImageJson,
	type TaskObservation,
	type TaskState,
} from "../image-job";
import {
	conflictingOutput,
	conflictingResult,
	recordResultLinks,
	resultLinkUrl,
} from "../result-links";
import { type PoyoLayerResult, positionedPoyoFiles, poyoLayerOcrStatusBytes } from "./layers";
import { poyoResultFiles } from "./result-links";

// Image and video tasks share one status route and envelope.
// https://docs.poyo.ai/api-manual/task-management/status
// https://docs.poyo.ai/api-manual/task-management/video-status.md
const statusUrl = "https://api.poyo.ai/api/generate/status";
const states = new Map<unknown, TaskState>([
	["not_started", "waiting"],
	["running", "running"],
	["finished", "completed"],
	["failed", "failed"],
]);

export function poyoAmount(value: unknown) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? decimalText(
				value.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 21 }),
			)
		: null;
}

/** An ordered set of up to `count` images, saved by position. */
export type PoyoSetResult = { kind: "ordered-image-set"; count: number };
type OriginalResult = { kind: "seedream-original" | "h3-original"; model: string };
export type PoyoMedia = "image" | "video" | PoyoSetResult | PoyoLayerResult | OriginalResult;

// `data.files[]` carries `file_url` and `file_type` in delivery order (task-management/status.md).
// k ≤ N image entries publish by position; more than N or a non-image entry holds the whole
// result. The shared envelope gives no exact expiration.
function orderedSet(files: unknown, count: number) {
	if (files == null || (Array.isArray(files) && files.length === 0)) return {};
	if (
		!Array.isArray(files) ||
		files.length > count ||
		!files.every((entry) => isRecord(entry) && entry.file_type === "image")
	)
		return { unsupportedImageSet: true } as const;
	return {
		resultSet: (files as Record<string, unknown>[]).map((entry) => ({
			url: imageResultUrl(entry.file_url),
		})),
	};
}

// An image result is the one image among the files. A video result is the only file.
function resultUrl(files: unknown, media: "image" | "video", parse: typeof imageResultUrl) {
	if (!Array.isArray(files) || (media === "video" && files.length !== 1)) return null;
	const entries = files.filter((entry) => isRecord(entry) && entry.file_type === media);
	return entries.length === 1 ? parse(entries[0].file_url) : null;
}

// A one-image request that completed with several images is held, never saved (spec, "One
// output per request").
function multipleImages(files: unknown) {
	return (
		Array.isArray(files) &&
		files.filter((entry) => isRecord(entry) && entry.file_type === "image").length > 1
	);
}

// Poyo can omit the declarations. Present values must be MP4 strings.
// Null has no documented meaning and cannot qualify a C2 result.
function conflictingMp4(file: Record<string, unknown>) {
	return (
		("format" in file &&
			(typeof file.format !== "string" || file.format.toLowerCase() !== "mp4")) ||
		("content_type" in file &&
			(typeof file.content_type !== "string" ||
				file.content_type.split(";", 1)[0].trim().toLowerCase() !== "video/mp4"))
	);
}

// Poyo.ai HappyWan manual, line 70. Even a mislabeled JPEG or a second
// malformed entry makes this result unsupported before any download.
function conflictingHappyWan(file: Record<string, unknown>) {
	return (
		file.file_type !== "video" ||
		("file_name" in file &&
			(typeof file.file_name !== "string" || !file.file_name.toLowerCase().endsWith(".mp4"))) ||
		("label" in file &&
			(typeof file.label !== "string" ||
				!file.label.trim() ||
				file.label.trim().toLowerCase() === "last_frame"))
	);
}

function unsupportedVideo(files: unknown, model?: string) {
	return (
		files != null &&
		(!Array.isArray(files) ||
			files.length > 1 ||
			(files.length === 1 &&
				(!isRecord(files[0]) ||
					(files[0].file_type != null && files[0].file_type !== "video") ||
					(model !== undefined && conflictingMp4(files[0])) ||
					(poyoHappyWanModels.some((id) => id === model) && conflictingHappyWan(files[0])))))
	);
}

function matchesModel(fields: Record<string, unknown>, expected: string) {
	return ["model", "model_id"].every(
		(field) => !Object.hasOwn(fields, field) || fields[field] === expected,
	);
}

// Count the raw files before filtering. The production single cannot select one
// image from a mixed result. Gallery checks DNS and each redirect at transfer.
function originalUrl(files: unknown, task: string, { kind, model }: OriginalResult) {
	if (!Array.isArray(files) || files.length !== 1) return null;
	const [file] = files;
	if (
		!isRecord(file) ||
		file.file_type !== (kind === "h3-original" ? "video" : "image") ||
		!matchesPoyoIdentity(file, task, model)
	)
		return null;
	const url = imageResultUrl(file.file_url);
	return url && parseReferenceUrl(url)?.url === url ? url : null;
}

// A successful acknowledgement or completion must be free of errors at both levels.
export const clearOfErrors = (value: Record<string, unknown>, extension: boolean) =>
	(value.error_message == null || value.error_message === "") &&
	(extension ? !conflictingResult(value) : value.error == null && value.status !== "failed");

export type PoyoMp4 =
	| string
	| {
			kind: "guarded-video";
			model: string;
			distinctOutput: ((url: unknown) => boolean) | undefined;
			submittedFile?: (url: unknown) => boolean;
	  }
	| {
			kind: "happywan-extension" | "happywan-original";
			model: (typeof poyoHappyWanModels)[number];
			distinctOutput: (url: unknown) => boolean;
	  };

type SeedanceProTextOriginal = {
	kind: "seedance-pro-text-original";
	model: "seedance-1.0-pro";
	distinctOutput: (url: unknown) => boolean;
};

export function consistentPoyoTask(
	body: Record<string, unknown>,
	taskId: string,
	model: string,
	discardFiles = false,
) {
	const data = isRecord(body.data) ? body.data : null;
	const matches = (value: unknown) => !isRecord(value) || matchesPoyoIdentity(value, taskId, model);
	return (
		matches(body) &&
		matches(data) &&
		(discardFiles || !Array.isArray(data?.files) || data.files.every(matches))
	);
}

export async function readPoyoStatus(
	read: CheckFetch,
	key: string,
	taskId: string,
	media: PoyoMedia,
	video?: PoyoMp4 | SeedanceProTextOriginal,
	sealedModel?: string,
): Promise<TaskObservation> {
	if (!isTaskId(taskId)) return { kind: "paused", reason: "missing-task", retryAfter: null };
	const strictVideo = typeof video === "object";
	const seedance = strictVideo && video.kind === "seedance-pro-text-original";
	if (seedance && (media !== "video" || (sealedModel !== undefined && sealedModel !== video.model)))
		return { kind: "paused", reason: "unknown-status", retryAfter: null };
	const layers = typeof media === "object" && media.kind === "positioned-layers" ? media : null;
	const response = await requestImageJson(
		read,
		`${statusUrl}/${taskId}`,
		key,
		undefined,
		layers?.ocr && layers.limits.statusBytes === poyoLayerOcrStatusBytes
			? poyoLayerOcrStatusBytes
			: undefined,
	);
	const { ok, status, body, retryAfter, oversized, ambiguous, ambiguousArray } = response;
	if (layers && oversized)
		return {
			kind: "paused",
			reason: "status-size",
			retryAfter,
			...(status === 429 && { limited: true }),
		};
	const code = isRecord(body) ? body.code : null;
	const single =
		typeof media === "object" &&
		(media.kind === "seedream-original" || media.kind === "h3-original")
			? media
			: null;
	const h3 = single?.kind === "h3-original";
	const guarded = strictVideo && video.kind === "guarded-video";
	const strictResult = strictVideo && !guarded;
	const videoModel = strictVideo ? video.model : video;
	const strictModel = h3 ? single.model : strictVideo ? video.model : undefined;
	// Duplicates confined to the discarded files leave a usable status and charge.
	const discardFiles =
		guarded &&
		ambiguousArray?.length === 2 &&
		ambiguousArray[0] === "data" &&
		ambiguousArray[1] === "files";
	// A conflict must pause before status, credits or file classification.
	if (
		(strictVideo && ambiguous && !discardFiles) ||
		(strictModel !== undefined &&
			isRecord(body) &&
			!consistentPoyoTask(body, taskId, strictModel, discardFiles))
	)
		return {
			kind: "paused",
			reason: "unknown-status",
			retryAfter,
			...((status === 429 || (ok && code === 429)) && { limited: true }),
		};
	if (status === 401 || status === 403 || (ok && (code === 401 || code === 403)))
		return { kind: "paused", reason: "authorization", retryAfter };
	if (status === 404 || (ok && code === 404))
		return { kind: "paused", reason: "missing-task", retryAfter };
	if (status === 429 || (ok && code === 429))
		return { kind: "temporary", retryAfter, limited: true };
	if (!ok || !isRecord(body) || code !== 200 || body.error != null || !isRecord(body.data))
		return { kind: "temporary", retryAfter };
	const { data } = body;

	const sealed = single?.model ?? sealedModel;
	const expectedModel = layers ? poyoLayerModel : (sealed ?? videoModel);
	const modelMatches =
		(expectedModel === undefined || matchesModel(data, expectedModel)) &&
		(sealed === undefined || matchesModel(body, sealed));
	const taskMatches =
		data.task_id === taskId &&
		(sealed === undefined || !Object.hasOwn(body, "task_id") || body.task_id === taskId);
	const state = taskMatches && modelMatches ? states.get(data.status) : undefined;
	if (
		!state ||
		(strictResult &&
			state !== "failed" &&
			(!clearOfErrors(body, true) || !clearOfErrors(data, true)))
	)
		return { kind: "paused", reason: "unknown-status", retryAfter };
	const credits = poyoAmount(data.credits_amount);
	const completed = state === "completed";
	const outputs = completed && !ambiguous ? poyoResultFiles(data.files, media) : [];
	const [output] = outputs;
	const echoed =
		strictVideo &&
		output &&
		"entry" in output &&
		typeof output.url === "string" &&
		URL.canParse(output.url) &&
		!video.distinctOutput?.(output.url);
	const rejectedOutput =
		strictVideo &&
		outputs.length === 1 &&
		(echoed ||
			(seedance && output && "entry" in output
				? !clearOfErrors(output.entry, true)
				: conflictingOutput(output)));
	const withhold =
		guarded &&
		(!video.distinctOutput || discardFiles || conflictingResult(body) || conflictingResult(data));
	// Only HappyWan and C2 check optional MP4 declarations. Seedance Pro
	// keeps an unsupported container for export after capture.
	const mp4Model = guarded || seedance ? undefined : videoModel;
	const heldVideo =
		(media === "video" || h3) &&
		completed &&
		(unsupportedVideo(data.files, mp4Model) || rejectedOutput || withhold);
	const rejected = guarded || seedance ? heldVideo : strictResult && rejectedOutput;
	const observation: TaskObservation = {
		kind: "observed",
		state,
		failureReason: null,
		...(heldVideo && { unsupportedVideoResult: true as const }),
		...(guarded &&
			echoed &&
			"url" in output &&
			video.submittedFile?.(output.url) && { returnedInput: true as const }),
		...((media === "image" || single?.kind === "seedream-original") &&
			completed &&
			multipleImages(data.files) && { multipleImageResult: true as const }),
		billing: credits === null ? null : { status: "reported", credits },
		...(completed && layers && positionedPoyoFiles(data.files, layers, key)),
		...(completed &&
			typeof media === "object" &&
			media.kind === "ordered-image-set" &&
			orderedSet(data.files, media.count)),
		resultUrl:
			completed && single
				? originalUrl(data.files, taskId, single)
				: completed && !heldVideo && typeof media === "string"
					? resultUrl(data.files, media, strictVideo ? resultLinkUrl : imageResultUrl)
					: null,
		expiresAt: null,
		retryAfter,
	};
	if (completed && (!ambiguous || discardFiles))
		recordResultLinks(
			observation,
			{ provider: "poyo", taskId, model: expectedModel },
			[body, data],
			echoed || (guarded && heldVideo) ? [] : outputs,
			rejected ? "rejected" : guarded ? "ordinary" : undefined,
		);
	return observation;
}

/** An error envelope with no task evidence. */
export function isPoyoErrorEnvelope(
	body: unknown,
): body is { code: number; error: { type: string } } {
	return (
		isRecord(body) &&
		Number.isInteger(body.code) &&
		isRecord(body.error) &&
		typeof body.error.type === "string" &&
		Object.keys(body.error).every((key) => ["type", "message", "code", "param"].includes(key)) &&
		Object.keys(body).every((key) => ["code", "error", "message", "data"].includes(key)) &&
		(body.data == null || (isRecord(body.data) && Object.keys(body.data).length === 0))
	);
}

/** The exact Poyo limiter reply that closes the submission gate. */
export function isPoyoSubmitLimit(status: number, body: unknown) {
	return (
		status === 429 &&
		isPoyoErrorEnvelope(body) &&
		body.code === 429 &&
		body.error.type === "rate_limit_error"
	);
}

export function matchesPoyoIdentity(fields: Record<string, unknown>, task: string, model: string) {
	return (
		(!Object.hasOwn(fields, "task_id") || fields.task_id === task) && matchesModel(fields, model)
	);
}
