import { expect, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { historyState, overviewPage } from "../../db/job-overview";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore } from "../../db/save-intent";
import { saveEnd } from "../../db/set-retry";
import { selectedJobs } from "../jobs/job-snapshot";
import type { ResultDelivery } from "../jobs/tracking";
import { createJobTracking } from "../jobs/tracking";
import { parseQueueRequest } from "../queue/request";
import { isProductionSeedream } from "../queue/review-signature";
import { createSubmissionQueue } from "../queue/submission";
import { createAutoSave } from "./auto-save";
import { createGallery } from "./gallery";
import { delivery, now, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { originalPath } from "./reads/files";
import { day, handoff, insert, productionSave } from "./seedream-save.fixture";
import { completedSeedream } from "./single-delivery.fixture";
import { galleryStorage } from "./storage";

test.each([true, false])(
	"signed Seedream capture with handoff=%s and offline preview repair",
	async (automatic) => {
		await using s = await productionSave();
		const { f, id } = s;
		await s.start(automatic ? handoff(id) : null).idle();
		expect(s.calls).toEqual(automatic ? ["/image"] : ["status", "/image"]);
		const original = await originalStorage(f.db).get(id, 1);
		expect(original).toMatchObject({ available: 1, classification: "verified" });
		expect((await galleryStorage(f.db).read(id))?.bytes).toEqual(referencePng);
		await providerStore(f.db).remove("poyo");
		await f.restart();
		s.state.time += 4 * day;
		const worker = s.start(null);
		await worker.idle();
		await rm(originalPath(f.db.directory, id));
		expect(await galleryStorage(f.db).get(id)).toMatchObject({ available: false });
		const [job] = await f.db.use((db) => selectedJobs(db, [id], () => false, s.state.time));
		expect(job).toMatchObject({
			retryPreview: true,
			retryable: false,
			previewRevision: original?.revision,
		});
		expect(await worker.retryPreview(id, job.previewRevision)).toBe(true);
		await worker.idle();
		expect((await galleryStorage(f.db).read(id))?.bytes).toEqual(referencePng);
		expect(s.calls).toHaveLength(automatic ? 1 : 2);
	},
);

test.each([
	["v4", () => delivery],
	["wrong job", () => handoff(crypto.randomUUID())],
	["wrong task", (id: string) => ({ ...handoff(id), taskId: "other" })],
	["fallback", (id: string) => ({ ...handoff(id), fallback: delivery.url })],
	["before acknowledgement", (id: string) => handoff(id, now - 1)],
	["future", (id: string) => handoff(id, now + 1)],
	["fraction", (id: string) => handoff(id, now - 0.5)],
	["missing clock", (id: string) => ({ ...delivery, jobId: id })],
	["layers", (id: string) => ({ ...handoff(id), layers: [] })],
	["set", (id: string) => ({ ...handoff(id), set: [delivery] })],
] as const)("production refuses a %s handoff without another read", async (_, link) => {
	await using s = await productionSave();
	await s.start(link(s.id) as ResultDelivery).idle();
	expect(s.calls).toBeEmpty();
	expect(await s.job()).toMatchObject({ save_hold: "unsupported", save_due: null, save_tries: 0 });
});

test("a guarded v4 trial cannot use a production handoff for the same task", async () => {
	await using f = await openDelivery();
	const { id } = await completedSeedream(f);
	f.start(id, undefined, undefined, undefined, () => handoff(id));
	await f.worker?.idle();
	expect(f.calls).toBeEmpty();
});

test.each([0, 1])("stale URL after %s attempts waits for explicit Retry", async (tries) => {
	await using s = await productionSave();
	s.state.time = now + day - (tries ? 1 : 0);
	s.state.response = async () => new Response(null, { status: 503 });
	const worker = s.start();
	await worker.idle();
	if (tries) {
		expect(await s.job()).toMatchObject({ save_tries: 1, save_due: s.state.time + 30000 });
		s.state.time++; // Discard the link before the retry is due.
		worker.recheck();
		await worker.idle();
	}
	expect(s.calls).toEqual(tries ? ["/image"] : []);
	expect(await s.job()).toMatchObject({ save_hold: "failed", save_due: null, save_tries: tries });
	expect(await worker.retry(s.id)).toBe(true);
	s.state.response = async () => new Response(referencePng);
	await worker.idle();
	expect(s.calls.slice(tries)).toEqual(["status", "/image"]);
	expect(await originalStorage(s.f.db).get(s.id, 1)).toMatchObject({ classification: "verified" });
});

test.each([
	["default", sql`expires_at=NULL`, 3 * day],
	["short", sql`expires_at=${now + 3}`, 3],
	["long", sql`expires_at=${now + 4 * day}`, 3 * day],
	["creation", sql`submission_recorded_at=NULL`, 3 * day - 1000],
	["bad expiry", sql`expires_at='invalid'`, -now],
	["bad submission", sql`submission_recorded_at='invalid'`, -now],
	["layer binding", sql`binding='original-layer-v1:invalid',expires_at=${now + 4 * day}`, 3 * day],
	["stripped", sql`binding='plain',contract=NULL`, 3 * day],
] as const)("SQL and Jobs close retrieval together (%s)", async (condition, fields, offset) => {
	await using s = await productionSave();
	const { db } = s.f;
	const end = now + offset;
	await s.change(fields);
	const stored = await db.use((tx) => tx.get(sql`SELECT ${saveEnd} AS deadline FROM image_job`));
	expect(stored).toEqual({ deadline: end });
	const saves = saveIntentStore(db);
	const active = (at: number) =>
		db.use(async (tx) =>
			overviewPage(tx, { filter: "active" }, await historyState(tx, () => true, at)),
		);
	if (offset > 0) {
		expect(await saves.nextDue(now)).toBe(end);
		expect((await active(end - 1)).total).toBe(1);
	}
	s.state.time = Math.max(end, now);
	expect((await active(s.state.time)).total).toBe(0);
	await s.change(sql`save_hold='failed',save_due=NULL`);
	expect(await saves.retry(s.id, s.state.time, async () => false)).toBe(false);
	if (condition === "long") expect(await saves.retry(s.id, end - 1, async () => false)).toBe(true);
	await s.change(sql`save_hold=NULL,save_due=${s.state.time + 1000}`);
	await s.start(null).idle();
	expect(s.calls).toBeEmpty();
	expect(await s.job()).toMatchObject({ save_due: null, save_tries: 0, save_hold: null });
});

test.each([
	"expiry",
	"link",
	"task",
	"key",
	"attempt",
	"fields",
	"deadline",
	"signer",
	"due",
	"ok",
])("production rechecks a redirect (%s)", async (reason) => {
	await using s = await productionSave();
	const { f, id } = s;
	let lookups = 0;
	f.interrupt = async (phase) => {
		if (phase === "resolve") lookups++;
	};
	if (reason === "expiry") await s.change(sql`expires_at=${now + 1}`);
	s.state.response = async (url) => {
		if (url.pathname === "/next") return new Response(referencePng);
		if (reason === "expiry") s.state.time++;
		if (reason === "link") s.state.time += day;
		if (reason === "deadline") await s.change(sql`expires_at=${now}`);
		if (reason === "task") await s.change(sql`task_id='other'`);
		if (reason === "key") await providerStore(f.db).remove("poyo");
		if (reason === "attempt") await s.change(sql`save_attempt=NULL,save_hold='removed'`);
		if (reason === "fields") await s.change(sql`file_references=1`);
		if (reason === "due") await s.change(sql`save_due=NULL`);
		if (reason === "signer")
			await f.db.use((tx) => tx.run(sql`UPDATE image_review_key SET secret=${"0".repeat(64)}`));
		return new Response(null, {
			status: 302,
			headers: { location: "https://cdn.example.net/next" },
		});
	};
	await s.start().idle();
	expect(lookups).toBe(reason === "ok" ? 2 : 1);
	expect(s.calls).toEqual(reason === "ok" ? ["/image", "/next"] : ["/image"]);
	expect(!!(await originalStorage(f.db).get(id, 1))).toBe(reason === "ok");
	if (reason === "link")
		expect(await s.job()).toMatchObject({ save_hold: "failed", save_tries: 0 });
	if (["expiry", "deadline"].includes(reason))
		expect(await s.job()).toMatchObject({ save_due: null, save_tries: 0 });
});

test.each(["expired", "key", "attempt", "stripped", "fields", "signer", "due"])(
	"capture commit after a started response (%s)",
	async (reason) => {
		await using s = await productionSave();
		const { f, id } = s;
		s.state.response = async () => {
			if (reason === "expired") s.state.time += 3 * day;
			if (reason === "key") await providerStore(f.db).remove("poyo");
			if (reason === "attempt") await s.change(sql`save_attempt=NULL,save_hold='removed'`);
			if (reason === "stripped") await s.change(sql`binding='plain',contract=NULL`);
			if (reason === "fields") await s.change(sql`file_references=1`);
			if (reason === "due") await s.change(sql`save_due=NULL`);
			if (reason === "signer")
				await f.db.use((tx) => tx.run(sql`UPDATE image_review_key SET secret=${"0".repeat(64)}`));
			return new Response(referencePng);
		};
		await s.start().idle();
		expect(s.calls).toEqual(["/image"]);
		expect(!!(await originalStorage(f.db).get(id, 1))).toBe(reason === "expired");
	},
);

test("unverified capture reopens and exports offline after key removal", async () => {
	await using s = await productionSave();
	const { f, id } = s;
	const bytes = Buffer.alloc(500, 1);
	s.state.response = async () => new Response(bytes);
	await s.start().idle();
	await providerStore(f.db).remove("poyo");
	await f.restart();
	s.state.time += 4 * day;
	await s.start(null).idle();
	const row = await originalStorage(f.db).get(id, 1);
	expect(row).toMatchObject({ classification: "unsupported" });
	expect(await galleryStorage(f.db).read(id)).toBeFalsy();
	if (!row) throw Error("Missing original");
	const exported = await createGallery(f.db).exportOriginal(id, new AbortController().signal, {
		position: 1,
		revision: row.revision,
	});
	expect(await readFile(exported?.path ?? "")).toEqual(bytes);
	expect(s.calls).toEqual(["/image"]);
});

test.each(["dns", "redirect", "private", "expiry", "link"])(
	"production rechecks a resolved address (%s)",
	async (reason) => {
		await using s = await productionSave();
		let lookups = 0;
		let requests = 0;
		const { id } = s;
		if (reason === "expiry") await s.change(sql`expires_at=${now + 1}`);
		await s
			.start(handoff(id), {
				transport: {
					resolve: async () => {
						lookups++;
						if (reason === "dns") await s.change(sql`task_id='other'`);
						if (reason === "expiry") s.state.time++;
						if (reason === "link") s.state.time += day;
						return reason === "private" || lookups > 1 ? "127.0.0.1" : "93.184.216.34";
					},
					request: async () => {
						requests++;
						return new Response(null, {
							status: 302,
							headers: { location: "https://other.example.net/image" },
						});
					},
				},
			})
			.idle();
		expect(requests).toBe(reason === "redirect" ? 1 : 0);
		expect(lookups).toBe(reason === "redirect" ? 2 : 1);
		expect(await originalStorage(s.f.db).get(id, 1)).toBeNull();
		if (reason === "link")
			expect(await s.job()).toMatchObject({ save_hold: "failed", save_due: null });
	},
);

test("a corrupt claim cannot arm a Retry or regain a Gallery link", async () => {
	await using s = await productionSave();
	const { f, id } = s;
	const worker = s.start();
	await worker.idle();
	const original = await originalStorage(f.db).get(id, 1);
	await rm(originalPath(f.db.directory, id));
	expect(await galleryStorage(f.db).get(id)).toMatchObject({ available: false });
	await s.change(sql`binding='plain',contract=NULL`);
	expect(await worker.retryPreview(id, original?.revision)).toBe(false);
	expect(await worker.retry(id)).toBe(false);
	expect(s.calls).toEqual(["/image"]);
});

test("one reviewed production submission saves from the completing read beside a legacy twin", async () => {
	await using f = await openDelivery();
	const { db, calls } = f;
	const credentials = providerStore(db);
	const twin = await insert(f, true);
	let time = now;
	const clock = () => time;
	const jobs = createJobTracking(db, credentials, {
		now: clock,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, result) => f.worker?.deliver(id, result),
		fetch: async (url, init) => {
			if (url.endsWith("/balance")) {
				calls.push("wallet");
				return Response.json({ code: 200, data: { credits_amount: 20 } });
			}
			if (init.method === "POST") {
				calls.push("submit");
				return Response.json({ code: 200, data: { task_id: "task" } });
			}
			calls.push("status");
			return Response.json({
				code: 200,
				data: {
					task_id: "task",
					status: "finished",
					files: [{ file_type: "image", file_url: delivery.url }],
				},
			});
		},
	});
	try {
		const queue = await createSubmissionQueue(
			db,
			credentials.credential,
			jobs.dispatch,
			async () => ({}),
			clock,
		);
		const input = parseQueueRequest({
			draft: { ...createSeedreamDraft("poyo"), prompt: "Clouds over a lake" },
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});
		if (!input) throw Error("Missing request");
		const review = await queue.review("owner", input);
		if (!("token" in review)) throw Error("Missing review");
		const click = { ...input, token: review.token, acceptUnknown: true };
		const queued = await queue.submit("owner", click);
		if (!("jobId" in queued)) throw Error("Missing claim");
		const id = queued.jobId;
		expect(isProductionSeedream(id)).toBe(true);
		f.worker = createAutoSave(db, {
			now: clock,
			readability: credentials.jobReadability,
			readForSave: jobs.readForSave,
			transport: {
				resolve: async () => "93.184.216.34",
				request: async (url) => {
					calls.push(url.pathname);
					return new Response(referencePng);
				},
			},
		});
		f.worker.deliver(twin, { url: "https://cdn.example.net/legacy", fallback: null });
		f.worker.start();
		time += 10_000;
		await jobs.refresh(id);
		await f.worker.idle();
		expect(await queue.submit("owner", click)).toMatchObject({ jobId: id });
		expect([...calls].sort()).toEqual(
			["wallet", "submit", "status", "wallet", "/image", "/legacy"].sort(),
		);
		expect(await originalStorage(db).get(id, 1)).toMatchObject({ classification: "verified" });
		expect(await originalStorage(db).get(twin, 1)).toBeNull();
		for (const job of [id, twin])
			expect((await galleryStorage(db).read(job))?.bytes).toEqual(referencePng);
	} finally {
		await jobs.close();
	}
});
