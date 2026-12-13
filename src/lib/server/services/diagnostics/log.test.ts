import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDiagnosticStore, storeLimits } from "../../db/diagnostic-store";
import { measuring } from "../../db/diagnostic-store.fixture";
import { readLog } from "./log";
import { createDiagnostics, type Diagnostics, recorderLimits } from "./recorder";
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

test("Jobs finds a queued terminal report at a batch boundary even with a drop notice", async () => {
	const other = crypto.randomUUID();
	for (let i = 0; i < 61; i++)
		diagnostics.record({ type: "upload.started", provider: "toapis", ids: { job: other } });
	for (let i = 0; i < 3; i++)
		diagnostics.record({ type: "upload.failed", provider: "toapis", ids: { job: other } });
	diagnostics.record({ type: "upload.failed", provider: "toapis", ids: { job } });
	expect(await diagnostics.jobsWithReports([crypto.randomUUID()])).toEqual([]);
	expect(await diagnostics.page()).toEqual([]);

	expect(await diagnostics.jobsWithReports([job])).toEqual([job]);
	expect(
		(await diagnostics.page()).filter(({ type }) => type === "diagnostics.dropped"),
	).toHaveLength(1);
	const page = await log({ job, report: "latest" });
	expect(page.report).toMatchObject({ text: expect.stringContaining("upload stopped") });
	const failure = page.events.find(({ type }) => type === "upload.failed");
	expect(failure).toBeDefined();
	const selected = page.reportIds[failure?.id ?? 0];
	expect((await log({ job, report: selected })).report).toEqual(page.report);
	expect((await log({ job: other, report: selected })).report).toBe("unavailable");
});

test("Jobs finds a preexisting report behind an active flush even as the queue refills", async () => {
	await diagnostics.close();
	const other = crypto.randomUUID();
	let inserts = 0;
	let refilling = true;
	diagnostics = await open((connection) => ({
		...connection,
		transaction(step, work) {
			if (step === "insert" && refilling) {
				inserts++;
				for (let i = 0; i <= storeLimits.insertBatch; i++)
					diagnostics.record({ type: "upload.failed", provider: "toapis", ids: { job } });
			}
			return connection.transaction(step, work);
		},
	}));
	for (let i = 1; i < recorderLimits.hardQueue; i++)
		diagnostics.record({ type: "upload.failed", provider: "toapis", ids: { job: other } });
	diagnostics.record({
		type: "upload.failed",
		provider: "toapis",
		ids: { job },
		detail: { reason: "quota" },
	});

	const flushing = diagnostics.flush();
	const eligible = await diagnostics.jobsWithReports([job]);
	refilling = false;
	expect(eligible).toEqual([job]);
	await flushing;
	expect((await log({ job })).events.some(({ detail }) => detail.reason === "quota")).toBe(true);
	expect(inserts).toBeLessThanOrEqual(
		Math.ceil(recorderLimits.hardQueue / (storeLimits.insertBatch - 1)),
	);
	await diagnostics.clear();
});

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
	const pending = crypto.randomUUID();
	record({ type: "upload.failed", provider: "toapis", ids: { job: pending } });
	expect(await diagnostics.jobsWithReports([job, pending])).toEqual([job]);
	expect(ids(await log())).toEqual([1]);

	state.fault = (step) => (step === "read" ? "/private/driver message" : null);
	expect(await log()).toMatchObject({ notice: "read-failed", events: [] });
	expect(JSON.stringify(await log())).not.toContain("/private/driver");

	state.fault = () => null;
	now += recorderLimits.pauseMs;
	await diagnostics.flush();
	expect(await diagnostics.jobsWithReports([job, pending])).toEqual([job, pending]);
});

test.each(["latest", "event"] as const)(
	"a failed log read leaves the %s report unresolved, and a successful read can report it again",
	async (kind) => {
		await diagnostics.close();
		const { state, wrap } = measuring();
		diagnostics = await open(wrap);
		await recordErrors(1);
		const report = kind === "latest" ? kind : `${diagnostics.generation}.1`;
		const params = { job, report };
		expect((await log(params)).report).toMatchObject({ text: expect.any(String) });

		state.fault = (step) => (step === "read" ? "fixture read error" : null);
		expect(await log(params)).toMatchObject({ notice: "read-failed", report: null });

		state.fault = () => null;
		expect((await log(params)).report).toMatchObject({ text: expect.any(String) });
		await diagnostics.close();
		const { store } = await openDiagnosticStore(folder);
		if (!store) throw new Error("Missing test store");
		await store.use((ops) => ops.prune(now));
		await store.close();
		diagnostics = await open();
		expect(await log(params)).toMatchObject({
			notice: null,
			report: kind === "latest" ? "no-events" : "unavailable",
		});
	},
);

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

test("scopes a job timeline and omission count to the selected provider and file", async () => {
	record({
		type: "upload.started",
		provider: "poyo",
		ids: { job },
		detail: { position: 1, bytes: 777 },
	});
	record({ type: "upload.started", ids: { job }, detail: { position: 1, bytes: 888 } });
	record({
		type: "upload.started",
		provider: "toapis",
		ids: { job },
		detail: { position: 1, bytes: 123, requestStartedAt: start + 2000 },
	});
	for (let i = 0; i < 21; i++) {
		record({
			type: "upload.waiting",
			provider: "poyo",
			ids: { job },
			detail: { position: 1, wait: "window" },
		});
		if (i === 15) await diagnostics.flush();
	}
	record({
		type: "upload.attempt.failed",
		provider: "toapis",
		ids: { job },
		detail: { position: 1, reason: "throttled" },
	});
	record({
		type: "upload.failed",
		provider: "toapis",
		ids: { job },
		detail: { position: 1, reason: "timeout" },
	});
	record({
		type: "upload.failed",
		provider: "poyo",
		ids: { job },
		detail: { position: 1, reason: "quota" },
	});
	await diagnostics.flush();

	const { report } = await log({ job, report: `${diagnostics.generation}.25` });
	if (!report || typeof report === "string") throw new Error("Missing file report");
	expect(report.text).toContain("Started: 2026-12-10T12:00:02.000Z");
	expect(report.text).toContain("none omitted");
	expect(report.text).toMatch(
		/upload\.started.*123 bytes.*upload\.attempt\.failed.*throttled.*upload\.failed.*timeout/su,
	);
	for (const text of ["777 bytes", "888 bytes", "provider's rate window", "quota"])
		expect(report.text).not.toContain(text);
});

test("a successful transfer keeps its hold and receipt reportable but not its local line entry", async () => {
	const upload = { provider: "poyo", ids: { job } } as const;
	for (const wait of ["line", "hold"])
		record({ ...upload, type: "upload.waiting", detail: { position: 1, wait } });
	record({ ...upload, type: "upload.succeeded", detail: { position: 1, outcome: "stored" } });
	await diagnostics.flush();
	const page = await log({ job });
	expect(ids(page)).toEqual([3, 2, 1]);
	expect(Object.keys(page.reportIds)).toEqual(["2", "3"]);
	expect((await log({ report: `${diagnostics.generation}.1` })).report).toBe("unavailable");
	const selected = await log({ job, report: page.reportIds[3] });
	expect(selected.report).toMatchObject({ text: expect.stringContaining("upload.waiting") });
	expect(JSON.stringify(selected.report)).not.toContain("waiting in line");
});

test("selects provider-tagged app events and excludes providerless and D2 copy events", async () => {
	const batch = crypto.randomUUID();
	const copyOnly = crypto.randomUUID();
	const provider = "toapis";
	record({ type: "app.batch.interrupted", provider, ids: { job: batch } });
	record({ type: "app.batch.interrupted", provider, ids: { job } });
	record({ type: "upload.failed", provider, ids: { job } });
	record({ type: "app.batch.interrupted", provider, ids: { job } });
	record({ type: "app.scratch.unremoved", ids: { job } });
	record({
		type: "upload.waiting",
		provider,
		ids: { job },
		detail: { position: 1, copy: 1, wait: "line" },
	});
	record({
		type: "upload.failed",
		provider,
		ids: { job },
		detail: { position: 1, copy: 1, reason: "cancelled", outcome: "unsent", sent: false },
	});
	// A waiting row can outlive the terminal row. D2 eligibility needs the durable assignment.
	record({
		type: "upload.waiting",
		provider,
		ids: { job: copyOnly },
		detail: { position: 1, copy: 2, wait: "hold" },
	});
	record({ type: "app.batch.interrupted", provider: "poyo", ids: { job } });
	record({
		type: "upload.failed",
		provider,
		ids: { job: copyOnly },
		detail: { position: 1, copy: 3, reason: "quota" },
	});
	await diagnostics.flush();

	const generation = diagnostics.generation;
	const page = await log({ job, report: "latest" });
	expect(ids(page)).toEqual([9, 7, 6, 5, 4, 3, 2]);
	expect(page.reportIds).toEqual(
		Object.fromEntries([2, 3, 4, 9].map((id) => [id, `${generation}.${id}`])),
	);
	expect(page.events.find((event) => event.id === 7)?.detail).toEqual({
		position: 1,
		copy: 1,
		reason: "cancelled",
		outcome: "unsent",
		sent: false,
	});
	expect(page.report).toMatchObject({
		text: expect.stringContaining("Provider: Poyo.ai"),
	});
	for (const selectedJob of [job, undefined]) {
		const { report } = await log({
			...(selectedJob && { job: selectedJob }),
			report: `${generation}.4`,
		});
		expect(report).toMatchObject({
			text: expect.stringMatching(
				/dispatch was interrupted.*Provider: ToAPIs.*app\.batch\.interrupted.*upload\.failed.*app\.batch\.interrupted/su,
			),
		});
		expect(JSON.stringify(report)).not.toMatch(/scratch|cancelled|upload\.waiting|Poyo\.ai/u);
	}
	for (const id of [5, 6, 7]) {
		expect((await log({ job, report: `${generation}.${id}` })).report).toBe("unavailable");
	}
	expect((await log({ job: copyOnly, report: `${generation}.8` })).report).toBe("unavailable");
	expect((await log({ job: copyOnly, report: "latest" })).report).toBe("no-problem");
	for (const report of ["latest", `${generation}.1`]) {
		expect((await log({ job: batch, report })).report).toMatchObject({
			text: expect.stringContaining("An image batch's dispatch was interrupted."),
		});
	}
	const requested = Array.from({ length: 1_100 }, () => crypto.randomUUID());
	expect(await diagnostics.jobsWithReports([...requested, batch, copyOnly, job])).toEqual([
		batch,
		job,
	]);
});

test("correlates a jobless report by provider and request and handles a pruned anchor", async () => {
	const request = crypto.randomUUID();
	record({ type: "upload.started", provider: "poyo", ids: { request }, detail: { bytes: 777 } });
	record({ type: "upload.started", provider: "toapis", ids: { request }, detail: { bytes: 123 } });
	record({ type: "app.scratch.unremoved", ids: { request } });
	record({
		type: "upload.attempt.failed",
		provider: "toapis",
		ids: { request },
		detail: { bytesRead: 1536 },
		http: {
			method: "POST",
			endpoint: "https://toapis.com/v1/uploads/images",
			status: 504,
			ms: 500,
		},
	});
	record({ type: "upload.failed", provider: "toapis", detail: { reason: "throttled" } });
	record({
		type: "upload.failed",
		provider: "toapis",
		ids: { request },
		detail: { reason: "timeout" },
	});
	record({
		type: "upload.failed",
		provider: "poyo",
		ids: { request },
		detail: { reason: "quota" },
	});
	await diagnostics.flush();
	const selector = `${diagnostics.generation}.4`;
	const { report } = await log({ report: selector });
	if (!report || typeof report === "string") throw new Error("Missing request report");
	expect(report.text).toContain("Started: not reported · Last attempt: not reported");
	expect(report.text).toMatch(
		/upload\.started.*123 bytes.*upload\.attempt\.failed.*upload\.failed.*timeout/su,
	);
	for (const text of ["777 bytes", "scratch", "throttled", "quota"])
		expect(report.text).not.toContain(text);

	expect((await log({ report: `${diagnostics.generation}.6` })).report).toMatchObject({
		text: expect.stringContaining("File: 1,536 read by the transfer"),
	});

	await diagnostics.close();
	const { store } = await openDiagnosticStore(folder);
	if (!store) throw new Error("Missing test store");
	await store.use((ops) => ops.prune(start + 5000));
	await store.close();
	diagnostics = await open();
	expect((await log({ report: selector })).report).toBe("unavailable");
	expect((await log({ report: `${diagnostics.generation}.6` })).report).toMatchObject({
		text: expect.stringContaining("upload.failed"),
	});
});

for (const reason of ["shutdown", "expired"] as const) {
	test.each([
		["with provider text", false],
		["with provider text withheld", true],
	] as const)(`${reason} reports the actual last request %s`, async (_, withheld) => {
		const other = crypto.randomUUID();
		const provider = "toapis";
		const endpoint = "https://toapis.com/v1/uploads/images";
		const expired = reason === "expired";
		const status = expired ? 200 : 429;
		const attempt = expired ? 2 : 1;
		const positions = { position: 1, files: 2, bytes: 4096 };
		if (expired) {
			record({
				type: "upload.attempt.failed",
				provider,
				ids: { job },
				attempt: { n: 1, of: 6 },
				detail: { ...positions, reason: "throttled", bytesRead: 111 },
				http: { method: "POST", endpoint, status: 429, ms: 500 },
				response: { headers: { "x-request-id": "old-attempt" }, body: "{}" },
			});
		}
		record({
			type: expired ? "upload.succeeded" : "upload.attempt.failed",
			provider,
			ids: { job },
			attempt: { n: attempt, of: 6 },
			detail: { ...positions, bytesRead: 1536 },
			http: { method: "POST", endpoint, status, ms: 250 },
			response: {
				headers: { "x-request-id": "actual-request" },
				body: '{"error":{"message":"actual provider message"}}',
			},
		});
		for (const contender of [
			{ provider, job: other, position: 1 },
			{ provider, job, position: 2 },
			{ provider: "poyo", job, position: 1 },
		] as const) {
			const poyo = contender.provider === "poyo";
			record({
				type: "upload.attempt.failed",
				provider: contender.provider,
				ids: { job: contender.job },
				attempt: { n: 5, of: 6 },
				detail: { position: contender.position, reason: "quota", bytesRead: 222 },
				http: {
					method: "POST",
					endpoint: poyo ? "https://api.poyo.ai/api/common/upload/stream" : endpoint,
					status: 503,
					ms: 500,
				},
				response: { headers: { "x-request-id": "competing-request" }, body: "{}" },
			});
		}
		record({
			type: "upload.failed",
			provider,
			ids: { job },
			detail: { ...positions, reason, providerTextWithheld: withheld },
		});
		await diagnostics.flush();

		const explicit = `${diagnostics.generation}.${expired ? 6 : 5}`;
		for (const selector of ["latest", explicit]) {
			const { report } = await log({ job, report: selector });
			if (!report || typeof report === "string") throw new Error(`Missing ${reason} report`);
			expect(report.text).toContain(`Siluet reason: ${reason}`);
			expect(report.text).toContain(`Method: POST · Endpoint: ${endpoint}`);
			expect(report.text).toContain(`Last HTTP status: ${status} · Last attempt took 0.3 s`);
			expect(report.text).toContain(`Attempts: ${attempt} of 6 · Timeout: not reported`);
			expect(report.text).toContain("File: 4,096 bytes · 1,536 read by the transfer");
			for (const text of ["quota", "222 read", "111 read", "old-attempt", "competing-request"])
				expect(report.text).not.toContain(text);
			if (withheld) {
				expect(report.text).toContain("Provider text withheld.");
				expect(report.text).not.toContain("actual-request");
				expect(report.text).not.toContain("actual provider message");
			} else {
				expect(report.text).toContain("Provider request ID (x-request-id): actual-request");
			}
		}
	});
}

test.each(["connect", "shutdown"] as const)(
	"a %s report uses the proven-unsent handoff and its own response facts",
	async (reason) => {
		const provider = "toapis";
		const endpoint = "https://toapis.com/v1/uploads/images";
		record({
			type: "upload.attempt.failed",
			provider,
			ids: { job },
			attempt: { n: 1, of: 6 },
			detail: { position: 1, requestStartedAt: start, reason: "throttled" },
			http: { method: "POST", endpoint, status: 429, ms: 500 },
			response: { headers: { "x-request-id": "previous-response" }, body: "{}" },
		});
		record({
			type: reason === "connect" ? "upload.failed" : "upload.attempt.failed",
			provider,
			ids: { job },
			detail: { position: 1, requestStartedAt: start + 500, reason: "connect", sent: false },
		});
		if (reason === "shutdown") {
			record({ type: "upload.failed", provider, ids: { job }, detail: { position: 1, reason } });
		}
		await diagnostics.flush();

		for (const report of ["latest", `${diagnostics.generation}.${reason === "shutdown" ? 3 : 2}`]) {
			const page = await log({ job, report });
			expect(page.report).toMatchObject({
				text: expect.stringMatching(
					/Last attempt: 2026-12-10T12:00:00\.500Z.*Last HTTP status: not reported.*Provider request ID: not reported/su,
				),
			});
			expect(JSON.stringify(page.report)).not.toContain("previous-response");
		}
	},
);
