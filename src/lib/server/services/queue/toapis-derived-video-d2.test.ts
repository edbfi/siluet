import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { createDerivedVideoQueue, parseDerivedVideoRequest } from "./derived-video";

const model = "seedance-2-mini";
const taskId = "task_mini_1";
const key = {
	provider: "toapis",
	model,
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
};
const request = {
	operationKey: key,
	draft: {
		model,
		operation: key.operation,
		prompt: "A pier at sunrise",
		options: { resolution: "720p", duration: 8, aspect_ratio: "16:9", generate_audio: false },
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
};
const envelope = { id: taskId, model, object: "generation.task" };
let now: number;
let directory: string;
let db: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let sent: string[];
let reads: string[];
let transfers: number;
let submit: () => Response;
let status: () => Response;
let media: () => Response;
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });
const finished = (expired = false) =>
	Response.json({
		...envelope,
		status: "completed",
		expires_at: Math.floor(now / 1000) + (expired ? -1 : 1000),
		result: { type: "video", data: [{ url: "https://cdn.example.net/mini.mp4", format: "mp4" }] },
	});

beforeEach(async () => {
	now = 1_800_000_000_000;
	sent = [];
	reads = [];
	transfers = 0;
	submit = () => Response.json({ ...envelope, status: "queued" });
	status = () => Response.json({ ...envelope, status: "queued" });
	media = clip;
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	await providerStore(db).save("toapis", "fixture-key", now, false, 0);
	await db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([model])})`),
	);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function open() {
	const store = providerStore(db);
	const jobs = createJobTracking(db, store, {
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			if (init.method === "POST") {
				const body = JSON.parse(String(init.body));
				expect(body).toMatchObject({ model, generate_audio: false });
				sent.push(body.client_business_id);
				return submit();
			}
			reads.push(url.split("/").at(-1) ?? "");
			return status();
		},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(db, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport: {
			resolve: async () => "93.184.216.34",
			request: async () => {
				transfers++;
				return media();
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		db,
		createVideoAccess(db, store),
		jobs.dispatchVideo,
		{
			now: () => now,
			feeds: async () => ({}),
		},
	);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		queue,
		autoSave,
		async close() {
			jobs.close();
			await autoSave.close();
		},
	};
}

async function queueOnce() {
	runtime = await open();
	const input = parseDerivedVideoRequest(request, "review");
	if (!input) throw new Error("Missing draft.");
	const review = await runtime.queue.review("owner", input);
	if (!("token" in review)) throw new Error("Missing Mini Review.");
	const click = parseDerivedVideoRequest(
		{ ...request, token: review.token, acceptUnknown: true },
		"submit",
	);
	if (!click) throw new Error("Missing Mini claim request.");
	const claim = await runtime.queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error("Missing Mini claim.");
	return { ...runtime, id: claim.jobId, click };
}
async function settle(api: Awaited<ReturnType<typeof open>>) {
	await Bun.sleep(5);
	await api.autoSave.idle();
}

test("Mini recovers a lost acknowledgement only with the matching business ID", async () => {
	submit = () => new Response(null, { status: 502 });
	const { jobs, id } = await queueOnce();
	status = () => Response.json({ ...envelope, client_business_id: "wrong", status: "queued" });
	now += 5000;
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({ state: "unknown", canLookup: true });
	now += 5000;
	status = () => Response.json({ ...envelope, client_business_id: sent[0], status: "queued" });
	await jobs.lookup(id);
	expect((await jobs.list())[0]).toMatchObject({ state: "waiting", taskId });
	expect(reads).toEqual([sent[0], sent[0]]);
	expect(sent).toHaveLength(1);
});

test("Mini confirmed rejection replays its claim without a second POST", async () => {
	submit = () => Response.json({ error: { code: "invalid_request" } }, { status: 400 });
	const { jobs, queue, id, click } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ state: "rejected" });
	expect(await queue.submit("owner", click)).toEqual({ jobId: id });
	expect(sent).toHaveLength(1);
	expect(reads).toEqual([]);
});

test("Mini async-submit throttling records a provider cooldown", async () => {
	submit = () =>
		Response.json(
			{ error: { code: "rate_limit_exceeded" } },
			{
				status: 429,
				headers: { "retry-after": "30", "x-ratelimit-category": "async_submit" },
			},
		);
	const { jobs } = await queueOnce();
	expect((await jobs.list())[0]).toMatchObject({ throttled: true });
	const gate = await db.use((c) =>
		c.get<{ submit_after: number }>(
			sql`SELECT submit_after FROM provider_gate WHERE provider='toapis'`,
		),
	);
	expect(gate?.submit_after).toBeGreaterThanOrEqual(now + 30_000);
	expect(sent).toHaveLength(1);
});

test("an expired Mini result makes no download request", async () => {
	const api = await queueOnce();
	now += 10_000;
	status = () => finished(true);
	await api.jobs.refresh(api.id);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ state: "completed", library: "expired" });
	expect(transfers).toBe(0);
	expect(sent).toHaveLength(1);
});

test("Mini retries a failed CDN transfer and reopens the verified clip without generation", async () => {
	media = () => new Response(null, { status: 404 });
	const api = await queueOnce();
	status = () => finished();
	now += 10_000;
	await api.jobs.refresh(api.id);
	await settle(api);
	for (const wait of [30_000, 120_000]) {
		now += wait;
		api.autoSave.start();
		await settle(api);
	}
	expect((await api.jobs.list())[0]).toMatchObject({ library: "failed", retryable: true });
	media = clip;
	expect(await api.autoSave.retry(api.id)).toBe(true);
	await settle(api);
	expect((await api.jobs.list())[0]).toMatchObject({ library: "saved" });
	await api.close();
	runtime = undefined;
	await db.close();
	db = await openRuntimeInstallation(directory);
	expect(await createGallery(db).list()).toHaveLength(1);
	expect(sent).toHaveLength(1);
});
