import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { delivery, now, openDelivery, trial } from "../gallery/original-delivery.fixture";
import { originalBinding, originalClaim } from "../queue/contracts/original-claim";
import { productionSeedream, qualifiedSeedream } from "../queue/contracts/seedream-delivery";
import { productionReviewId, reviewSigner } from "../queue/review-signature";
import { createJobTracking, type ResultDelivery } from "./tracking";

const model = "seedream-5.5";
const image = { file_type: "image", file_url: delivery.url };
const finished = {
	task_id: delivery.taskId,
	status: "finished",
	files: [image],
	credits_amount: 3,
};
const day = 86_400_000;

async function tracking(route: "production" | "guarded" | "trial" | "legacy" = "production") {
	const fixture = await openDelivery();
	const { db, calls } = fixture;
	const credentials = providerStore(db);
	const id = route === "production" ? productionReviewId() : crypto.randomUUID();
	const binding = route === "legacy" ? "plain" : originalBinding("a".repeat(64));
	const profile = route === "production" ? productionSeedream() : qualifiedSeedream();
	const contract =
		route === "legacy"
			? null
			: originalClaim(await reviewSigner(db), id, 1, binding, profile, delivery.taskId);
	await db.use((tx) =>
		tx.run(sql`INSERT INTO image_job
		(id,binding,contract,provider,model,operation,revision,quote,state,created_at,submission_recorded_at,
		task_id,next_read_at,poll_deadline,wallet_open,wallet_before,wallet_before_at)
		VALUES (${id},${binding},${contract},'poyo',${model},'text-to-image',1,'{}','waiting',${now - 1000},${now},
		${delivery.taskId},${now + 2000},${now + 300000},1,'20',${now})`),
	);
	const links: (ResultDelivery | null)[] = [];
	const timers = new Set<() => Promise<void>>();
	const state = {
		time: now + 2000,
		body: { code: 200, data: finished } as unknown,
		interrupt: undefined as ((phase: string) => Promise<void>) | undefined,
	};
	const jobs = createJobTracking(
		db,
		{
			...credentials,
			async jobReadability() {
				const readable = await credentials.jobReadability();
				await state.interrupt?.("readability");
				return readable;
			},
			async credential(...args) {
				const key = await credentials.credential(...args);
				await state.interrupt?.("credential");
				return key;
			},
		},
		{
			captureLimits: route === "guarded" ? trial : undefined,
			now: () => state.time,
			random: () => 0,
			scheduleRead: (run) => {
				timers.add(run);
				return () => {
					timers.delete(run);
				};
			},
			onDelivery: (jobId, link) => {
				if (jobId !== id) calls.push("wrong job");
				links.push(link);
			},
			fetch: async (url, init) => {
				const balance = url.endsWith("/balance");
				if (
					init.method !== "GET" ||
					new Headers(init.headers).get("authorization") !== "Bearer fixture-key"
				)
					calls.push("wrong request");
				calls.push(balance ? "balance" : (url.split("/").at(-1) ?? ""));
				await state.interrupt?.(balance ? "balance" : "status");
				return Response.json(balance ? { code: 200, data: { credits_amount: 17 } } : state.body);
			},
		},
	);
	return {
		id,
		jobs,
		links,
		timers,
		calls,
		state,
		credentials,
		removeSigner: () => db.use((tx) => tx.run(sql`DELETE FROM image_review_key`)),
		rotateSigner: () =>
			db.use((tx) => tx.run(sql`UPDATE image_review_key SET secret=lower(hex(randomblob(32)))`)),
		staging: () =>
			db.use((tx) => tx.all(sql`SELECT job_id FROM gallery_staging WHERE job_id=${id}`)),
		get: () => imageJobStore(db).get(id),
		change: (fields: ReturnType<typeof sql>) =>
			db.use((tx) => tx.run(sql`UPDATE image_job SET ${fields} WHERE id=${id}`)),
		async [Symbol.asyncDispose]() {
			await jobs.close();
			await fixture[Symbol.asyncDispose]();
		},
	};
}

test("production polling resumes, shares Refresh, and closes the wallet exactly once", async () => {
	await using f = await tracking();
	f.state.body = { code: 200, data: { task_id: "task", status: "running", model } };
	await f.jobs.resume();
	for (const run of [...f.timers]) await run();
	expect(await f.get()).toMatchObject({ state: "running", wallet_open: 1 });
	await f.jobs.refresh(f.id);
	expect(f.calls).toEqual(["task"]);
	f.state.time += 2000;
	f.state.body = { code: 200, model, data: { ...finished, model_id: model } };
	await Promise.all([f.jobs.refresh(f.id), f.jobs.refresh(f.id)]);
	expect(f.calls).toEqual(["task", "task", "balance"]);
	expect(await f.get()).toMatchObject({
		state: "completed",
		wallet_open: 0,
		wallet_after: "17",
		save_due: f.state.time,
	});
	expect(f.links).toEqual([{ ...delivery, jobId: f.id, observedAt: f.state.time }]);
	expect(JSON.stringify(await f.get())).not.toContain(delivery.url);
	expect(JSON.stringify(await f.jobs.list())).not.toContain(delivery.url);
});

test.each(["guarded", "legacy", "trial"] as const)(
	"v4 %s keeps its own route with a mixed file list",
	async (route) => {
		await using f = await tracking(route);
		f.state.body = { code: 200, data: { ...finished, files: [null, image] } };
		await f.jobs.refresh(f.id);
		if (route === "trial") {
			expect(f.calls).toBeEmpty();
			expect((await f.get())?.pause_reason).toBe("held-contract");
		} else {
			expect(f.calls).toEqual(["task", "balance"]);
			expect(f.links).toEqual([
				route === "guarded" ? delivery : { url: delivery.url, fallback: null },
			]);
		}
	},
);

test.each([
	{ data: { ...finished, task_id: "other" } },
	{ task_id: "other", data: finished },
	{ model_id: null, data: finished },
	{ model: "other", data: finished },
	{ data: { ...finished, model_id: "other" } },
	{ data: { ...finished, model: 42 } },
])("a contradictory task or supplied model cannot settle production (%j)", async (body) => {
	await using f = await tracking();
	f.state.body = { code: 200, ...body };
	await f.jobs.refresh(f.id);
	expect(f.calls).toEqual(["task"]);
	expect(await f.get()).toMatchObject({
		state: "waiting",
		pause_reason: "unknown-status",
		billing: null,
	});
	expect(f.links).toBeEmpty();
});

test.each([
	{ files: [image, null] },
	{ files: [{ file_type: "video" }, image] },
	{ files: [image, image] },
	{ files: [{ ...image, model_id: "other" }] },
	{ files: [{ ...image, task_id: "other" }] },
	{ files: [{ ...image, file_url: "https://127.0.0.1/image" }] },
	{ files: [{ ...image, file_url: "http://example.org/image" }] },
	{ files: [{ ...image, file_type: "video" }] },
	{ files: [] },
	{ files: image },
])("production never selects a link out of an invalid raw result (%j)", async (result) => {
	await using f = await tracking();
	f.state.body = { code: 200, data: { ...finished, ...result } };
	await f.jobs.refresh(f.id);
	expect(f.calls).toEqual(["task", "balance"]);
	expect(await f.get()).toMatchObject({ state: "completed", save_due: null, wallet_open: 0 });
	expect(f.links).toBeEmpty();
});

test.each(["task", "stripped", "key", "missing signer"])(
	"production refuses invalid authority before status (%s)",
	async (change) => {
		await using f = await tracking();
		if (change === "key") await f.credentials.remove("poyo");
		else if (change === "missing signer") await f.removeSigner();
		else
			await f.change(change === "task" ? sql`task_id='other'` : sql`contract=NULL,binding='plain'`);
		await f.jobs.refresh(f.id);
		expect(f.calls).toBeEmpty();
		expect((await f.get())?.pause_reason).toBe(
			change === "key" ? "credential-changed" : "held-contract",
		);
	},
);

test.each(["task", "claim", "key", "slot", "references", "deadline"])(
	"production discards a status read across a changed %s",
	async (change) => {
		await using f = await tracking();
		f.state.interrupt = async (phase) => {
			if (phase !== "status") return;
			if (change === "key") await f.credentials.remove("poyo");
			else if (change === "slot") await f.change(sql`slot=2`);
			else if (change === "references") await f.change(sql`file_references=1`);
			else if (change === "deadline") await f.change(sql`expires_at=${f.state.time}`);
			else await f.change(change === "task" ? sql`task_id='other'` : sql`contract=NULL`);
		};
		await f.jobs.refresh(f.id);
		expect(f.calls).toEqual(["task"]);
		expect(f.links).toBeEmpty();
		expect(await f.get()).toMatchObject({ state: "waiting", save_due: null, read_token: null });
		if (change === "deadline") expect((await f.get())?.expires_at).toBe(f.state.time);
	},
);

test.each(["rotated", "missing"])(
	"a %s signer during production status cannot commit completion, Save or billing",
	async (change) => {
		await using f = await tracking();
		f.state.interrupt = async (phase) => {
			if (phase === "status") await (change === "rotated" ? f.rotateSigner() : f.removeSigner());
		};
		await f.jobs.refresh(f.id);
		expect(f.calls).toEqual(["task"]);
		expect(f.links).toBeEmpty();
		expect(await f.staging()).toBeEmpty();
		expect(await f.get()).toMatchObject({
			state: "waiting",
			completion_seen: 0,
			save_due: null,
			billing: null,
			wallet_after: null,
			wallet_open: 1,
			wallet_finish_by: null,
			read_token: null,
			pause_reason: "held-contract",
		});
	},
);

test("a stale production observation cannot release or pause a later reservation", async () => {
	await using f = await tracking();
	f.state.interrupt = async (phase) => {
		if (phase !== "status") return;
		await f.rotateSigner();
		await f.change(sql`read_token='later',next_read_at=${now + 30_000}`);
	};
	await f.jobs.refresh(f.id);
	expect(f.calls).toEqual(["task"]);
	expect(f.links).toBeEmpty();
	expect(await f.get()).toMatchObject({
		state: "waiting",
		save_due: null,
		read_token: "later",
		next_read_at: now + 30_000,
		pause_reason: null,
	});
});

test.each(["earlier", "later", "absent", "creation"])(
	"expired production allows only status Refresh (%s expiry)",
	async (expiry) => {
		await using f = await tracking();
		const end =
			expiry === "earlier" ? now + 5000 : now + 3 * day - (expiry === "creation" ? 1000 : 0);
		if (expiry === "creation") await f.change(sql`submission_recorded_at=NULL`);
		if (expiry === "later" || expiry === "earlier")
			await f.change(sql`expires_at=${expiry === "later" ? end + day : end}`);
		f.state.time = end;
		await f.jobs.resume();
		expect(f.timers.size).toBe(0);
		await f.jobs.refresh(f.id);
		expect(f.links).toBeEmpty();
		expect(await f.get()).toMatchObject({ state: "completed", wallet_open: 0, save_due: null });
		expect((await f.jobs.list())[0]).toMatchObject({
			library: "expired",
			retryable: false,
			canRefresh: true,
			expiresAt: end,
		});
		f.state.time += 2000;
		expect(await f.jobs.readForSave(f.id, "attempt")).toEqual({ kind: "expired" });
		expect(f.calls).toEqual(["task", "balance"]);
	},
);

test.each(["valid", "missing", "cancelled", "shared", "expired"])(
	"production Save status requires a current attempt and window (%s)",
	async (phase) => {
		await using f = await tracking();
		await f.change(sql`state='completed',save_due=${now},save_attempt='attempt',wallet_open=0`);
		f.state.interrupt = async (at) => {
			if (at !== "status") return;
			if (phase === "cancelled" || phase === "shared") await f.change(sql`save_attempt=NULL`);
			if (phase === "expired") f.state.time = now + 3 * day;
		};
		const refresh = phase === "shared" ? f.jobs.refresh(f.id) : undefined;
		const result = await f.jobs.readForSave(f.id, phase === "missing" ? undefined : "attempt");
		await refresh;
		expect(f.calls).toEqual(phase === "missing" ? [] : ["task"]);
		if (phase === "valid")
			expect(result).toEqual({
				kind: "delivered",
				delivery: { ...delivery, jobId: f.id, observedAt: f.state.time },
			});
		else if (phase === "expired") expect(result).toEqual({ kind: "expired" });
		else expect(result.kind).not.toBe("delivered");
		expect(f.links).toBeEmpty();
	},
);

test.each([
	["task", "before"],
	["task", "during"],
	["signer", "before"],
	["signer", "during"],
	["missing signer", "during"],
])(
	"production discards a closing sample on loss of authority (%s, %s the read)",
	async (change, when) => {
		await using f = await tracking();
		f.state.body = { code: 200, data: { task_id: "task", status: "failed", credits_amount: 0 } };
		f.state.interrupt = async (phase) => {
			if (
				when === "before" ? phase === "credential" && f.calls.length === 1 : phase === "balance"
			) {
				if (change === "signer") await f.rotateSigner();
				else if (change === "missing signer") await f.removeSigner();
				else await f.change(sql`task_id='other'`);
			}
		};
		await f.jobs.refresh(f.id);
		expect(f.calls).toEqual(when === "before" ? ["task"] : ["task", "balance"]);
		expect(await f.get()).toMatchObject({
			state: "failed",
			wallet_open: 0,
			wallet_after: null,
			wallet_after_at: null,
		});
		expect(f.links).toBeEmpty();
	},
);

test.each(["late", "removed", "changed", "signer"])(
	"production Save rechecks authority and expiry after sharing Refresh (%s)",
	async (phase) => {
		await using f = await tracking();
		await f.change(sql`state='completed',save_due=${now},save_attempt='attempt',wallet_open=0`);
		f.state.interrupt = async (at) => {
			if (at !== "readability" || !f.calls.length) return;
			if (phase === "late") f.state.time += day;
			else if (phase === "signer") await f.rotateSigner();
			else if (phase === "removed") await f.change(sql`save_attempt=NULL`);
			else await f.change(sql`contract=NULL`);
		};
		const [_, result] = await Promise.all([
			f.jobs.refresh(f.id),
			f.jobs.readForSave(f.id, "attempt"),
		]);
		expect(f.calls).toEqual(["task"]);
		expect(result.kind).not.toBe("delivered");
	},
);

test("production Save never starts a read when expiry crosses the credential lookup", async () => {
	await using f = await tracking();
	await f.change(sql`state='completed',save_due=${now},save_attempt='attempt',wallet_open=0`);
	f.state.interrupt = async (phase) => {
		if (phase === "credential") f.state.time = now + 3 * day;
	};
	expect(await f.jobs.readForSave(f.id, "attempt")).toEqual({ kind: "expired" });
	expect(f.calls).toBeEmpty();
});

test("later Refresh does not replace a pending production URL or renew its lifetime", async () => {
	await using f = await tracking();
	await f.jobs.refresh(f.id);
	f.state.time += day;
	await f.jobs.refresh(f.id);
	expect(f.calls).toEqual(["task", "balance", "task"]);
	expect(f.links).toEqual([{ ...delivery, jobId: f.id, observedAt: now + 2000 }]);
});

test("the first production link deadline still applies at the recovery GET", async () => {
	await using f = await tracking();
	await f.jobs.refresh(f.id);
	const deadline = f.state.time + day;
	f.state.time = deadline - 1;
	await f.change(sql`save_attempt='attempt'`);
	f.state.interrupt = async (phase) => {
		if (phase === "credential") f.state.time++;
	};
	expect(await f.jobs.readForSave(f.id, "attempt")).toEqual({ kind: "failed" });
	expect(f.calls).toEqual(["task", "balance"]);
});

test("a removed production result cannot use a leftover attempt token for Save", async () => {
	await using f = await tracking();
	await f.change(sql`state='completed',save_hold='removed',save_attempt='attempt',wallet_open=0`);
	expect((await f.jobs.readForSave(f.id, "attempt")).kind).not.toBe("delivered");
	expect(f.calls).toBeEmpty();
	await f.jobs.refresh(f.id);
	expect(f.calls).toEqual(["task"]);
	expect(f.links).toBeEmpty();
});

test.each([
	{ prior: true, available: true },
	{ prior: false, available: true },
	{ prior: false, available: false },
])("Refresh settles a paused Save or wakes it once (%j)", async ({ prior, available }) => {
	await using f = await tracking();
	if (prior) {
		await f.jobs.refresh(f.id);
		f.links.length = 0; // Restart loses the link but retains its cutoff.
		f.state.time += 2000;
	} else {
		await f.change(sql`state='completed',save_due=${now},wallet_open=0`);
	}
	await f.change(sql`save_attempt='attempt'`);
	f.state.body = { code: 403 };
	expect(await f.jobs.readForSave(f.id, "attempt")).toEqual({
		kind: "paused",
		note: "authorization",
	});
	await f.change(sql`save_attempt=NULL`);
	f.state.time += day;
	const observedAt = f.state.time;
	f.state.body = { code: 200, data: available ? finished : { ...finished, files: [] } };
	await f.jobs.refresh(f.id);
	f.state.time += 2000;
	f.state.body = { code: 200, data: finished };
	await f.jobs.refresh(f.id);
	// A 403 cannot start the clock, nor can Refresh renew an earlier URL.
	expect(f.calls).toEqual([...(prior ? ["task", "balance"] : []), "task", "task", "task"]);
	if (available) expect(f.links).toEqual([prior ? null : { ...delivery, jobId: f.id, observedAt }]);
	else {
		expect(f.links).toBeEmpty();
		expect(await f.get()).toMatchObject({ save_hold: "failed", save_due: null });
	}
});

test("an invalid stored production expiry cannot open a retrieval window", async () => {
	await using f = await tracking();
	await f.change(sql`expires_at='invalid'`);
	await f.jobs.resume();
	expect(f.timers.size).toBe(0);
	await f.jobs.refresh(f.id);
	expect(f.calls).toEqual(["task", "balance"]);
	expect(f.links).toBeEmpty();
	expect((await f.get())?.save_due).toBeNull();
});
