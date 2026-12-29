import {
	type Driver,
	type DriverContext,
	type Operation,
	ProviderError,
	type TaskState,
} from "../../core/driver";
import { isObject } from "../../core/json";
import {
	defaultWaitMs,
	failure,
	isId,
	isRefusal,
	nonEmpty,
	percentage,
	postJson,
	type Reply,
	readResults,
	request,
	requireId,
	requireMedia,
	withoutFields,
} from "../http";
import { hashFile, store } from "./storage";

// https://docs.siray.ai/llms.txt
const origin = "https://api.siray.ai";
// Only the official SDKs name this address.
const uploadPlace = "https://api-gateway.siray.ai/api/model-verse/sts-token";
// No field for a callback is documented. These names are kept out in case one works.
const reservedFields = ["model", "callback_url", "webhook", "webhook_url"];

/** A task is looked up below the address it was sent to. */
const operations: Record<string, Operation> = {
	"image.generate": { route: "POST /v1/images/generations/async", output: "image" },
	"video.generate": { route: "POST /v1/video/generations", output: "video" },
};

const states: Record<string, "queued" | "running" | "finished" | "failed"> = {
	NOT_START: "queued",
	SUBMITTED: "queued",
	QUEUED: "queued",
	IN_PROGRESS: "running",
	SUCCESS: "finished",
	FAILURE: "failed",
};

// https://docs.siray.ai/api-reference/fail-code.md: a model may have worked on the request.
const maybeStarted =
	/^(TaskSubmitFailed|InternalServiceError|Output\w*SensitiveContentDetected)(\.|$)/;

function address(operation: string) {
	if (!Object.hasOwn(operations, operation))
		throw new ProviderError("refused", "This kind of request is not supported.");
	return origin + operations[operation].route.replace("POST ", "");
}

/** Errors come as `{ error: { code, message } }` or `{ code, message }`, with a number or a name. */
function readError({ ok, status, body }: Reply) {
	const error = isObject(body?.error) ? body.error : undefined;
	const numbers = [error?.code, body?.code, body?.fail_code]
		.filter((code) => typeof code === "number" || /^\d{3}$/.test(String(code)))
		.map(Number);
	return {
		numbers,
		status: ok ? numbers[0] : status,
		codes: [body?.fail_code, error?.code, body?.code].flatMap((code) => nonEmpty(code) ?? []),
		message: nonEmpty(error?.message) ?? nonEmpty(body?.fail_reason) ?? nonEmpty(body?.message),
	};
}

function readFailure(reply: Reply) {
	const { status, message } = readError(reply);
	return failure(status ?? 0, message, reply.retryAfterMs);
}

/** The reply also names the owner of the account, so nothing else in it is used. */
async function readBalance(context: DriverContext) {
	const reply = await request(context, `${origin}/v1/account/balance`);
	if (!reply.ok || reply.body?.code !== 200) throw readFailure(reply);
	const amount = isObject(reply.body.data) ? reply.body.data.available_balance : undefined;
	if (typeof amount !== "number")
		throw new ProviderError("unavailable", "The provider's reply has no balance.");
	return amount;
}

/** Progress is text, such as "50%". */
const progressOf = (value: unknown) =>
	typeof value === "string" && /^\d+(\.\d+)?%$/.test(value)
		? percentage(Number(value.slice(0, -1)))
		: undefined;

/** The documentation puts the ID in `data`, and the official SDKs read it beside that. */
function taskIn(body: Reply["body"]) {
	const { code = "success", error, fail_code, id } = body ?? {};
	const named = (isObject(body?.data) ? body.data.task_id : undefined) ?? body?.task_id;
	// Beside an error, a plain `id` can name the request instead.
	return named ?? (code === "success" && !error && !fail_code ? id : undefined);
}

export const siray: Driver = {
	id: "siray",
	name: "Siray.ai",
	limits: {
		// https://docs.siray.ai/resources/faq.md: 60 videos and 500 images a minute. This meets both
		// for up to 8 images a request. Siray.ai refuses what is beyond that, and Siluet waits.
		submit: { count: 10, perMs: 10_000 },
		// No number is documented for status checks or uploads. These are careful choices.
		status: { count: 5, perMs: 1000 },
		upload: { count: 10, perMs: 10_000 },
	},
	operations,
	reservedFields,

	async checkKey(context) {
		await readBalance(context);
	},

	async submit(context, { operation, model, input }) {
		let url: string;
		try {
			url = address(operation);
		} catch (error) {
			return { outcome: "refused", message: (error as Error).message };
		}
		let reply: Reply;
		try {
			const body = { ...withoutFields(input, reservedFields), model };
			reply = await request(context, url, postJson(body));
		} catch {
			return { outcome: "unknown", message: "No complete reply arrived." };
		}
		const task = taskIn(reply.body);
		// Following a task costs nothing, so its ID counts whatever else the reply says.
		if (reply.ok && isId(task)) return { outcome: "accepted", task };
		const { numbers, status, codes, message } = readError(reply);
		const contradicted = codes.some((code) => code === "success" || maybeStarted.test(code));
		// The gateway found nobody to pass the request to.
		const isUnrouted = reply.status === 503 && !numbers.length && codes.includes("model_not_found");
		const agree = (numbers.length ? numbers : [undefined]).every((it) => isRefusal(reply, it));
		if (reply.body && task == null && !contradicted && (agree || isUnrouted))
			return {
				outcome: "refused",
				message: message ?? "The provider refused the request.",
				code: codes[0] ?? String(status),
				retryAfterMs:
					status === 429 && numbers.every((it) => it === 429)
						? (reply.retryAfterMs ?? defaultWaitMs)
						: undefined,
			};
		return { outcome: "unknown", message: message ?? "The provider's reply could not be read." };
	},

	async status(context, operation, id) {
		const reply = await request(context, `${address(operation)}/${requireId(id)}`);
		// Not documented. This is what the service answers.
		if (readError(reply).codes.includes("task_not_exist")) return { state: "missing" };
		const task = reply.body?.data;
		if (!reply.ok || !isObject(task)) throw readFailure(reply);
		const state = task.task_id === id ? states[String(task.status)] : undefined;
		if (!state)
			throw new ProviderError("unavailable", "The provider's reply does not describe the task.");
		const about: Pick<TaskState, "progress" | "message"> = {
			progress: progressOf(task.progress),
			// A finished task has a link of its result in `fail_reason`.
			message:
				state === "finished" ? undefined : (nonEmpty(task.fail_reason) ?? nonEmpty(task.fail_code)),
		};
		// A task never says what it cost. https://siray.ai/pricing says that a failed one is free.
		if (state === "failed")
			return { ...about, state, charge: { state: "settled", amount: 0, currency: "USD" } };
		if (state !== "finished") return { ...about, state, charge: { state: "pending" } };
		if (!Array.isArray(task.outputs))
			throw new ProviderError("unavailable", "The provider's list of files could not be read.");
		// A layered image has its layers here, and the whole image in `outputs`.
		const layers = Array.isArray(task.outputs_metadata) ? task.outputs_metadata : [];
		const links = layers.filter(isObject).flatMap(({ url }) => url ?? []);
		const urls = new Set([...task.outputs, ...links]);
		const entries = [...urls].map((url) => ({ url }));
		return { ...about, state, charge: { state: "unavailable" }, ...readResults(entries) };
	},

	async upload(context, file) {
		requireMedia(file.type);
		const sha256 = await hashFile(file);
		const reply = await request(context, uploadPlace, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: `API-KEY ${context.key}` },
		});
		if (!reply.ok || !isObject(reply.body?.data)) throw readFailure(reply);
		return { url: await store(context, reply.body.data, file, sha256) };
	},

	async balance(context) {
		return { amount: await readBalance(context), currency: "USD" };
	},
};
