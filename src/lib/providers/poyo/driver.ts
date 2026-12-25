import { type Driver, ProviderError, type TaskState } from "../../core/driver";
import { isObject, type JsonObject } from "../../core/json";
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
	request,
	requireId,
	uploadedUrl,
	withoutFields,
} from "../http";

// https://docs.poyo.ai/api-manual/overview.md
const origin = "https://api.poyo.ai";
const reservedFields = ["model", "callback_url"];

// The documentation says both 24 hours and 3 days. The shorter one loses no files.
const resultLifetimeMs = 24 * 60 * 60 * 1000;

const states: Record<string, "queued" | "running" | "finished" | "failed"> = {
	not_started: "queued",
	running: "running",
	finished: "finished",
	failed: "failed",
};

/** An error can arrive with HTTP 200, so the code in the body counts as much as the HTTP status. */
function readError({ ok, status, body }: Reply) {
	const error = isObject(body?.error) ? body.error : undefined;
	const code = typeof body?.code === "number" ? body.code : undefined;
	return {
		code,
		status: ok && code !== undefined ? code : status,
		type: nonEmpty(error?.type),
		message: nonEmpty(error?.message) ?? nonEmpty(body?.detail) ?? nonEmpty(body?.msg),
	};
}

/** The `data` of a successful reply. */
function readData(reply: Reply): JsonObject {
	const { status, message } = readError(reply);
	if (!reply.ok || status !== 200) throw failure(status, message, reply.retryAfterMs);
	if (!isObject(reply.body?.data))
		throw new ProviderError("unavailable", "The provider's reply could not be read.");
	return reply.body.data;
}

/** Times are in UTC but carry no time zone. */
function utc(value: unknown) {
	if (typeof value !== "string") return undefined;
	const time = Date.parse(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`);
	return Number.isNaN(time) ? undefined : time;
}

export const poyo: Driver = {
	id: "poyo",
	name: "Poyo.ai",
	limits: {
		// https://docs.poyo.ai/index.md, "Rate Limits & Concurrency"
		submit: { count: 20, perMs: 10_000 },
		// No number is documented for status checks. This is a careful choice.
		status: { count: 2, perMs: 1000 },
		// https://docs.poyo.ai/api-manual/file-series/upload-stream.json
		upload: { count: 10, perMs: 60_000 },
	},
	operations: { generate: { route: "POST /api/generate/submit" } },
	reservedFields,

	async checkKey(context) {
		try {
			readData(await request(context, `${origin}/api/user/balance`));
			return "valid";
		} catch (error) {
			return error instanceof ProviderError && error.reason === "unauthorized"
				? "invalid"
				: "unreachable";
		}
	},

	async submit(context, { operation, model, input }) {
		if (operation !== "generate")
			return { outcome: "refused", message: "This kind of request is not supported." };
		let reply: Reply;
		try {
			reply = await request(
				context,
				`${origin}/api/generate/submit`,
				postJson({ model, input: withoutFields(input, reservedFields) }),
			);
		} catch {
			return { outcome: "unknown", message: "No complete reply arrived." };
		}
		const task = isObject(reply.body?.data) ? reply.body.data.task_id : undefined;
		const { code, status, type, message } = readError(reply);
		if (reply.ok && code === 200 && isId(task)) return { outcome: "accepted", task };
		if (reply.body && task == null && isRefusal(reply, code))
			return {
				outcome: "refused",
				message: message ?? "The provider refused the request.",
				code: type ?? String(code ?? reply.status),
				retryAfterMs: status === 429 ? (reply.retryAfterMs ?? defaultWaitMs) : undefined,
			};
		return { outcome: "unknown", message: message ?? "The provider's reply could not be read." };
	},

	async status(context, _operation, task) {
		const reply = await request(context, `${origin}/api/generate/status/${requireId(task)}`);
		if (reply.body && readError(reply).status === 404) return { state: "missing" };
		const data = readData(reply);
		const state = data.task_id === task ? states[String(data.status)] : undefined;
		if (!state)
			throw new ProviderError("unavailable", "The provider's reply does not describe the task.");
		const about: Pick<TaskState, "progress" | "message" | "charge"> = {
			progress: percentage(data.progress),
			message: nonEmpty(data.error_message),
		};
		if (state === "queued" || state === "running")
			// The amount is shown from the start, but a failed task is not charged.
			return { ...about, charge: { state: "pending" }, state };
		const amount = data.credits_amount;
		if (typeof amount === "number" && amount >= 0)
			about.charge = { state: "settled", amount, currency: "credits" };
		if (state === "failed") return { ...about, state };
		if (data.files != null && !Array.isArray(data.files))
			throw new ProviderError("unavailable", "The provider's list of files could not be read.");
		const created = utc(data.created_time);
		return {
			...about,
			state,
			// Some entries describe data instead of a file and have no address.
			files: (data.files ?? []).filter(isObject).flatMap(({ file_url, file_name, label }) =>
				typeof file_url === "string"
					? {
							url: file_url,
							name: nonEmpty(file_name) ?? nonEmpty(label),
							expiresAt: new Date((created ?? Date.now()) + resultLifetimeMs),
						}
					: [],
			),
		};
	},

	async upload(context, file) {
		const reply = await request(context, `${origin}/api/common/upload/stream`, postFile(file));
		const data = readData(reply);
		const expiresAt = utc(data.expires_at);
		return {
			url: uploadedUrl(data.file_url, data.file_size, file),
			expiresAt: expiresAt === undefined ? undefined : new Date(expiresAt),
		};
	},

	async balance(context) {
		const { credits_amount } = readData(await request(context, `${origin}/api/user/balance`));
		if (typeof credits_amount !== "number")
			throw new ProviderError("unavailable", "The provider's reply has no balance.");
		return { amount: credits_amount, currency: "credits" };
	},
};
