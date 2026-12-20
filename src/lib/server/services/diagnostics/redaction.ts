import {
	type DetailValue,
	type DiagnosticProvider,
	httpMethods,
	type ProviderRequestSource,
	type StoredEvent,
} from "../../../shared/diagnostics/event";
import { urlSpans } from "../../../shared/diagnostics/patterns";
import { pickerRows, queuedVideoChoices } from "../../../shared/media-catalog/picker";
import { releasedOperations } from "../../../shared/media-catalog/registry";
import { type Allowlist, endpoints, type FieldKind, isRegisteredEndpoint } from "./endpoints";
import { unsafeUploadText } from "./links";
import {
	codeShape,
	providerValue,
	redactText,
	resultLinkForms,
	type Secrets,
	type Sensitive,
	secrets,
} from "./text-redaction";
import { type DetailRule, type EventType, eventTypes } from "./types";

export type ProviderResponse = {
	/** Response header values; only the request-ID headers are read. */
	headers?: Readonly<Record<string, string | null | undefined>>;
	contentType?: string | null;
	/** The body as read; only its first 64 KiB is parsed. */
	body?: string | Uint8Array | null;
	/**
	 * This response keeps no provider-derived field or header request ID. This can
	 * also reflect an unsafe earlier response for the same file (SPEC-upload-activity §6).
	 */
	withhold?: boolean;
};

/** What a service passes to `record`: typed fields only, never an error or raw response. */
export type RecordInput = {
	type: string;
	provider?: DiagnosticProvider | null;
	model?: string | null;
	operation?: string | null;
	ids?: { job?: string | null; request?: string | null; providerTask?: string | null };
	attempt?: { n: number; of: number } | null;
	http?: { method: string; endpoint: string; status: number | null; ms: number } | null;
	detail?: Readonly<Record<string, DetailValue>>;
	response?: ProviderResponse;
	sensitive?: Sensitive;
};

export type RedactionContext = { runtime: string; now: number; dataDirectory?: string | null };
export type Redacted = { event: StoredEvent | null; type: EventType | null; rejected: number };

export const limits = {
	event: 4096,
	summary: 200,
	excerptText: 512,
	body: 64 * 1024,
	excerptItems: 5,
} as const;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
// Every shipped operation, by its catalog and wire model and its operation and mode, and
// every derived or queueable row.
const catalogRows = [...pickerRows, ...queuedVideoChoices];
const modelIds: ReadonlySet<string> = new Set([
	...releasedOperations.flatMap((entry) => [entry.modelId, entry.key.model]),
	...catalogRows.map((row) => row.model),
]);
const operations: ReadonlySet<string> = new Set([
	...releasedOperations.flatMap((entry) => [entry.key.operation, entry.mode]),
	...catalogRows.flatMap((row) => row.operations),
]);

// Provider excerpts (steps 1-3 and item 6).

type Entry = { path: string; pattern: string; value: string | number | boolean; kind: FieldKind };

function flatten(body: unknown, allowlist: Allowlist) {
	const entries: Entry[] = [];
	let truncated = false;
	const patterns = Object.keys(allowlist);
	const reaches = (pattern: string) =>
		patterns.some((key) => key === pattern || key.startsWith(`${pattern}.`));
	function walk(node: unknown, path: string[], pattern: string[]) {
		if (node === null || node === undefined) return;
		if (Array.isArray(node)) {
			if (node.length > limits.excerptItems) truncated = true;
			node.slice(0, limits.excerptItems).forEach((item, index) => {
				if (reaches([...pattern, "*"].join(".")))
					walk(item, [...path, String(index)], [...pattern, "*"]);
				else truncated = true;
			});
			return;
		}
		if (typeof node === "object") {
			for (const [key, value] of Object.entries(node)) {
				if (value === null || value === undefined) continue;
				// Each key is one segment: a literal `.` or `*` never stands for nesting or an index.
				if (!key.includes(".") && key !== "*" && reaches([...pattern, key].join(".")))
					walk(value, [...path, key], [...pattern, key]);
				else truncated = true;
			}
			return;
		}
		const kind = allowlist[pattern.join(".")];
		if (
			!kind ||
			(typeof node !== "string" && typeof node !== "number" && typeof node !== "boolean")
		) {
			truncated = true;
			return;
		}
		entries.push({ path: path.join("."), pattern: pattern.join("."), value: node, kind });
	}
	walk(body, [], []);
	return { entries, truncated };
}

/**
 * Scan string tokens of the already validated, bounded JSON. JSON.parse only
 * retains the last of two identical keys. A discarded URL can still be echoed
 * in another field. The colon distinguishes keys from string values.
 */
function resultLinks(text: string) {
	const urls = new Set<string>();
	// Include malformed objects in result arrays, even in an overwritten array.
	// A rejected file can contain spaces before the signed query. Prose boundaries
	// are unsafe for those entries, so inspect their complete decoded values.
	const containers: ("entries" | "nested" | null)[] = [];
	let field: string | undefined;
	for (const token of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[[\]{}]/gsu)) {
		if (!token[1]) {
			if (token[0] === "[" || token[0] === "{") {
				const entries = token[0] === "[" && (field === "files" || field === "data");
				containers.push(entries ? "entries" : containers.at(-1) ? "nested" : null);
			} else containers.pop();
			field = undefined;
			continue;
		}
		const value: string = JSON.parse(token[1]);
		const parent = containers.at(-1);
		if (!token[2] && (parent === "entries" || (field && resultFields.has(field)))) urls.add(value);
		// A rejected entry can itself be prose around a URL. Check its embedded
		// links too so trailing punctuation cannot become part of a signature.
		const forms = resultLinkForms(value);
		if (!forms) return null;
		for (const form of forms) {
			const signed = form.includes("?") || form.includes("#");
			if (!signed && !form.includes("//")) continue;
			if (!token[2] && parent === "nested" && signed) urls.add(value);
			for (const { start, end } of urlSpans(form)) {
				const url = form.slice(start, end);
				if (!isRegisteredEndpoint(url)) urls.add(url);
			}
		}
		field = token[2] ? value : undefined;
	}
	return [...urls];
}

const resultFields = new Set([
	"file_url",
	"fallback_url",
	"url",
	"last_frame_url",
	"fallback_last_frame_url",
]);

type ResponseRead =
	| { kind: "unsafe" }
	| { kind: "json"; parsed: unknown; urls: string[] }
	| { kind: "other"; length: number; contentType?: string | null };

function readResponse(response: ProviderResponse | undefined, task: boolean): ResponseRead | null {
	if (response?.withhold) return { kind: "unsafe" };
	const body = response?.body;
	if (body == null) return task ? { kind: "unsafe" } : null;
	if (body.length > limits.body || Buffer.byteLength(body) > limits.body) return { kind: "unsafe" };
	const text = typeof body === "string" ? body : new TextDecoder().decode(body);
	// SPEC-upload-activity §6 withholds the whole upload response, including headers.
	if (!task && unsafeUploadText(text)) return { kind: "unsafe" };
	try {
		const parsed: unknown = JSON.parse(text);
		const urls = task ? resultLinks(text) : [];
		return urls ? { kind: "json", parsed, urls } : { kind: "unsafe" };
	} catch {
		// An unreadable task response could conceal a link echoed by a header or ID.
		return task
			? { kind: "unsafe" }
			: { kind: "other", length: Buffer.byteLength(body), contentType: response?.contentType };
	}
}

const contentType = (value: string | null | undefined) => {
	const type = value?.split(";")[0].trim().toLowerCase() ?? "";
	return /^[a-z0-9!#$&^_.+-]{1,64}\/[a-z0-9!#$&^_.+-]{1,64}$/u.test(type) ? type : null;
};

type Excerpt = {
	excerpt: Record<string, string | boolean> | null;
	providerCode: string | null;
	requestId: string | null;
	withheld: boolean;
	truncated: boolean;
	rejected: number;
};

function excerptOf(
	response: Exclude<ResponseRead, { kind: "unsafe" }>,
	allowlist: Allowlist,
	secret: Secrets,
	excerpts: boolean,
): Excerpt {
	const result: Excerpt = {
		excerpt: null,
		providerCode: null,
		requestId: null,
		withheld: false,
		truncated: false,
		rejected: 0,
	};
	if (response.kind === "other") {
		// The provider controls the type too; keep it only when no check would change it, and
		// withhold it, as provider text, once the free-text inputs have left memory.
		let type = contentType(response.contentType);
		if (type && !secret.held) {
			type = null;
			result.withheld = true;
		}
		const checked = type ? redactText(type, secret, { excerpts }) : null;
		if (checked && (checked.withheld || checked.text !== type)) type = null;
		result.excerpt = { bytes: String(response.length), ...(type && { contentType: type }) };
		return result;
	}
	const { entries, truncated } = flatten(response.parsed, allowlist);
	result.truncated = truncated;
	const excerpt: Record<string, string | boolean> = {};
	const codes = new Map<string, string>();
	for (const entry of entries) {
		let kind = entry.kind;
		if (
			entry.pattern === "error" &&
			typeof entry.value === "string" &&
			!codeShape.test(entry.value)
		)
			kind = "text";
		if (kind === "bool") {
			if (typeof entry.value === "boolean") excerpt[entry.path] = entry.value;
			else result.rejected++;
			continue;
		}
		if (kind === "text") {
			if (typeof entry.value !== "string") {
				result.rejected++;
				continue;
			}
			if (!secret.held) {
				result.withheld = true;
				continue;
			}
			const redacted = redactText(entry.value, secret, { excerpts, bytes: limits.excerptText });
			if (redacted.withheld) result.withheld = true;
			else {
				excerpt[entry.path] = redacted.text;
				if (redacted.cut) result.truncated = true;
			}
			continue;
		}
		const value = providerValue(entry.value, kind, secret, excerpts);
		if (value === null) {
			result.rejected++;
			continue;
		}
		excerpt[entry.path] = value;
		if (kind === "code") codes.set(entry.path, value);
		if (kind === "id" && entry.path === "request_id") result.requestId = value;
	}
	result.providerCode =
		codes.get("error.code") ??
		codes.get("error.type") ??
		codes.get("error") ??
		codes.get("code") ??
		null;
	result.excerpt = Object.keys(excerpt).length > 0 ? excerpt : null;
	return result;
}

// ---------------------------------------------------------------------------------------------
// The event.

function checkDetail(value: DetailValue, rule: DetailRule, secret: Secrets) {
	if (rule.kind === "bool") return typeof value === "boolean";
	if (rule.kind === "code") {
		if (typeof value !== "string" || !codeShape.test(value)) return false;
		const checked = redactText(value, secret, { excerpts: false });
		return !checked.withheld && checked.text === value;
	}
	if (rule.kind === "set") return typeof value === "string" && rule.values.includes(value);
	return (
		Number.isSafeInteger(value) && (value as number) >= rule.min && (value as number) <= rule.max
	);
}

const headerSources: readonly Exclude<ProviderRequestSource, "request_id">[] = [
	"x-request-id",
	"x-trace-id",
	"cf-ray",
];

function header(headers: ProviderResponse["headers"], name: string) {
	for (const [key, value] of Object.entries(headers ?? {}))
		if (key.toLowerCase() === name && typeof value === "string") return value;
	return null;
}

const size = (event: StoredEvent) => Buffer.byteLength(JSON.stringify(event));

/**
 * Validate Siluet's typed fields, redact every text field and extract the provider excerpt.
 * Anything that fails is dropped and counted in `rejected`; an unregistered type drops the event.
 */
export function redactEvent(input: RecordInput, context: RedactionContext): Redacted {
	const type = eventTypes.get(input.type);
	if (!type) return { event: null, type: null, rejected: 1 };
	let rejected = 0;
	const reject = <T>(value: T): null => {
		if (value !== null && value !== undefined) rejected++;
		return null;
	};
	const h = input.http;
	const endpoint = h ? endpoints.get(h.endpoint) : undefined;
	const task = endpoint?.kind === "task";
	const response =
		input.response && !endpoint ? { kind: "unsafe" as const } : readResponse(input.response, task);
	const secret = secrets(
		task && response?.kind === "json" && input.sensitive?.resultUrls !== null
			? {
					...input.sensitive,
					// Before resultUrls was split out, urls could contain result links too.
					resultUrls: [
						...(input.sensitive?.resultUrls ?? input.sensitive?.urls ?? []),
						...response.urls,
					],
					urls: input.sensitive?.resultUrls ? input.sensitive.urls : [],
				}
			: input.sensitive,
		context.dataDirectory,
	);
	const unsafe = response?.kind === "unsafe" || !secret.resultsHeld;
	const upload = type.category === "upload";
	const excerpts = !upload;

	const provider =
		input.provider === "poyo" || input.provider === "toapis"
			? input.provider
			: reject(input.provider);
	const model = input.model && modelIds.has(input.model) ? input.model : reject(input.model);
	const operation =
		input.operation && operations.has(input.operation) ? input.operation : reject(input.operation);
	const job = input.ids?.job && uuid.test(input.ids.job) ? input.ids.job : reject(input.ids?.job);
	const request =
		input.ids?.request && uuid.test(input.ids.request)
			? input.ids.request
			: reject(input.ids?.request);
	const providerTask =
		unsafe || input.ids?.providerTask == null
			? null
			: (providerValue(input.ids.providerTask, "id", secret, excerpts) ??
				reject(input.ids.providerTask));
	const a = input.attempt;
	const attempt =
		a &&
		Number.isSafeInteger(a.n) &&
		Number.isSafeInteger(a.of) &&
		a.n >= 1 &&
		a.n <= a.of &&
		a.of <= 100
			? { n: a.n, of: a.of }
			: reject(a);
	const http =
		h &&
		endpoint &&
		(h.status === null || (Number.isSafeInteger(h.status) && h.status >= 100 && h.status <= 599)) &&
		Number.isSafeInteger(h.ms) &&
		h.ms >= 0
			? {
					method: (httpMethods as readonly string[]).includes(h.method) ? h.method : "OTHER",
					endpoint: h.endpoint,
					status: h.status,
					ms: h.ms,
				}
			: reject(h);

	const detail: Record<string, DetailValue> = {};
	for (const [key, value] of Object.entries(input.detail ?? {})) {
		const rule = type.detail[key];
		if (rule && checkDetail(value, rule, secret)) detail[key] = value;
		else rejected++;
	}

	// Losing a malformed copy number would reclassify this event as a
	// standalone upload and bypass the durable assignment check.
	if (upload && input.detail?.copy !== undefined && detail.copy === undefined)
		return { event: null, type, rejected };

	let excerpt: Excerpt | null = null;
	if (input.response && !endpoint) rejected++;
	if (response && endpoint && !unsafe)
		excerpt = excerptOf(response, endpoint.excerpt, secret, excerpts);
	let providerRequest: StoredEvent["ids"]["providerRequest"] = null;
	// An unsafe response may also echo the signature in a request ID header.
	const headers = unsafe ? undefined : input.response?.headers;
	for (const from of headerSources) {
		const value = header(headers, from);
		if (value === null) continue;
		const id = providerValue(value, "id", secret, excerpts);
		if (id) {
			providerRequest = { from, id };
			break;
		}
		rejected++;
	}
	if (!providerRequest && excerpt?.requestId)
		providerRequest = { from: "request_id", id: excerpt.requestId };
	let truncated = excerpt?.truncated ?? false;
	if (excerpt) rejected += excerpt.rejected;
	if ((unsafe || excerpt?.withheld) && "providerTextWithheld" in type.detail)
		detail.providerTextWithheld = true;

	const template = type.summary({ detail, attempt, http });
	const summary = redactText(template, secret, {
		excerpts,
		chars: limits.summary,
		provider: false,
	});
	if (summary.withheld || summary.cut) truncated = true;

	const event: StoredEvent = {
		v: 1,
		at: new Date(context.now).toISOString(),
		level: type.level,
		category: type.category,
		type: input.type,
		summary: summary.withheld ? "Summary withheld." : summary.text,
		provider,
		model,
		operation,
		ids: { runtime: context.runtime, job, request, providerRequest, providerTask },
		attempt,
		http,
		providerCode: excerpt?.providerCode ?? null,
		detail,
		excerpt: excerpt?.excerpt ?? null,
	};
	if (truncated) event.truncated = true;
	// The 4 KiB cap drops excerpt keys from the end.
	while (size(event) > limits.event && event.excerpt) {
		const keys = Object.keys(event.excerpt);
		const last = keys.at(-1);
		if (last !== undefined) delete event.excerpt[last];
		if (keys.length <= 1) event.excerpt = null;
		event.truncated = true;
	}
	if (size(event) > limits.event) return { event: null, type, rejected: rejected + 1 };
	return { event, type, rejected };
}
