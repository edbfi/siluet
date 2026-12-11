import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDiagnosticStore } from "../../db/diagnostic-store";
import { measuring } from "../../db/diagnostic-store.fixture";
import { readLog } from "./log";
import { createDiagnostics, type Diagnostics } from "./recorder";
import type { RecordInput } from "./redaction";

const start = Date.UTC(2026, 11, 10, 12);
const job = "e9224436-13ac-400f-a805-2a7c33beaffa";
let folder: string;
let diagnostics: Diagnostics;
let now: number;

beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "siluet-log-"));
	now = start;
	diagnostics = await open();
});

afterEach(async () => {
	await diagnostics.close();
	await rm(folder, { recursive: true, force: true });
});

const open = (wrap?: ReturnType<typeof measuring>["wrap"]) =>
	createDiagnostics(folder, { clock: { now: () => now }, interval: null, wrap, log: () => {} });
const log = (params: Record<string, string> = {}) =>
	readLog(diagnostics, new URLSearchParams(params));
const ids = (page: Awaited<ReturnType<typeof log>>) => page.events.map(({ id }) => id);
function cursor(value: string | null) {
	if (!value) throw new Error("Missing page cursor");
	return value;
}
const record = (input: RecordInput) => {
	diagnostics.record(input);
	now += 1000;
};

async function recordErrors(count: number) {
	for (let i = 0; i < count; i++) {
		record({ type: "upload.failed", provider: "toapis", ids: { job } });
		if (i % 16 === 15) await diagnostics.flush();
	}
	await diagnostics.flush();
}

test("filters by minimum severity, category, provider, job and inclusive UTC bounds", async () => {
	record({ type: "upload.started", provider: "poyo", ids: { job } });
	record({ type: "upload.attempt.failed", provider: "poyo", ids: { job } });
	record({ type: "upload.failed", provider: "toapis", ids: { job } });
	record({ type: "app.scratch.unremoved" });
	record({ type: "upload.failed", provider: "toapis" });
	await diagnostics.flush();

	expect(ids(await log({ level: "warn" }))).toEqual([5, 4, 3, 2]);
	expect(ids(await log({ level: "error" }))).toEqual([5, 3]);
	expect(ids(await log({ category: "app" }))).toEqual([4]);
	expect(ids(await log({ provider: "poyo" }))).toEqual([2, 1]);
	expect(ids(await log({ job }))).toEqual([3, 2, 1]);
	expect(ids(await log({ from: "2026-12-10T12:00:02" }))).toEqual([5, 4, 3]);
	expect(ids(await log({ from: "2026-12-10" }))).toEqual([5, 4, 3, 2, 1]);
	expect(ids(await log({ from: "2026-12-10T12:00:02+0000" }))).toEqual([5, 4, 3]);
	expect(ids(await log({ to: "2026-12-10T12:00:02+00:00" }))).toEqual([3, 2, 1]);
	expect(
		ids(
			await log({
				level: "warn",
				category: "upload",
				provider: "toapis",
				job,
				from: "2026-12-10T12:00:02.000Z",
				to: "2026-12-10T12:00:02",
			}),
		),
	).toEqual([3]);
	expect(ids(await log({ level: "error", provider: "poyo" }))).toEqual([]);
});

test("a minute-only To includes its last millisecond and preserves the bound when paging", async () => {
	for (const offset of [0, 30_000, 59_999, 60_000]) {
		now = start + offset;
		record({ type: "upload.failed", provider: "toapis" });
	}
	await diagnostics.flush();

	const minute = await log({ to: "2026-12-10T12:00" });
	expect(ids(minute)).toEqual([3, 2, 1]);
	expect(ids(await log({ to: minute.filters.to ?? "" }))).toEqual([3, 2, 1]);
	expect(ids(await log({ to: "2026-12-10T12:00:00Z" }))).toEqual([1]);
	expect(ids(await log({ from: "2026-12-10T12:00" }))).toEqual([4, 3, 2, 1]);
});

test("rejects invalid filters without reflecting raw input or broadening the read", async () => {
	await recordErrors(1);
	const privateInput = "do-not-reflect-this-value";
	const invalid = await log({
		level: privateInput,
		category: "missing",
		provider: "foreign",
		job: privateInput,
		from: "2026-12-10T13:00:00+01:00",
		to: "2026-02-30T00:00Z",
	});
	expect(Object.keys(invalid.errors)).toEqual([
		"level",
		"category",
		"provider",
		"job",
		"from",
		"to",
	]);
	expect(invalid.events).toEqual([]);
	expect(JSON.stringify(invalid)).not.toContain(privateInput);
	expect(await log({ from: "2026-12-10T12:15", to: "2026-12-10T12:00" })).toMatchObject({
		errors: { to: expect.any(String) },
		events: [],
	});
});

test("pages three ways in both directions with concurrent inserts and before taking precedence", async () => {
	await recordErrors(122);
	const filters = { category: "upload", job };
	const first = await log(filters);
	expect(ids(first)).toEqual(Array.from({ length: 50 }, (_, i) => 122 - i));
	expect(first.newer).toBeNull();

	await recordErrors(1);
	const second = await log({
		...filters,
		before: cursor(first.older),
		after: `${diagnostics.generation}.1`,
	});
	expect(ids(second)).toEqual(Array.from({ length: 50 }, (_, i) => 72 - i));
	await recordErrors(1);
	const third = await log({ ...filters, before: cursor(second.older) });
	expect(ids(third)).toEqual(Array.from({ length: 22 }, (_, i) => 22 - i));
	expect(third.older).toBeNull();
	const back = await log({ ...filters, after: cursor(third.newer) });
	expect(ids(back)).toEqual(ids(second));
	const newest = await log({ ...filters, after: cursor(back.newer) });
	expect(ids(newest)).toEqual(ids(first));
	expect(ids(await log({ ...filters, after: cursor(newest.newer) }))).toEqual([124, 123]);
	expect(ids(await log({ before: `${diagnostics.generation}.9007199254740992` }))).toEqual(
		ids(await log()),
	);
	expect(ids(await log({ before: "", after: cursor(back.newer) }))).toEqual(ids(await log()));
});

test("a cursor from before Clear opens the newest page of the new generation", async () => {
	await recordErrors(51);
	const first = await log();
	const cleared = diagnostics.clear();
	const reading = log({ before: cursor(first.older) });
	expect(await cleared).toBe(true);
	expect(await reading).toMatchObject({ notice: "cleared", events: [] });
	await diagnostics.flush();
	expect(await log({ before: cursor(first.older) })).toMatchObject({
		notice: "cleared",
		events: [{ type: "diagnostics.cleared" }],
		older: null,
		newer: null,
	});
});

test("a cursor past the pruned end offers a return to the newest page", async () => {
	await recordErrors(51);
	const first = await log();
	await diagnostics.close();
	const { store } = await openDiagnosticStore(folder);
	if (!store) throw new Error("Missing test store");
	now += 1000;
	await store.use((ops) => ops.prune(now));
	await store.close();
	diagnostics = await open();
	await recordErrors(1);

	expect(await log({ before: cursor(first.older) })).toMatchObject({
		notice: "no-older",
		events: [],
		older: null,
		newer: null,
	});
	expect(ids(await log())).toEqual([52]);
});

test("pages remain readable while writes are paused, and read failures omit driver details", async () => {
	await diagnostics.close();
	const { state, wrap } = measuring();
	diagnostics = await open(wrap);
	await recordErrors(1);
	state.fault = (step) => (step === "insert" ? "fixture write error" : null);
	await recordErrors(1);
	expect(diagnostics.state()).toBe("paused");
	expect(ids(await log())).toEqual([1]);

	state.fault = (step) => (step === "read" ? "/private/driver message" : null);
	expect(await log()).toMatchObject({ notice: "read-failed", events: [] });
	expect(JSON.stringify(await log())).not.toContain("/private/driver");
});

test("uses one eligibility rule for report links and selectors, independently of display filters", async () => {
	const other = "0048e96b-25ab-4b54-b023-b88f4fc7f58d";
	record({ type: "upload.started", provider: "toapis", ids: { job }, detail: { position: 1 } });
	record({
		type: "upload.attempt.failed",
		provider: "toapis",
		ids: { job },
		detail: { position: 1 },
	});
	record({
		type: "upload.failed",
		provider: "toapis",
		ids: { job },
		detail: { position: 2, reason: "quota" },
	});
	record({
		type: "upload.failed",
		provider: "toapis",
		ids: { job },
		detail: { position: 1, reason: "throttled" },
	});
	record({ type: "app.scratch.unremoved", ids: { job } });
	record({
		type: "upload.waiting",
		provider: "poyo",
		ids: { job: other },
		detail: { wait: "line" },
	});
	await diagnostics.flush();

	const generation = diagnostics.generation;
	const filtered = { job, category: "app", provider: "poyo", level: "error", from: "2026-12-11" };
	const selected = await log({ ...filtered, report: `${generation}.2` });
	expect(selected.events).toEqual([]);
	expect(selected.report).toMatchObject({
		text: expect.stringMatching(
			/upload\.started.*upload\.attempt\.failed.*upload\.failed.*throttled/su,
		),
	});
	expect(JSON.stringify(selected.report)).not.toContain("quota");
	expect(JSON.stringify(selected.report)).not.toContain("scratch");
	expect(await log({ ...filtered, report: "latest" })).toMatchObject({
		report: { text: expect.stringContaining("Siluet reason: throttled") },
	});
	expect((await log({ job })).reportIds).toEqual(
		Object.fromEntries([1, 2, 3, 4].map((id) => [id, `${generation}.${id}`])),
	);
	expect(await diagnostics.jobsWithReports([job, other])).toEqual([job]);
	expect((await log({ job: other, report: "latest" })).report).toBe("no-problem");
	const unavailable: Record<string, string>[] = [
		{ job, report: `${generation}.5` },
		{ job: other, report: `${generation}.4` },
		{ job: "invalid", report: `${generation}.4` },
		{ job, report: `${generation}.9007199254740992` },
		{ report: "latest" },
	];
	for (const params of unavailable) expect((await log(params)).report).toBe("unavailable");

	const clearing = diagnostics.clear();
	const reading = log({ job, report: `${generation}.4` });
	expect(await clearing).toBe(true);
	expect((await reading).report).toBe("unavailable");
	expect(await diagnostics.jobsWithReports([job])).toEqual([]);
	expect((await log({ job, report: "latest" })).report).toBe("no-events");
});

test("correlates a provider report without a job by request and handles a pruned anchor", async () => {
	const request = crypto.randomUUID();
	record({ type: "upload.started", provider: "toapis", ids: { request } });
	record({ type: "upload.attempt.failed", provider: "toapis", ids: { request } });
	record({ type: "upload.failed", provider: "poyo", detail: { reason: "quota" } });
	record({ type: "upload.failed", provider: "toapis", ids: { request } });
	await diagnostics.flush();
	const selector = `${diagnostics.generation}.2`;
	expect((await log({ report: selector })).report).toMatchObject({
		text: expect.stringMatching(/upload\.started.*upload\.attempt\.failed.*upload\.failed/su),
	});
	expect(JSON.stringify((await log({ report: selector })).report)).not.toContain("quota");

	await diagnostics.close();
	const { store } = await openDiagnosticStore(folder);
	if (!store) throw new Error("Missing test store");
	await store.use((ops) => ops.prune(start + 3000));
	await store.close();
	diagnostics = await open();
	expect((await log({ report: selector })).report).toBe("unavailable");
	expect((await log({ report: `${diagnostics.generation}.4` })).report).toMatchObject({
		text: expect.stringContaining("upload.failed"),
	});
});

test("a shutdown between upload attempts reports the last request for that file", async () => {
	const provider = "toapis";
	const endpoint = "https://toapis.com/v1/uploads/images";
	for (const position of [1, 2]) {
		record({
			type: "upload.attempt.failed",
			provider,
			ids: { job },
			attempt: { n: 1, of: 6 },
			detail: { position, reason: "throttled", timeoutMs: 60_000 },
			http: { method: "POST", endpoint, status: 429, ms: 500 },
			response: { headers: { "x-request-id": `file-${position}` }, body: "{}" },
		});
	}
	for (const withheld of [false, true]) {
		record({
			type: "upload.failed",
			provider,
			ids: { job },
			detail: { position: 1, reason: "shutdown", providerTextWithheld: withheld },
		});
		await diagnostics.flush();
		const { report } = await log({ job, report: "latest" });
		if (!report || typeof report === "string") throw new Error("Missing shutdown report");
		expect(report.text).toContain("Siluet reason: shutdown");
		expect(report.text).toContain(`Method: POST · Endpoint: ${endpoint}`);
		expect(report.text).toContain("Last HTTP status: 429");
		expect(report.text).toContain("Attempts: 1 of 6");
		expect(report.text).not.toContain("file-2");
		if (withheld) expect(report.text).not.toContain("file-1");
		else expect(report.text).toContain("Provider request ID (x-request-id): file-1");
	}
});

test.each([false, true])(
	"expiry reports the successful retry with withholding %s",
	async (withheld) => {
		const provider = "toapis";
		const endpoint = "https://toapis.com/v1/uploads/images";
		record({
			type: "upload.attempt.failed",
			provider,
			ids: { job },
			attempt: { n: 1, of: 6 },
			detail: { position: 1, reason: "throttled" },
			http: { method: "POST", endpoint, status: 429, ms: 500 },
			response: { headers: { "x-request-id": "old-attempt" }, body: "{}" },
		});
		record({
			type: "upload.succeeded",
			provider,
			ids: { job },
			attempt: { n: 2, of: 6 },
			detail: { position: 1, outcome: "stored" },
			http: { method: "POST", endpoint, status: 200, ms: 250 },
			response: { headers: { "x-request-id": "stored-copy" }, body: "{}" },
		});
		record({
			type: "upload.failed",
			provider,
			ids: { job },
			detail: { position: 1, reason: "expired", providerTextWithheld: withheld },
		});
		await diagnostics.flush();
		for (const selector of ["latest", `${diagnostics.generation}.3`]) {
			const { report } = await log({ job, report: selector });
			if (!report || typeof report === "string") throw new Error("Missing expiry report");
			expect(report.text).toContain("Siluet reason: expired");
			expect(report.text).toContain("Last HTTP status: 200");
			expect(report.text).toContain("Attempts: 2 of 6");
			expect(report.text).toContain(`Method: POST · Endpoint: ${endpoint}`);
			expect(report.text).not.toContain("old-attempt");
			if (withheld) expect(report.text).not.toContain("stored-copy");
			else expect(report.text).toContain("Provider request ID (x-request-id): stored-copy");
		}
	},
);
