import manifest from "#studio-manifest";
import type { DiagnosticEvent } from "../../../shared/diagnostics/event";
import { redactPatterns } from "../../../shared/diagnostics/patterns";
import {
	promptHeading,
	type ReportView,
	reportWarning,
	type SupportReport,
} from "../../../shared/diagnostics/report";
import { providerNames } from "../../../shared/settings/categories";
import { type CopyIndex, eventCopy, type ReportCopy } from "../../db/diagnostic-copies";
import type { StoreOps } from "../../db/diagnostic-store";
import { endpoints, isRegisteredEndpoint } from "./endpoints";
import type { Clock } from "./recorder";

const reportRows = 20;
const reportBytes = 16 * 1024;
const absent = "not reported";
const pattern = (value: string) => redactPatterns(value, { keep: isRegisteredEndpoint });
const groupedCount = (value: number) => value.toLocaleString("en-US");
const timerNames: Readonly<Record<string, string>> = {
	dns: "DNS lookup",
	connect: "connect",
	stall: "send stall",
	receipt: "receipt",
	ceiling: "attempt ceiling",
};

function requestTime(event: DiagnosticEvent) {
	const { requestStartedAt } = event.detail;
	return typeof requestStartedAt === "number"
		? (new Date(requestStartedAt).toJSON() ?? absent)
		: absent;
}

function timeout({ timeoutKind, timeoutMs }: DiagnosticEvent["detail"]) {
	if (typeof timeoutMs !== "number") return absent;
	const name = typeof timeoutKind === "string" ? timerNames[timeoutKind] : undefined;
	const duration = `${timeoutMs / 1000} s`;
	return name ? `${name} (${duration})` : `${duration} (timer not reported)`;
}

export type ReportSelector = "latest" | { generation: string; id: number };
export async function selectReport(
	ops: StoreOps,
	copies: CopyIndex,
	generation: string,
	job: string | undefined,
	selector: ReportSelector,
	clock: Clock,
): Promise<ReportView> {
	if (selector === "latest") {
		if (!job) return "unavailable";
	} else if (selector.generation !== generation) return "unavailable";

	const anchor = await ops.reportAnchor(
		copies,
		job,
		selector === "latest" ? undefined : selector.id,
	);
	if (!anchor) {
		if (selector !== "latest") return "unavailable";
		return (await ops.page({ copies, job, limit: 1 })).length ? "no-problem" : "no-events";
	}
	const { first, terminal, earlier, count, lastRequest } = await ops.reportTimeline(
		copies,
		anchor,
		reportRows - 1,
	);
	return buildReport(
		anchor,
		first,
		relatedEvents(anchor, first, terminal, earlier, count),
		clock,
		lastRequest,
		eventCopy(copies, anchor)?.assignment,
	);
}

export function relatedEvents(
	anchor: DiagnosticEvent,
	first: DiagnosticEvent,
	terminal: DiagnosticEvent | undefined,
	earlier: DiagnosticEvent[],
	count: number,
) {
	const kept = new Map<number, DiagnosticEvent>();
	let bytes = 0;
	function keep(event: DiagnosticEvent) {
		if (kept.has(event.id)) return true;
		// Include separators in the UTF-8 envelope budget. Each required stored event is <= 4 KiB.
		const size = Buffer.byteLength(JSON.stringify(event)) + 1;
		if (kept.size === reportRows || bytes + size > reportBytes) return false;
		kept.set(event.id, event);
		bytes += size;
		return true;
	}
	keep(anchor);
	keep(first);
	if (terminal) keep(terminal);
	for (const event of earlier) if (!keep(event)) break;

	const events = [...kept.values()].sort((a, b) => a.id - b.id);
	return { events, omitted: count - events.filter((event) => event.id < anchor.id).length };
}

function excerptLines(anchor: DiagnosticEvent) {
	const allowed = anchor.http && endpoints.get(anchor.http.endpoint)?.excerpt;
	const lines = Object.entries(anchor.excerpt ?? {}).map(([path, value]) => {
		const kind = allowed?.[path.replace(/\.\d+(?=\.|$)/gu, ".*")];
		// The ToAPIs upload's string error can be either a checked code or provider text.
		const text =
			typeof value === "string" &&
			(kind === "text" || !kind || (path === "error" && !/^[A-Za-z0-9_.-]{1,64}$/u.test(value)));
		return `  ${path}${text ? " (provider text)" : ""}: ${text ? pattern(value) : value}`;
	});
	if (anchor.detail.providerTextWithheld) lines.push("  Provider text withheld.");
	if (anchor.truncated) lines.push("  Some details were shortened.");
	return lines.length ? lines : [`  ${absent}`];
}

export function buildReport(
	anchor: DiagnosticEvent,
	first: DiagnosticEvent,
	timeline: ReturnType<typeof relatedEvents>,
	clock: Clock,
	lastRequest: DiagnosticEvent = anchor,
	copy?: ReportCopy["assignment"],
): SupportReport {
	const generated = new Date(clock.now()).toISOString().replace(/\.\d{3}Z$/u, "Z");
	const { detail } = anchor;
	const { attempt, http } = lastRequest;
	const response = detail.providerTextWithheld ? anchor : lastRequest;
	const request = response.ids.providerRequest;
	const { bytesRead } = lastRequest.detail;
	const started = first.type === "upload.started" ? requestTime(first) : absent;
	const timer = timeout(typeof detail.timeoutMs === "number" ? detail : lastRequest.detail);
	const provider = anchor.provider;
	const file = [
		detail.mime,
		typeof detail.width === "number" &&
			typeof detail.height === "number" &&
			`${detail.width} × ${detail.height}`,
		typeof detail.bytes === "number" && `${groupedCount(detail.bytes)} bytes`,
		typeof bytesRead === "number" && `${groupedCount(bytesRead)} read by the transfer`,
	]
		.filter(Boolean)
		.join(" · ");
	const { events, omitted } = timeline;
	const related = events.map(
		(event) =>
			`  ${event.at.replace("T", " ").slice(0, -1)}  ${event.level.padEnd(5)}  ${event.type.padEnd(21)}  ${pattern(event.summary)}`,
	);

	return {
		filename: `siluet-report-${provider}-${generated.replace(/[:-]/gu, "")}.txt`,
		text: [
			"Siluet provider support report",
			`Generated: ${generated} (UTC)`,
			`Siluet ${manifest.version} · Bun ${Bun.version} · ${process.platform} ${process.arch}`,
			"",
			"Problem",
			`  Summary: ${pattern(anchor.summary)}`,
			`  Provider: ${provider ? providerNames[provider] : absent}`,
			`  Method: ${http?.method ?? absent} · Endpoint: ${http?.endpoint ?? absent}`,
			`  Model: ${anchor.model ?? absent} · Operation: ${anchor.operation ?? absent}`,
			`  Started: ${started} · Last attempt: ${requestTime(lastRequest)}`,
			`  Attempts: ${attempt ? `${attempt.n} of ${attempt.of}` : absent} · Timeout: ${timer}`,
			`  Last HTTP status: ${http?.status ?? absent} · Last attempt took ${http ? `${(http.ms / 1000).toFixed(1)} s` : absent}`,
			`  Provider request ID${request ? ` (${request.from})` : ""}: ${request?.id ?? absent}`,
			`  Provider task ID: ${anchor.ids.providerTask ?? absent}`,
			`  Error code: ${response.providerCode ?? absent} · Provider reason: ${response.excerpt?.["error.reason"] ?? absent}`,
			`  Siluet reason: ${detail.reason ?? absent}`,
			`  File: ${file || absent}`,
			...(copy
				? [
						`  Slot ${copy.file} · Copy ${copy.copy}${copy.replacement ? ` · Replacement reason: ${copy.replacement}` : ""}`,
						`  Upload outcome: ${copy.outcome} · Uncertain attempts: ${copy.uncertain} · Retries used: ${copy.retries_used}`,
					]
				: []),
			"",
			"Provider response (excerpt, redacted)",
			...excerptLines(response),
			"",
			`Related events (UTC, oldest first; ${omitted ? `${omitted} earlier ${omitted === 1 ? "event" : "events"} omitted` : "none omitted"})`,
			...related,
			"",
			`${promptHeading}  not included`,
			"",
			"Siluet withheld: API key, prompt text it recognized (unless you included the prompt), file names, local paths, hosts, signed and hosted URLs.",
			reportWarning,
			"Read this report before you send it. Siluet has not sent it anywhere.",
			"",
		].join("\n"),
	};
}
