import {
	type Category,
	type DetailValue,
	httpMethods,
	type Level,
} from "../../../shared/diagnostics/event";
import { endpointRoutes, pageRoutes } from "../../http/admission";

/**
 * Each detail key's closed set, integer range or boolean (SPEC-diagnostics, "Registry"). A
 * `code` is a code-like value Siluet produces, such as an error's class name: it must match
 * `^[A-Za-z0-9_.-]{1,64}$` and come through redaction unchanged.
 */
export type DetailRule =
	| { kind: "set"; values: readonly string[] }
	| { kind: "int"; min: number; max: number }
	| { kind: "bool" }
	| { kind: "code" };

export type SummaryInput = {
	detail: Readonly<Record<string, DetailValue>>;
	attempt: { n: number; of: number } | null;
	http: { status: number | null; ms: number } | null;
};

export type EventType = {
	level: Level;
	category: Category;
	summary: (input: SummaryInput) => string;
	detail: Readonly<Record<string, DetailRule>>;
};

const set = (...values: string[]): DetailRule => ({ kind: "set", values });
const int = (min: number, max = Number.MAX_SAFE_INTEGER): DetailRule => ({ kind: "int", min, max });
const bool: DetailRule = { kind: "bool" };
const code: DetailRule = { kind: "code" };
const ms = int(0, 2 ** 31 - 1);

// Grouped digits never read as a phone number to the pattern pass.
const count = (value: DetailValue) =>
	typeof value === "number" ? value.toLocaleString("en-US") : "?";
const seconds = (value: number) => `${(value / 1000).toFixed(1)} s`;

// SPEC-diagnostics "Upload events"; SPEC-upload-activity §6 owns when they fire.
const uploadDetail = {
	role: set(
		...Array.from({ length: 9 }, (_, i) => [`@Image${i + 1}`, `reference image ${i + 1}`]).flat(),
		...Array.from({ length: 7 }, (_, i) =>
			["frontal view", "angle 1", "angle 2", "angle 3"].map((view) => `@Element${i + 1} ${view}`),
		).flat(),
	),
	mime: set("image/jpeg", "image/png", "image/webp", "image/gif", "audio/wav", "video/mp4"),
	phase: set("connect", "send", "receipt", "validate"),
	outcome: set("unsent", "stored", "unusable", "unknown", "rejected"),
	reason: set(
		"dns",
		"connect",
		"stall",
		"receipt",
		"ceiling",
		"reset",
		"http-5xx",
		"cloudflare",
		"throttled",
		"body-read",
		"validation",
		"authorization",
		"quota",
		"shutdown",
		"interrupted",
		"expired",
		"cancelled",
		"stage-changed",
		// SPEC-upload-activity §5: a lost acknowledgement (row 5), a contradictory receipt or
		// envelope (row 1), a transport-policy violation (row 1), an unknown status (rows 9 and
		// 12), an HTTP or business 408, confirmed storage that is unusable (row 11), and the
		// file's 90-minute cap.
		"acknowledgement",
		"contradictory",
		"policy",
		"status",
		"timeout",
		"unusable",
		"cap",
	),
	wait: set("line", "window", "hold", "backoff"),
	position: int(1, 1000),
	copy: int(0),
	files: int(1, 1000),
	bytes: int(0),
	bytesRead: int(0),
	width: int(1, 1_000_000),
	height: int(1, 1_000_000),
	// Date's upper bound keeps every accepted timestamp convertible to UTC.
	requestStartedAt: int(0, 8.64e15),
	timeoutKind: set("dns", "connect", "stall", "receipt", "ceiling"),
	timeoutMs: ms,
	retryInMs: ms,
	retryAfterMs: ms,
	// SPEC-upload-activity §5: of a file's 5 retries, the ones its terminal event says it used.
	retriesUsed: int(0, 5),
	resolveMs: ms,
	firstPullMs: ms,
	sendMs: ms,
	receiptMs: ms,
	providerTextWithheld: bool,
	sent: bool,
} satisfies Record<string, DetailRule>;

function file({ detail }: SummaryInput) {
	// URL slots can precede a file, so its slot is not its upload ordinal.
	const parts = [`File in slot ${count(detail.position)}`];
	if (typeof detail.role === "string") parts.push(detail.role);
	if (typeof detail.copy === "number") parts.push(`copy ${count(detail.copy)}`);
	if (typeof detail.mime === "string") parts.push(detail.mime);
	if (typeof detail.bytes === "number") parts.push(`${count(detail.bytes)} bytes`);
	return parts.join(" · ");
}

function attempt(input: SummaryInput, ending: string) {
	const { attempt, http, detail } = input;
	// An unnumbered event is a never-sent attempt only when it says so; otherwise a stop
	// between attempts, which names its file.
	const parts = [
		attempt
			? `Attempt ${attempt.n} of ${attempt.of}`
			: detail.sent === false
				? "An attempt that was never sent"
				: file(input),
	];
	if ((attempt || detail.sent === false) && typeof detail.copy === "number")
		parts.push(`slot ${count(detail.position)} · copy ${count(detail.copy)}`);
	if ((attempt || detail.sent === false) && typeof detail.role === "string")
		parts.push(detail.role);
	if (http?.status != null) parts.push(`HTTP ${http.status} after ${seconds(http.ms)}`);
	else if (http) parts.push(`no response after ${seconds(http.ms)}`);
	if (typeof detail.reason === "string") parts.push(detail.reason);
	parts.push(ending);
	return parts.join(" · ");
}

const waits: Record<string, string> = {
	line: "waiting in line",
	window: "waiting for the provider's rate window",
	hold: "waiting for a provider hold",
	backoff: "waiting to retry",
};

// SPEC-diagnostics "App events": `handleError`, the outer `catch` in `handle` and the console
// sites. The route stays out of the summary, where the path pattern would hide it.
const fixed = (level: Level, sentence: string): EventType => ({
	level,
	category: "app",
	detail: {},
	summary: () => sentence,
});
const appEvents: [string, EventType][] = [
	[
		"app.request.failed",
		{
			level: "error",
			category: "app",
			detail: {
				hook: set("handleError", "handle"),
				route: set(...pageRoutes, ...endpointRoutes),
				method: set(...httpMethods, "OTHER"),
				status: int(100, 599),
				error: code,
				code,
			},
			summary: ({ detail }) => {
				const method = detail.method && detail.method !== "OTHER" ? ` ${detail.method}` : "";
				const error = typeof detail.error === "string" ? ` (${detail.error})` : "";
				const article = method === " OPTIONS" ? "An" : "A";
				return `${article}${method} request failed with HTTP ${detail.status ?? 500}${error}.`;
			},
		},
	],
	[
		"app.setup.announced",
		fixed(
			"info",
			"The studio is waiting for setup. The setup link and claim token are on the console.",
		),
	],
	[
		"app.storage.check-failed",
		fixed("error", "The studio could not check its storage while waiting for setup."),
	],
	["app.runtime.close-failed", fixed("error", "The studio could not close cleanly.")],
	[
		"app.scratch.unremoved",
		fixed("warn", "A leftover video scratch file could not be removed. The next start retries it."),
	],
	["app.batch.interrupted", fixed("error", "An image batch's dispatch was interrupted.")],
];

export const eventTypes: ReadonlyMap<string, EventType> = new Map<string, EventType>([
	["upload.started", { level: "info", category: "upload", detail: uploadDetail, summary: file }],
	[
		"upload.attempt.failed",
		{
			level: "warn",
			category: "upload",
			detail: uploadDetail,
			summary: (input) =>
				attempt(
					input,
					typeof input.detail.retryInMs === "number"
						? `retry in ${seconds(input.detail.retryInMs)}`
						: "retrying",
				),
		},
	],
	[
		"upload.waiting",
		{
			level: "info",
			category: "upload",
			detail: uploadDetail,
			summary: (input) => `${file(input)} · ${waits[String(input.detail.wait)] ?? "waiting"}`,
		},
	],
	[
		"upload.succeeded",
		{
			level: "info",
			category: "upload",
			detail: uploadDetail,
			summary: (input) => `${file(input)} · uploaded`,
		},
	],
	[
		"upload.failed",
		{
			level: "error",
			category: "upload",
			detail: uploadDetail,
			summary: (input) =>
				input.detail.reason === "cancelled"
					? `${file(input)} · cancelled before upload`
					: input.detail.reason === "stage-changed" && !input.attempt
						? input.detail.outcome === "unknown"
							? `${file(input)} · staged file changed before retry · earlier upload uncertain`
							: `${file(input)} · staged file changed before upload`
						: attempt(input, "upload stopped"),
		},
	],
	...appEvents,
	[
		"diagnostics.dropped",
		{
			level: "warn",
			category: "diagnostics",
			detail: {
				info: int(0),
				warn: int(0),
				error: int(0),
				rejected: int(0),
				firstAtMs: int(0),
				lastAtMs: int(0),
			},
			summary: ({ detail }) => {
				const events =
					Number(detail.info ?? 0) + Number(detail.warn ?? 0) + Number(detail.error ?? 0);
				return `Diagnostics dropped ${count(events)} events and ${count(detail.rejected ?? 0)} values.`;
			},
		},
	],
	[
		"diagnostics.reset",
		{
			level: "warn",
			category: "diagnostics",
			detail: { reason: set("not-a-database", "corrupt", "quick-check", "user-version") },
			summary: ({ detail }) =>
				`Diagnostics were reset because the store was damaged (${detail.reason}).`,
		},
	],
	[
		"diagnostics.cleared",
		{
			level: "info",
			category: "diagnostics",
			detail: {},
			summary: () => "Diagnostics were cleared.",
		},
	],
]);

/** Only `upload` errors and `diagnostics.*` skip the rate limit. */
export const rateExempt = (type: EventType) =>
	type.category === "diagnostics" || (type.category === "upload" && type.level === "error");
