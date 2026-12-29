import {
	type DriverContext,
	ProviderError,
	type ResultFile,
	settingsFields,
	type UploadFile,
} from "../core/driver";
import { isObject, type JsonObject } from "../core/json";
import { isSecureLink } from "../core/link";

export type Reply = {
	status: number;
	ok: boolean;
	/** Null when the reply is not a JSON object. */
	body: JsonObject | null;
	retryAfterMs?: number;
};

/**
 * Sends one request, with the key unless `init` has its own `Authorization`. Throws when no complete
 * reply arrives.
 */
export async function request(
	{ fetch, key, signal }: DriverContext,
	url: string,
	init: RequestInit = {},
): Promise<Reply> {
	const headers = new Headers(init.headers);
	headers.set("Accept", "application/json");
	if (!headers.has("Authorization")) headers.set("Authorization", `Bearer ${key}`);
	let response: Response;
	let text: string;
	try {
		// A redirect would carry the key, or repeat a paid request, somewhere else.
		response = await fetch(url, { ...init, headers, signal, redirect: "error" });
		text = await response.text();
	} catch {
		throw new ProviderError("unavailable", "No complete reply arrived.");
	}
	return {
		status: response.status,
		ok: response.ok,
		body: parseObject(text),
		retryAfterMs: retryAfter(response.headers.get("Retry-After")),
	};
}

function parseObject(text: string) {
	try {
		const value: unknown = JSON.parse(text);
		return isObject(value) ? value : null;
	} catch {
		return null;
	}
}

const longestWait = 24 * 60 * 60 * 1000;

function retryAfter(value: string | null) {
	if (!value) return undefined;
	const wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
	return wait > 0 ? Math.min(wait, longestWait) : undefined;
}

export function postJson(body: JsonObject): RequestInit {
	return {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	};
}

// A timeout, a conflict or a server error can follow work that was already started.
const refusals = new Set([400, 401, 402, 403, 404, 405, 413, 415, 422, 429]);

/** Whether a reply turned the request away before any work. A status in its body must agree. */
export function isRefusal({ ok, status }: Reply, bodyStatus: number | undefined) {
	const given = [ok ? undefined : status, bodyStatus].filter((value) => value !== undefined);
	return given.length > 0 && given.every((value) => refusals.has(value));
}

/** How long to wait after a rate limit when the reply does not say. */
export const defaultWaitMs = 10_000;

export function failure(status: number, message = "", retryAfterMs?: number) {
	if (status === 429)
		return new ProviderError("throttled", message || "Too many requests.", retryAfterMs);
	if (status === 401 || status === 403)
		return new ProviderError("unauthorized", message || "The provider did not accept the key.");
	// A 404 that names no task can come from anything between here and the provider.
	if (status !== 404 && refusals.has(status))
		return new ProviderError("refused", message || "The provider refused the request.");
	return new ProviderError(
		"unavailable",
		message || "The provider gave no usable answer.",
		retryAfterMs,
	);
}

/** Whether a value can stand in an address as one path segment. */
export function isId(value: unknown): value is string {
	return typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value);
}

export function requireId(value: unknown) {
	if (!isId(value)) throw new ProviderError("refused", "This is not a valid task ID.");
	return value;
}

/** Leaves out reserved fields, also inside the objects a provider reads extra settings from. */
export function withoutFields(input: JsonObject, reserved: string[]): JsonObject {
	const strip = <T>(value: T, deep: boolean): T => {
		if (Array.isArray(value)) return value.map((item) => strip(item, deep)) as T;
		if (!isObject(value)) return value;
		return Object.fromEntries(
			Object.entries(value)
				.filter(([name]) => !reserved.includes(name))
				.map(([name, item]) => [
					name,
					deep || settingsFields.includes(name) ? strip(item, true) : item,
				]),
		) as T;
	};
	return strip(input, false);
}

export function nonEmpty(value: unknown) {
	return typeof value === "string" && value.trim() ? value : undefined;
}

export function percentage(value: unknown) {
	return typeof value === "number" && value >= 0 && value <= 100 ? value : undefined;
}

/** The files of a result. One without a secure link is left out, and `notice` says so. */
export function readResults(
	entries: { url: unknown; fallbackUrl?: unknown; expiresAt?: Date }[],
	notice?: string,
): { files: ResultFile[]; notice?: string } {
	const files = entries.flatMap(({ url, fallbackUrl, expiresAt }) => {
		const [first, second] = [url, fallbackUrl].filter(isSecureLink);
		return first ? [{ url: first, fallbackUrl: second, expiresAt }] : [];
	});
	const left = entries.length - files.length;
	if (!left) return { files, notice };
	const what = left === 1 ? "A file has" : `${left} files have`;
	const refused = `${what} no secure link, so Siluet did not download ${left === 1 ? "it" : "them"}.`;
	return { files, notice: notice ? `${notice} ${refused}` : refused };
}

export function requireMedia(type: string) {
	if (!/^(image|video|audio)\/[a-z0-9.+-]+$/.test(type))
		throw new ProviderError("refused", "Only images, video and audio can be uploaded.");
}

/** A form with one file, sent as it is read. The length is stated so a cut upload cannot pass. */
export function postFile({ name, type, size, stream }: UploadFile): RequestInit {
	requireMedia(type);
	const boundary = `form-${crypto.randomUUID()}`;
	const filename = name.replace(/["\r\n]/g, encodeURIComponent);
	const [head, tail] = [
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`,
		`\r\n--${boundary}--\r\n`,
	].map((part) => new TextEncoder().encode(part));
	const parts = (async function* () {
		yield head;
		yield* stream();
		yield tail;
	})();
	return {
		method: "POST",
		headers: {
			"Content-Type": `multipart/form-data; boundary=${boundary}`,
			"Content-Length": String(head.length + size + tail.length),
		},
		body: new ReadableStream({
			async pull(controller) {
				const { done, value } = await parts.next();
				if (done) controller.close();
				else controller.enqueue(value);
			},
			async cancel() {
				await parts.return();
			},
		}),
	};
}

/** The link in an upload receipt, once the receipt shows the whole file arrived. */
export function uploadedUrl(url: unknown, size: unknown, file: UploadFile) {
	if (!isSecureLink(url))
		throw new ProviderError("unavailable", "The provider returned no link for the file.");
	if (typeof size === "number" && size !== file.size)
		throw new ProviderError("unavailable", "The provider received only part of the file.");
	return url;
}
