import { expect, test } from "bun:test";
import manifest from "#studio-manifest";
import type { DiagnosticEvent, DiagnosticProvider } from "../../../shared/diagnostics/event";
import { redactEvent } from "./redaction";
import { buildReport, relatedEvents } from "./report";

const start = Date.UTC(2026, 11, 8, 21, 31, 2, 120);
const clock = { now: () => Date.UTC(2026, 11, 8, 21, 40, 5) };
const endpoint = "https://toapis.com/v1/uploads/images";
const poyoEndpoint = "https://api.poyo.ai/api/common/upload/stream";
const type = "upload.started";
const key = "sk-private-KEYMARKER-diagnostics";
const prompt = "PROMPTMARKER washed over the harbour in moonlight";
const filename = "FILEMARKER-private.png";
const path = "/home/creator/PATHMARKER/private";

function upload(
	id: number,
	eventType: string,
	provider: DiagnosticProvider = "toapis",
	header?: "x-request-id" | "cf-ray",
): DiagnosticEvent {
	const { event } = redactEvent(
		{
			type: eventType,
			provider,
			model: provider === "toapis" ? "doubao-seedream-5-5" : "gpt-image-2",
			operation: provider === "toapis" ? "edit" : null,
			attempt: { n: eventType === type ? 1 : 6, of: 6 },
			detail: {
				position: 1,
				files: 2,
				mime: "image/png",
				width: 4096,
				height: 4096,
				bytes: 18_204_331,
				requestStartedAt: eventType === type ? start : start + 10_400,
				...(eventType !== type && {
					bytesRead: 18_204_331,
					reason: provider === "toapis" ? "http-5xx" : "throttled",
				}),
			},
			...(eventType !== type && {
				http: {
					method: "POST",
					endpoint: provider === "toapis" ? endpoint : poyoEndpoint,
					status: provider === "toapis" ? 504 : 429,
					ms: 56_000,
				},
				sensitive: { credential: key, texts: [prompt], filenames: [filename] },
				response: {
					headers: header ? { [header]: "provider-fixture-123" } : {},
					body: JSON.stringify({
						error: {
							...(provider === "toapis" && { code: "service_error" }),
							type: provider === "toapis" ? "toapis_error" : "rate_limit_error",
							message: "upstream timeout",
						},
					}),
				},
			}),
		},
		{ now: start + (id - 1) * 60_000, runtime: "runtime", dataDirectory: path },
	);
	if (!event) throw new Error("Missing fixture event");
	return { id, ...event };
}

test("renders the ToAPIs upload report as plain UTC text with a labeled provider request ID", () => {
	const first = upload(1, type);
	const anchor = upload(2, "upload.failed", "toapis", "x-request-id");
	const timeline = relatedEvents(anchor, first, anchor, [], 1);
	expect(buildReport(anchor, first, timeline, clock)).toEqual({
		filename: "siluet-report-toapis-20261208T214005Z.txt",
		text: `Siluet provider support report
Generated: 2026-12-08T21:40:05Z (UTC)
Siluet ${manifest.version} · Bun ${Bun.version} · ${process.platform} ${process.arch}

Problem
  Summary: Attempt 6 of 6 · HTTP 504 after 56.0 s · http-5xx · upload stopped
  Provider: ToAPIs
  Method: POST · Endpoint: https://toapis.com/v1/uploads/images
  Model: doubao-seedream-5-5 · Operation: edit
  Started: 2026-12-08T21:31:02.120Z · Last attempt: 2026-12-08T21:31:12.520Z
  Attempts: 6 of 6 · Timeout: not reported
  Last HTTP status: 504 · Last attempt took 56.0 s
  Provider request ID (x-request-id): provider-fixture-123
  Provider task ID: not reported
  Error code: service_error · Provider reason: not reported
  Siluet reason: http-5xx
  File: image/png · 4096 × 4096 · 18,204,331 bytes · 18,204,331 read by the transfer

Provider response (excerpt, redacted)
  error.code: service_error
  error.type: toapis_error
  error.message (provider text): upstream timeout

Related events (UTC, oldest first; none omitted)
  2026-12-08 21:31:02.120  info   upload.started         File in slot 1 · image/png · 18,204,331 bytes
  2026-12-08 21:32:02.120  error  upload.failed          Attempt 6 of 6 · HTTP 504 after 56.0 s · http-5xx · upload stopped

Prompt (included by you)
  not included

Siluet withheld: API key, prompt text it recognized (unless you included the prompt), file names, local paths, hosts, signed and hosted URLs.
Siluet hides keys, links and paths it recognizes, but can miss a secret with no recognizable shape.
Read this report before you send it. Siluet has not sent it anywhere.
`,
	});
});

test("labels a Poyo.ai 429 with its cf-ray and prints missing IDs as not reported", () => {
	const first = upload(1, type, "poyo");
	for (const header of ["cf-ray", undefined] as const) {
		const anchor = upload(2, "upload.failed", "poyo", header);
		const report = buildReport(anchor, first, relatedEvents(anchor, first, anchor, [], 1), clock);
		expect(report).toEqual({
			filename: "siluet-report-poyo-20261208T214005Z.txt",
			text: `Siluet provider support report
Generated: 2026-12-08T21:40:05Z (UTC)
Siluet ${manifest.version} · Bun ${Bun.version} · ${process.platform} ${process.arch}

Problem
  Summary: Attempt 6 of 6 · HTTP 429 after 56.0 s · throttled · upload stopped
  Provider: Poyo.ai
  Method: POST · Endpoint: https://api.poyo.ai/api/common/upload/stream
  Model: gpt-image-2 · Operation: not reported
  Started: 2026-12-08T21:31:02.120Z · Last attempt: 2026-12-08T21:31:12.520Z
  Attempts: 6 of 6 · Timeout: not reported
  Last HTTP status: 429 · Last attempt took 56.0 s
  Provider request ID${header ? " (cf-ray): provider-fixture-123" : ": not reported"}
  Provider task ID: not reported
  Error code: rate_limit_error · Provider reason: not reported
  Siluet reason: throttled
  File: image/png · 4096 × 4096 · 18,204,331 bytes · 18,204,331 read by the transfer

Provider response (excerpt, redacted)
  error.type: rate_limit_error
  error.message (provider text): upstream timeout

Related events (UTC, oldest first; none omitted)
  2026-12-08 21:31:02.120  info   upload.started         File in slot 1 · image/png · 18,204,331 bytes
  2026-12-08 21:32:02.120  error  upload.failed          Attempt 6 of 6 · HTTP 429 after 56.0 s · throttled · upload stopped

Prompt (included by you)
  not included

Siluet withheld: API key, prompt text it recognized (unless you included the prompt), file names, local paths, hosts, signed and hosted URLs.
Siluet hides keys, links and paths it recognizes, but can miss a secret with no recognizable shape.
Read this report before you send it. Siluet has not sent it anywhere.
`,
		});
	}
});

test("uses a second pattern pass on report text and keeps typed endpoint templates and IDs", () => {
	const anchor = upload(2, "upload.failed", "toapis", "x-request-id");
	const lateMarkers = [
		"Bearer REDACTME",
		"https://private.test/object?signature=SIGNATUREMARKER",
		"/home/other/OTHERPATH",
		"EMAILMARKER@private.test",
	];
	anchor.summary = `Provider refused ${lateMarkers.join(" ")}`;
	anchor.excerpt = {
		...anchor.excerpt,
		"error.message": `Provider echoed ${lateMarkers.join(" ")}`,
	};
	const report = buildReport(anchor, anchor, relatedEvents(anchor, anchor, anchor, [], 0), clock);
	for (const marker of ["REDACTME", "SIGNATUREMARKER", "OTHERPATH", "EMAILMARKER"])
		expect(report.text).not.toContain(marker);
	expect(report.text).toContain(endpoint);
	expect(report.text).toContain("provider-fixture-123");
});

test("keeps the anchor, start and later terminal event within both timeline bounds", () => {
	const first = upload(1, type);
	const anchor = upload(31, "upload.attempt.failed");
	const terminal = upload(33, "upload.failed");
	const earlier = Array.from({ length: 19 }, (_, i) => upload(30 - i, "upload.attempt.failed"));
	const rows = relatedEvents(anchor, first, terminal, earlier, 30);
	expect(rows.events.map(({ id }) => id)).toEqual([
		1,
		...Array.from({ length: 17 }, (_, i) => i + 14),
		31,
		33,
	]);
	expect(rows.omitted).toBe(12);
	expect(buildReport(anchor, first, rows, clock).text).toContain("12 earlier events omitted");

	for (const row of earlier) row.excerpt = { "error.message": "界".repeat(1100) };
	const bytes = relatedEvents(anchor, first, terminal, earlier, 30);
	expect(bytes.events.map(({ id }) => id)).toEqual([1, 28, 29, 30, 31, 33]);
	expect(bytes.omitted).toBe(26);
	expect(buildReport(anchor, first, bytes, clock).text).toContain("26 earlier events omitted");
});

test("legacy rows retain HTTP and elapsed facts without a synthesized request time or timer name", () => {
	const first = upload(1, type);
	const anchor = upload(2, "upload.failed", "toapis");
	delete first.detail.requestStartedAt;
	delete anchor.detail.requestStartedAt;
	anchor.detail.timeoutMs = 60_000;
	const report = buildReport(anchor, first, relatedEvents(anchor, first, anchor, [], 1), clock);
	expect(report.text).toContain("Started: not reported · Last attempt: not reported");
	expect(report.text).toContain("Timeout: 60 s (timer not reported)");
	expect(report.text).toContain("Last HTTP status: 504 · Last attempt took 56.0 s");
});

test("labels the terminal timer even when an earlier request supplies the HTTP facts", () => {
	const first = upload(1, type);
	const request = upload(2, "upload.attempt.failed", "toapis");
	const anchor = upload(3, "upload.failed", "toapis");
	anchor.http = null;
	anchor.attempt = null;
	anchor.detail = { reason: "dns", sent: false, timeoutKind: "dns", timeoutMs: 30_000 };
	request.detail.timeoutKind = "receipt";
	request.detail.timeoutMs = 56_000;
	const report = buildReport(
		anchor,
		first,
		relatedEvents(anchor, first, anchor, [request], 2),
		clock,
		request,
	);
	expect(report.text).toContain("Timeout: DNS lookup (30 s)");
	expect(report.text).toContain("Last HTTP status: 504 · Last attempt took 56.0 s");
	expect(report.text).not.toContain("receipt (56 s)");
});
