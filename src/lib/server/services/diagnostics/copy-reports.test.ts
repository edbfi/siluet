import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { openDiagnosticStore } from "../../db/diagnostic-store";
import { claimDraftMember, type DraftSlot, stopDraftMember } from "../../db/draft-batch";
import {
	cancelDraftCopy,
	endDraftUpload,
	grantDraftCopy,
	startDraftUpload,
} from "../../db/draft-copy";
import {
	type Installation,
	type InstallationTransaction,
	openInstallation,
} from "../../db/installation";
import { copyRecorder, recordCopyLine } from "./copy-events";
import { readLog } from "./log";
import { createDiagnostics, type Diagnostics } from "./recorder";

const owner = "runtime";
const key = { batch: "private-batch", file: 2, copy: 1 };
const first = { position: 2, file: 2, copy: 1, transfer: "first" } as const;
const share = { ...first, transfer: null };
const replacement = { ...first, copy: 2, transfer: "failed" } as const;
const reserver = crypto.randomUUID();
const waiter = crypto.randomUUID();
const winner = crypto.randomUUID();
const later = crypto.randomUUID();
const provider = "toapis";
let db: Installation;
let diagnostics: Diagnostics;
let now: number;
const open = () =>
	createDiagnostics(db.directory, { installation: db, interval: null, clock: { now: () => now } });
const write = <T>(run: (tx: InstallationTransaction) => Promise<T>) =>
	db.use((c) => c.transaction(run, { behavior: "immediate" }));
const log = (params: Record<string, string> = {}) =>
	readLog(diagnostics, new URLSearchParams(params));
const selected = (id: number) => `${diagnostics.generation}.${id}`;

beforeEach(async () => {
	now = Date.UTC(2026, 11, 12);
	db = await openInstallation(await createOwnerDirectory());
	diagnostics = await open();
});

afterEach(async () => {
	await diagnostics.close();
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

function claim(job: string, slot: DraftSlot) {
	return write(async (tx) => {
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,file_phase,file_owner,file_references)
			VALUES (${job},${job},'toapis',1,'{}','submitting','fixture',10,'waiting',${owner},4)`);
		return claimDraftMember(tx, owner, job, key.batch, [slot, { ...slot, position: 4 }], () => now);
	});
}

async function changeGrant() {
	await claim(reserver, first);
	await claim(waiter, share);
	await claim(winner, first);
	await write(async (tx) => {
		expect(await stopDraftMember(tx, owner, reserver, "cancelled", now)).toBeTrue();
		expect(await grantDraftCopy(tx, owner, key, now)).toBe(winner);
		const attempt = await startDraftUpload(tx, owner, key, now);
		if (!attempt) throw new Error("Missing attempt");
		expect(await endDraftUpload(tx, owner, attempt, "unknown", now)).toBeTrue();
	});
	await claim(later, replacement);
}

test("a waiter and former reserver find the winner's queued problem, isolated from the replacement", async () => {
	await changeGrant();
	const detail = { position: 2, copy: 1 };
	diagnostics.record({
		type: "upload.waiting",
		provider,
		ids: { job: reserver },
		detail: { ...detail, wait: "line" },
	});
	diagnostics.record({
		type: "upload.started",
		provider,
		ids: { job: winner },
		detail: { ...detail, requestStartedAt: now },
	});
	diagnostics.record({
		type: "upload.failed",
		provider,
		ids: { job: winner },
		detail: { ...detail, position: 4, reason: "reset", outcome: "unknown", retriesUsed: 0 },
	});
	diagnostics.record({
		type: "upload.waiting",
		provider,
		ids: { job: later },
		detail: { ...detail, copy: 2, wait: "line" },
	});
	expect(await diagnostics.jobsWithReports([waiter])).toEqual([waiter]);
	await diagnostics.flush();
	expect(await diagnostics.jobsWithReports([reserver, winner, waiter, later])).toEqual([
		reserver,
		winner,
		waiter,
	]);
	for (const job of [reserver, winner, waiter]) {
		const page = await log({ job, report: "latest" });
		expect(page.events.map((e) => e.id)).toEqual([3, 2, 1]);
		expect(page.reportIds).toEqual({ 1: selected(1), 2: selected(2), 3: selected(3) });
		expect(page.report).toMatchObject({
			text: expect.stringMatching(/copy 1.*upload\.waiting.*upload\.started.*upload\.failed/isu),
		});
		expect(JSON.stringify(page)).not.toContain(key.batch);
		expect((await log({ job, report: selected(3) })).report).toEqual(page.report);
		expect((await log({ job, report: selected(4) })).report).toBe("unavailable");
	}
	const page = await log({ job: later, report: "latest" });
	expect(page.events.map((e) => e.id)).toEqual([4]);
	expect(page.report).toBe("no-problem");
	expect((await log({ job: later, report: selected(3) })).report).toBe("unavailable");
	const all = await log({ report: selected(1) });
	expect(all.report).toMatchObject({
		text: expect.stringMatching(/upload\.waiting.*upload\.failed/su),
	});
	expect(all.reportIds[3]).toBe(selected(3));
});

test("cancelled copies keep a shared log but no provider report even after pruning the stop", async () => {
	await claim(reserver, first);
	await claim(waiter, share);
	await write(async (tx) => {
		await stopDraftMember(tx, owner, reserver, "cancelled", now);
		expect(await cancelDraftCopy(tx, owner, key, now)).toBeTrue();
	});
	const detail = { position: 2, copy: 1 };
	const ids = { job: reserver };
	diagnostics.record({
		type: "upload.waiting",
		provider,
		ids,
		detail: { ...detail, wait: "line" },
	});
	// A clock correction lets the stop age out before the original wait.
	now -= 1000;
	diagnostics.record({
		type: "upload.failed",
		provider,
		ids,
		detail: { ...detail, reason: "cancelled", outcome: "unsent", sent: false, retriesUsed: 0 },
	});
	await diagnostics.flush();
	expect(await log({ job: waiter, report: "latest" })).toMatchObject({
		events: [{ id: 2 }, { id: 1 }],
		reportIds: {},
		report: "no-problem",
	});
	expect(await diagnostics.jobsWithReports([reserver, waiter])).toEqual([]);
	await diagnostics.close();
	const { store } = await openDiagnosticStore(db.directory);
	if (!store) throw new Error("Missing test store");
	await store.use((ops) => ops.prune(now + 1));
	await store.close();
	diagnostics = await open();
	for (const job of [reserver, waiter]) {
		const page = await log({ job, report: selected(1) });
		expect(page.events.map((e) => e.id)).toEqual([1]);
		expect(page.reportIds).toEqual({});
		expect(page.report).toBe("unavailable");
		expect((await log({ job, report: "latest" })).report).toBe("no-problem");
	}
	expect((await log({ report: selected(1) })).report).toBe("unavailable");
	diagnostics.record({ type: "app.batch.interrupted", provider, ids });
	expect(await diagnostics.jobsWithReports([reserver, waiter])).toEqual([reserver]);
	const report = (await log({ job: reserver, report: "latest" })).report;
	expect(report).toMatchObject({ text: expect.stringContaining("app.batch.interrupted") });
	expect(JSON.stringify(report)).not.toContain("upload.waiting");
});

test("numbered copy events keep reservation and grant identities and never transfer unsafe text to a later event", async () => {
	await changeGrant();
	const actor = { id: winner, provider } as const;
	const record = copyRecorder(diagnostics.record, actor, key);
	recordCopyLine(diagnostics.record, { id: reserver, provider }, key, "upload.waiting");
	const http = {
		method: "POST",
		endpoint: "https://toapis.com/v1/uploads/images",
		status: 500,
		ms: 82,
	};
	const headers = { "x-request-id": "private_header" };
	const ids = { job: waiter, request: crypto.randomUUID() };
	record({ type: "upload.started", ids, detail: { position: 3, copy: 5 } });
	record({
		type: "upload.attempt.failed",
		ids,
		http,
		attempt: { n: 1, of: 6 },
		response: {
			headers,
			body: '{"message":"https://private-url.test/file?sig=private_signature"}',
		},
	});
	record({ type: "upload.waiting", detail: { wait: "hold" } });
	record({
		type: "upload.failed",
		http,
		response: { headers, body: '{"message":"private_echo"}' },
		detail: { reason: "reset", retriesUsed: 1 },
	});
	await diagnostics.flush();
	const page = await log({ job: waiter, report: "latest" });
	expect(page.events.map((e) => e.ids.job)).toEqual([winner, winner, winner, winner, reserver]);
	for (const event of page.events) {
		expect(event.detail).toMatchObject({ position: 2, copy: 1 });
		expect(event.summary).toContain("copy 1");
		if (event.id > 2) expect(event.detail.providerTextWithheld).toBeTrue();
	}
	expect(page.events[3].ids.request).toBe(ids.request);
	expect(JSON.stringify(page)).not.toContain("private");
	expect(page.report).toMatchObject({
		text: expect.stringMatching(/Uncertain attempts: 1.*Provider text withheld/su),
	});

	const nextKey = { ...key, copy: 2 };
	await write(async (tx) => {
		expect(await grantDraftCopy(tx, owner, nextKey, now)).toBe(later);
		const attempt = await startDraftUpload(tx, owner, nextKey, now);
		if (!attempt) throw new Error("Missing attempt");
		await endDraftUpload(tx, owner, attempt, "rejected", now);
	});
	const next = copyRecorder(diagnostics.record, { id: later, provider }, nextKey);
	next({
		type: "upload.failed",
		http,
		sensitive: {
			credential: "private-key",
			texts: ["private prompt"],
			filenames: ["private.png"],
			urls: ["https://example.test/a?sig=private-signature"],
		},
		response: {
			headers: { "x-request-id": "clean-id" },
			body: '{"message":"ordinary failure private-key private prompt private.png private-signature"}',
		},
		detail: { reason: "quota", retriesUsed: 0 },
	});
	await diagnostics.flush();
	const newer = await log({ job: later, report: "latest" });
	expect(newer.events.map((e) => e.id)).toEqual([6]);
	expect(JSON.stringify(newer)).not.toContain("private");
	expect(newer.report).toMatchObject({
		text: expect.stringMatching(/clean-id.*Copy 2.*Replacement reason: failed.*ordinary failure/su),
	});
	expect((await log({ job: waiter, report: "latest" })).report).toEqual(page.report);
});

test("a local line stop records a terminal event without a request or a retry", async () => {
	recordCopyLine(diagnostics.record, { id: reserver, provider }, key, "upload.failed");
	await diagnostics.flush();
	expect(await diagnostics.page()).toMatchObject([
		{
			type: "upload.failed",
			ids: { job: reserver, request: null },
			attempt: null,
			http: null,
			detail: {
				position: 2,
				copy: 1,
				reason: "cancelled",
				outcome: "unsent",
				sent: false,
				retriesUsed: 0,
			},
		},
	]);
});

test("filtering includes local shared stops but never another copy, slot or provider", async () => {
	await changeGrant();
	const record = copyRecorder(diagnostics.record, { id: winner, provider }, key);
	for (const reason of ["stage-changed", "body-read"])
		record({
			type: "upload.failed",
			detail: { reason, sent: false, retriesUsed: 0 },
		});
	for (const [position, copy] of [
		[2, 2],
		[3, 1],
	])
		diagnostics.record({
			type: "upload.failed",
			provider,
			ids: { job: winner },
			detail: { position, copy },
		});
	diagnostics.record({
		type: "upload.failed",
		provider: "poyo",
		ids: { job: winner },
		detail: { position: 2, copy: 1 },
	});
	await diagnostics.flush();
	const page = await log({ job: waiter, report: "latest" });
	expect(page.events.map((e) => e.id)).toEqual([2, 1]);
	expect(page.report).toBe("no-problem");
	expect((await log()).reportIds).toEqual({});
	expect(await diagnostics.jobsWithReports([waiter, winner, later])).toEqual([]);
});

test("shared history pages in both directions, keeps required events and omits unrelated attempts", async () => {
	await changeGrant();
	recordCopyLine(diagnostics.record, { id: reserver, provider }, key, "upload.waiting");
	const record = copyRecorder(diagnostics.record, { id: winner, provider }, key);
	record({ type: "upload.started", detail: { requestStartedAt: now } });
	for (let i = 0; i < 52; i++) {
		record({ type: "upload.waiting", detail: { wait: "hold" } });
		diagnostics.record({
			type: "upload.failed",
			provider,
			ids: { job: later },
			detail: { reason: "quota" },
		});
		if (i % 7 === 6) await diagnostics.flush();
	}
	record({ type: "upload.failed", detail: { reason: "reset", retriesUsed: 0 } });
	await diagnostics.flush();
	const page = await log({ job: waiter, report: "latest" });
	expect(page.events).toHaveLength(50);
	expect(page.report).toMatchObject({
		text: expect.stringMatching(/35 earlier events omitted.*upload\.started.*upload\.failed/su),
	});
	expect(JSON.stringify(page)).not.toContain("quota");
	if (!page.older) throw new Error("Missing older page");
	const older = await log({ job: waiter, before: page.older });
	expect(older.events.map((e) => e.id)).toEqual([7, 5, 3, 2, 1]);
	if (!older.newer) throw new Error("Missing newer page");
	expect((await log({ job: waiter, after: older.newer })).events).toEqual(page.events);
	const old = selected(2);
	await diagnostics.clear();
	expect((await log({ job: waiter, report: old })).report).toBe("unavailable");
	expect((await log({ job: waiter, report: "latest" })).report).toBe("no-events");
});

test("the durable outcome determines eligibility even if a cancellation event never reaches the log", async () => {
	await claim(reserver, first);
	await claim(waiter, share);
	recordCopyLine(diagnostics.record, { id: reserver, provider }, key, "upload.waiting");
	await diagnostics.flush();
	const report = selected(1);
	expect((await log({ job: waiter, report })).reportIds).toEqual({ 1: report });
	expect((await log({ report })).report).toMatchObject({
		text: expect.stringContaining("waiting in line"),
	});
	await write(async (tx) => {
		await stopDraftMember(tx, owner, reserver, "cancelled", now);
		await cancelDraftCopy(tx, owner, key, now);
	});
	expect((await log({ job: waiter, report })).reportIds).toEqual({});
	expect((await log({ report })).report).toBe("unavailable");
});

test("a successful retry keeps the shared uncertainty and one terminal retry count after restart", async () => {
	await claim(reserver, first);
	await claim(waiter, share);
	await write(async (tx) => {
		await grantDraftCopy(tx, owner, key, now);
		for (const outcome of ["retry", "stored"] as const) {
			const attempt = await startDraftUpload(tx, owner, key, now);
			if (!attempt) throw new Error("Missing attempt");
			expect(await endDraftUpload(tx, owner, attempt, outcome, now)).toBeTrue();
		}
	});
	const record = copyRecorder(diagnostics.record, { id: reserver, provider }, key);
	record({ type: "upload.started", detail: { requestStartedAt: now } });
	record({
		type: "upload.attempt.failed",
		attempt: { n: 1, of: 6 },
		detail: { reason: "reset", outcome: "unknown" },
	});
	record({
		type: "upload.succeeded",
		attempt: { n: 2, of: 6 },
		detail: { outcome: "stored", retriesUsed: 1 },
	});
	await diagnostics.close();
	diagnostics = await open();
	expect(await diagnostics.jobsWithReports([waiter, reserver])).toEqual([waiter, reserver]);
	const page = await log({ job: waiter, report: "latest" });
	expect(page.report).toMatchObject({
		text: expect.stringMatching(
			/Upload outcome: stored · Uncertain attempts: 1 · Retries used: 1.*upload\.succeeded/su,
		),
	});
	expect(page.events.filter((e) => e.detail.retriesUsed != null)).toHaveLength(1);
	expect((await log({ job: reserver, report: selected(2) })).report).toEqual(page.report);
});

test("an unfiltered assignment read cannot hold up the writer or expose a report after Clear", async () => {
	await changeGrant();
	const record = copyRecorder(diagnostics.record, { id: winner, provider }, key);
	record({ type: "upload.failed", detail: { reason: "reset", retriesUsed: 0 } });
	await diagnostics.flush();
	const blocked = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	await diagnostics.close();
	diagnostics = await createDiagnostics(db.directory, {
		interval: null,
		clock: { now: () => now },
		installation: {
			use(work) {
				started.resolve();
				return blocked.promise.then(() => db.use(work));
			},
		},
	});
	const reading = log();
	await started.promise;
	try {
		diagnostics.record({ type: "upload.failed", detail: { reason: "shutdown", retriesUsed: 0 } });
		await diagnostics.flush();
		expect(await diagnostics.page()).toHaveLength(2);
		expect(await diagnostics.clear()).toBeTrue();
	} finally {
		blocked.resolve();
	}
	const page = await reading;
	expect(page.events).toEqual([]);
	expect(page.reportIds).toEqual({});
});

test("an invalid copy cannot become a standalone report by losing its number", async () => {
	await changeGrant();
	diagnostics.record({
		type: "upload.failed",
		provider,
		ids: { job: winner },
		detail: { copy: -1, position: 2 },
	});
	await diagnostics.flush();
	expect(await diagnostics.jobsWithReports([winner, waiter])).toEqual([]);
	expect((await log({ job: winner, report: "latest" })).report).toBe("no-events");
});

test("an off-page report keeps pre-response GIF facts and withholds the response through expiry", async () => {
	await claim(reserver, first);
	await claim(waiter, share);
	await write(async (tx) => {
		await grantDraftCopy(tx, owner, key, now);
		const attempt = await startDraftUpload(tx, owner, key, now);
		if (!attempt) throw new Error("Missing attempt");
		await endDraftUpload(tx, owner, attempt, "stored", now);
	});
	const record = copyRecorder(diagnostics.record, { id: reserver, provider }, key);
	const detail = { mime: "image/gif", files: 1 };
	record({ type: "upload.started", detail });
	record({
		type: "upload.succeeded",
		detail: { ...detail, retriesUsed: 0 },
		http: { method: "POST", endpoint: "https://toapis.com/v1/uploads/images", status: 200, ms: 7 },
		response: { headers: { "x-request-id": "private_header" }, body: '{"message":"private_echo"}' },
	});
	record({ type: "upload.failed", detail: { reason: "expired" } });
	await diagnostics.flush();
	const page = await log({ category: "app", report: selected(3) });
	expect(page.events).toEqual([]);
	expect(page.report).toMatchObject({
		text: expect.stringMatching(
			/Last HTTP status: 200.*Provider request ID: not reported.*Provider text withheld/su,
		),
	});
	const history = await log({ job: waiter });
	expect(JSON.stringify([page, history])).not.toContain("private");
	expect(history.events[0].detail.providerTextWithheld).toBeTrue();
	expect(history.events[1].detail.providerTextWithheld).toBeTrue();
	expect(history.events[2].detail.providerTextWithheld).toBeUndefined();
	expect(history.events[0].detail.retriesUsed).toBeUndefined();
});
