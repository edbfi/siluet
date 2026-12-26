import {
	type Charge,
	type Driver,
	type DriverContext,
	type Operation,
	ProviderError,
	type TaskState,
} from "../../core/driver";
import { isObject, type Json, type JsonObject } from "../../core/json";
import {
	defaultWaitMs,
	failure,
	isId,
	isRefusal,
	nonEmpty,
	percentage,
	postFile,
	postJson,
	type Reply,
	readResults,
	request,
	requireId,
	uploadedUrl,
	withoutFields,
} from "../http";

// https://docs.toapis.com/llms.txt
const origin = "https://api.toapis.com";
const referenceField = "client_business_id";
const reservedFields = ["model", referenceField, "client_request_id", "callback_url", "webhook"];

const midjourney = "midjourney.{action}";
const images = "/v1/images/generations";
const videos = "/v1/videos/generations";
/** `status`: where tasks of the operation are looked up. */
const operations: Record<string, Operation & { status: string }> = {
	"image.generate": { route: "POST /v1/images/generations", output: "image", status: images },
	"video.generate": { route: "POST /v1/videos/generations", output: "video", status: videos },
	"video.create": { route: "POST /v1/videos", output: "video", status: videos },
	"video.extend": { route: "POST /v1/videos/{video_id}/extend", output: "video", status: videos },
	"video.extend-url": { route: "POST /v1/videos/extend", output: "video", status: videos },
	"video.remix": { route: "POST /v1/videos/{video_id}/remix", output: "video", status: videos },
	[midjourney]: {
		route: "POST /v1/midjourney/generations/{action}",
		output: "image",
		status: "/v1/midjourney",
	},
};

const uploadPaths: Record<string, string> = {
	image: "/v1/uploads/images",
	video: "/v1/uploads/videos",
	audio: "/v1/uploads/audios",
};

const states: Record<string, "queued" | "running" | "finished" | "failed" | "needs-input"> = {
	pending: "queued",
	queued: "queued",
	in_progress: "running",
	completed: "finished",
	failed: "failed",
	MODAL: "needs-input",
};

// https://docs.toapis.com/docs/en/api-reference/errors.md: the request may have reached a model.
const maybeStarted = new Set([
	"do_request_failed",
	"first_output_timeout",
	"up_timeout",
	"bad_response_status_code",
	"bad_response",
	"bad_response_body",
	"read_response_body_failed",
	"upstream_error",
	"unknown_error",
	"submission_unconfirmed",
]);

function findOperation(name: string) {
	const action = /^midjourney\.([a-z-]{1,40})$/.exec(name)?.[1];
	const key = action ? midjourney : name;
	if (!Object.hasOwn(operations, key) || name === midjourney)
		throw new ProviderError("refused", "This kind of request is not supported.");
	return { ...operations[key], action };
}

/** Moves the fields that belong in the address out of the input. */
function address(name: string, input: JsonObject) {
	const { route, action } = findOperation(name);
	const body = { ...input };
	const path = route.replace("POST ", "").replace(/\{(\w+)\}/g, (_, field) => {
		if (field === "action") return requireId(action);
		delete body[field];
		return requireId(input[field]);
	});
	return { url: origin + path, body };
}

/** Errors come as `{ error: { code, message } }` or `{ code, message }`, also with HTTP 200. */
function readError({ ok, status, body }: Reply) {
	const error = isObject(body?.error) ? body.error : undefined;
	const code = error?.code ?? body?.code ?? error?.type;
	// Other numbers are the provider's own codes, not HTTP statuses.
	const bodyStatus = typeof code === "number" && code >= 400 && code < 600 ? code : undefined;
	return {
		bodyStatus,
		status: ok ? bodyStatus : status,
		code: code == null || code === "" ? undefined : String(code),
		message: nonEmpty(error?.message) ?? nonEmpty(body?.message) ?? nonEmpty(body?.error),
	};
}

function readFailure(reply: Reply) {
	const { status, message } = readError(reply);
	return failure(status ?? 0, message, reply.retryAfterMs);
}

/** The task a lookup found, or null when the provider does not know it. */
async function look(context: DriverContext, operation: string, id: string) {
	const { status: path } = findOperation(operation);
	const reply = await request(context, `${origin}${path}/${requireId(id)}`);
	const { status, code } = readError(reply);
	if (reply.body && (status === 404 || code === "task_not_found" || code === "task_not_exist"))
		return null;
	if (!reply.ok || !isId(reply.body?.id)) throw readFailure(reply);
	return reply.body;
}

const amount = (value: Json | undefined) =>
	typeof value === "string" && /^\d+(\.\d+)?$/.test(value) ? Number(value) : undefined;

function readCharge(billing: Json | undefined): Charge | undefined {
	if (!isObject(billing)) return undefined;
	const credits = amount(billing.credits);
	const usd = amount(billing.cost_usd);
	if (billing.status === "pending") return { state: "pending" };
	// Refunded means that the task cost nothing. Any other amount contradicts that.
	if (billing.status === "refunded")
		return credits || usd ? undefined : { state: "settled", amount: 0, currency: "USD" };
	if (billing.status !== "settled") return undefined;
	// Prices are in dollars, so that amount can be compared with the estimate.
	if (usd !== undefined) return { state: "settled", amount: usd, currency: "USD" };
	if (credits !== undefined) return { state: "settled", amount: credits, currency: "credits" };
	return undefined;
}

function filesIn({ result, expires_at }: JsonObject) {
	// Some tasks return only text and have no result.
	if (result == null) return [];
	if (!isObject(result) || !Array.isArray(result.data))
		throw new ProviderError("unavailable", "The provider's list of files could not be read.");
	const seconds = typeof expires_at === "number" && expires_at > 0 && expires_at < 1e11;
	const expiresAt = seconds ? new Date(expires_at * 1000) : undefined;
	const file = (url: unknown, fallbackUrl: unknown) =>
		typeof url === "string" || typeof fallbackUrl === "string"
			? [{ url, fallbackUrl, expiresAt }]
			: [];
	return result.data
		.filter(isObject)
		.flatMap((item) => [
			...file(item.url, item.fallback_url),
			...file(item.last_frame_url, item.fallback_last_frame_url),
		]);
}

export const toapis: Driver = {
	id: "toapis",
	name: "ToAPIs",
	limits: {
		// https://docs.toapis.com/docs/en/api-reference/rate-limits/async-tasks.md, default group:
		// 5 a second with at most 50 at once and 300 a minute. Five in any second meets all three.
		submit: { count: 5, perMs: 1000 },
		status: { count: 50, perMs: 1000 },
		// No number is documented for uploads. This is a careful choice.
		upload: { count: 10, perMs: 10_000 },
	},
	operations,
	reservedFields,

	async checkKey(context) {
		try {
			const reply = await request(context, `${origin}/v1/models?type=image`);
			if (reply.ok && Array.isArray(reply.body?.data)) return "valid";
			return readFailure(reply).reason === "unauthorized" ? "invalid" : "unreachable";
		} catch {
			return "unreachable";
		}
	},

	async submit(context, { operation, model, input, reference }) {
		let target: ReturnType<typeof address>;
		try {
			target = address(operation, withoutFields(input, reservedFields));
		} catch (error) {
			return { outcome: "refused", message: (error as Error).message };
		}
		const body: JsonObject = { ...target.body, model };
		if (reference?.field === referenceField) body[referenceField] = reference.value;
		let reply: Reply;
		try {
			reply = await request(context, target.url, postJson(body));
		} catch {
			return { outcome: "unknown", message: "No complete reply arrived." };
		}
		const task = reply.body?.id ?? reply.body?.task_id;
		// The state in this reply can be empty or already running, so only the ID counts.
		if (reply.ok && reply.body?.success !== false && isId(task))
			return { outcome: "accepted", task };
		const { bodyStatus, status, code, message } = readError(reply);
		// Documented for submissions the limiter could not count and therefore did not take.
		const limiterDown = reply.status === 503 && code === "rate_limit_unavailable";
		const refused = isRefusal(reply, bodyStatus) && !maybeStarted.has(code ?? "");
		if (reply.body && task == null && (refused || limiterDown))
			return {
				outcome: "refused",
				message: message ?? "The provider refused the request.",
				code: code ?? String(reply.status),
				retryAfterMs:
					status === 429 || limiterDown ? (reply.retryAfterMs ?? defaultWaitMs) : undefined,
			};
		return { outcome: "unknown", message: message ?? "The provider's reply could not be read." };
	},

	async status(context, operation, id) {
		const task = await look(context, operation, id);
		if (!task) return { state: "missing" };
		const state = task.id === id ? states[String(task.status)] : undefined;
		if (!state)
			throw new ProviderError("unavailable", "The provider's reply does not describe the task.");
		const error = isObject(task.error) ? task.error : {};
		const about: Pick<TaskState, "progress" | "message" | "charge"> = {
			progress: percentage(task.progress),
			message: nonEmpty(error.message) ?? nonEmpty(task.fail_reason) ?? nonEmpty(error.reason),
			charge: readCharge(task.billing),
		};
		switch (state) {
			case "needs-input":
				// The parent keeps this state for a moment after its mask was sent.
				if (operation === "midjourney.modal") return { ...about, state: "running" };
				return {
					...about,
					state,
					label: "Needs a mask",
					operation: "midjourney.modal",
					input: { task_id: id },
				};
			case "finished": {
				const failed = isObject(task.result) ? task.result.failed_images : undefined;
				if (Array.isArray(failed) && failed.length)
					about.message = `Images that failed: ${failed.length}.`;
				return { ...about, state, ...readResults(filesIn(task), about.message) };
			}
			case "failed":
				// The provider is still finding out what happened and may yet deliver a result.
				if (error.reason === "submission_pending_reconciliation")
					return { ...about, state: "running" };
				return { ...about, state };
			default:
				return { ...about, state };
		}
	},

	async find(context, operation, reference) {
		const task = await look(context, operation, reference);
		return task?.[referenceField] === reference && typeof task.id === "string" ? task.id : null;
	},

	async upload(context, file) {
		const init = postFile(file);
		const path = uploadPaths[file.type.split("/")[0]];
		const reply = await request(context, origin + path, init);
		const { body, ok } = reply;
		if (!ok || body?.success !== true || !isObject(body.data)) throw readFailure(reply);
		return { url: uploadedUrl(body.data.url, body.data.size, file) };
	},
};
