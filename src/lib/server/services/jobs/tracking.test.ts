import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h264Aac, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import {
	buildSeedreamRequest,
	createSeedreamDraft,
	validateSeedreamDraft,
} from "../../../shared/image-studio/seedream";
import {
	buildZImageRequest,
	createZImageDraft,
	validateZImageDraft,
} from "../../../shared/image-studio/z-image";
import {
	seedanceEditOperation,
	seedanceKeyframeOperations,
} from "../../../shared/media-catalog/registry";
import type { ProviderId } from "../../../shared/providers/connections";
import { parseVideo } from "../../../shared/video-studio/request";
import { claimDraftMember } from "../../db/draft-batch";
import {
	claimFileSlots,
	fileAttemptStore,
	startFileUpload,
	undoFileUpload,
} from "../../db/file-attempt";
import { imageJobStore } from "../../db/image-job-store";
import { type Installation, openInstallation } from "../../db/installation";
import { resultLinkStore } from "../../db/job-result-links";
import {
	imagePollWindowMs,
	videoClaimWindowMs,
	videoJobPollingWindowMs,
} from "../../db/poll-windows";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { imageContract } from "../../providers/poyo/image-contracts";
import { createDraftBatches } from "../file-edit/draft-batches";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { galleryStorage } from "../gallery/storage";
import { imageJobContract, toapisVideoJobContract } from "../queue/contract";
import { createQueueDrafts } from "../queue/draft-queue";
import { positionedContract } from "../queue/positioned-contract";
import { reviewSigner } from "../queue/review-signature";
import { pendingTaskChecks, protectSubmission } from "./live-submissions";
import { createResultExpiry } from "./result-expiry";
import { createJobTracking, type DeliveryHandoff } from "./tracking";

const start = 1_799_000_000_000;
const taskId = "task-fixture-542";
const signedUrl = "https://cdn.example.net/media/sample.png?secret=signed-result-sentinel";
const referenceUrl =
	"https://reference-sentinel.example.net/reference-path.png?sig=reference-query#reference-fragment";
const prompt = "A vibrant orange prompt-sentinel";
const quote = { status: "unknown", reason: "missing-feed", maxAttempts: 1 } as const;
const credential = "key-sentinel";
let now: number;
let directory: string;
let installation: RuntimeInstallation;
let tracker: ReturnType<typeof createJobTracking> | undefined;

beforeEach(async () => {
	now = start;
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	const store = providerStore(installation);
	await store.save("poyo", credential, now, true, 0);
	await store.save("toapis", credential, now, true, 0, false, ["doubao-seedream-5-5"]);
});

afterEach(async () => {
	tracker?.close();
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

const latest = async (id = "job") => (await tracker?.list())?.find((job) => job.id === id);
const insert = (
	id = "job",
	provider: ProviderId = "toapis",
	model = provider === "poyo" ? "seedream-5.5" : "doubao-seedream-5-5",
	revision = 1,
) =>
	installation.use((db) =>
		db.run(sql`INSERT INTO image_job (id,binding,provider,revision,quote,state,created_at,model,poll_deadline)
			VALUES (${id},'binding',${provider},${revision},${JSON.stringify(quote)},'submitting',${now},
				${model},${now + imagePollWindowMs[provider]})`),
	);

type ScheduleRead = NonNullable<Parameters<typeof createJobTracking>[2]>["scheduleRead"];

function makeTracking(read: CheckFetch, onDelivery?: DeliveryHandoff, scheduleRead?: ScheduleRead) {
	tracker = createJobTracking(installation, providerStore(installation), {
		fetch: read,
		now: () => now,
		random: () => 0,
		onDelivery,
		...(scheduleRead && { scheduleRead }),
	});
	return tracker;
}

function dispatch(provider: ProviderId, id = "job", reference?: string) {
	const draft = createSeedreamDraft(provider, reference ? "edit" : "generate");
	const validation = validateSeedreamDraft({
		...draft,
		prompt,
		references: reference
			? [{ kind: "url", url: reference, hostname: new URL(reference).hostname }]
			: [],
	});
	if (!validation.ok || !tracker) throw new Error("Invalid fixture");
	return tracker.dispatch(
		id,
		provider,
		credential,
		buildSeedreamRequest(validation.input, (reference) =>
			reference.kind === "url" ? reference.url : "",
		),
	);
}

async function reopen(read: CheckFetch, scheduleRead?: ScheduleRead) {
	tracker?.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	return makeTracking(read, undefined, scheduleRead);
}

const acceptToapis = () => Response.json({ id: taskId, status: "pending" });
const completedToapis = () =>
	Response.json({
		id: taskId,
		status: "completed",
		expires_at: (start + 300_000) / 1_000,
		result: { type: "image", data: [{ url: signedUrl }] },
		billing: { status: "settled", credits: "1.007", cost_usd: "0.0215" },
	});

function retainedLink(id: string, role: "primary" | "alternate" = "primary") {
	const links = resultLinkStore(installation, () => now);
	return installation.use((db) =>
		db.transaction((tx) => links.disclose(tx, id, { position: 1, role })),
	);
}

const refuse = (event: string) =>
	sql.raw(`CREATE TRIGGER refused BEFORE ${event} BEGIN SELECT RAISE(ABORT,'refused'); END`);

describe.each([
	["image", "job", () => insert("job", "poyo"), () => dispatch("poyo")],
	[
		"video",
		"video",
		() => insertH3("video"),
		() => tracker?.dispatchVideo("video", credential, h3Target),
	],
] as const)("an error around a %s request", (_, id, claim, send) => {
	const posts: string[] = [];
	const read: CheckFetch = async (url, init) => {
		if (init.method !== "POST") return Response.json({ code: 200, data: { credits_amount: 100 } });
		posts.push(url);
		return Response.json({ code: 200, data: { task_id: taskId } });
	};
	beforeEach(() => {
		posts.length = 0;
	});

	test.each([
		["dispatch start", refuse("UPDATE OF dispatch_started_at ON image_job")],
		["balance", refuse("UPDATE OF wallet_before ON image_job")],
		["send reservation", refuse("INSERT ON provider_start")],
	])("a failed %s before it ends the job as interrupted, also after a restart", async (_, fail) => {
		makeTracking(read);
		await claim();
		await installation.use((db) => db.run(fail));
		await expect(send()).rejects.toThrow();
		const interrupted = {
			state: "rejected",
			skipped: "interrupted",
			task_id: null,
			wallet_open: 0,
		};
		expect(await imageJobStore(installation).get(id)).toMatchObject(interrupted);
		await installation.use((db) => db.run(sql`DROP TRIGGER refused`));
		await reopen(read);
		await tracker?.resume();
		expect(await imageJobStore(installation).get(id)).toMatchObject(interrupted);
		expect(posts).toEqual([]);
	});

	test.each(["before its dispatch", "during its balance read"])(
		"a shutdown %s ends the job as interrupted, also after a restart",
		async (when) => {
			let closing: Promise<unknown> | undefined;
			const close = () => {
				closing ??= tracker?.close();
			};
			makeTracking(async (url, init) => {
				if (init.method !== "POST") close();
				return read(url, init);
			});
			await claim();
			if (when === "before its dispatch") close();
			await send();
			await closing;
			const interrupted = { state: "rejected", skipped: "interrupted", wallet_open: 0 };
			expect(await imageJobStore(installation).get(id)).toMatchObject(interrupted);
			await reopen(read);
			await tracker?.resume();
			expect(await imageJobStore(installation).get(id)).toMatchObject(interrupted);
			expect(posts).toEqual([]);
		},
	);

	test("a second dispatch that fails leaves the first one its open request and its task", async () => {
		const use = installation.use;
		let fail = false;
		const failing = spyOn(installation, "use").mockImplementation(((work) => {
			if (!fail) return use(work);
			fail = false;
			return Promise.reject(new Error("refused read"));
		}) as typeof use);
		const posted = Promise.withResolvers<void>();
		const answer = Promise.withResolvers<void>();
		try {
			makeTracking(async (url, init) => {
				if (init.method === "POST") {
					posted.resolve();
					await answer.promise;
				}
				return read(url, init);
			});
			await claim();
			const first = send();
			await posted.promise;
			fail = true;
			await expect(send()).rejects.toThrow("refused read");
			expect(await imageJobStore(installation).get(id)).toMatchObject({
				state: "submitting",
				skipped: null,
			});
			answer.resolve();
			await first;
			expect(await imageJobStore(installation).get(id)).toMatchObject({
				state: "waiting",
				skipped: null,
				task_id: taskId,
			});
			expect(posts).toHaveLength(1);
		} finally {
			answer.resolve();
			failing.mockRestore();
		}
	});

	test("a failed record of its answer stays uncertain", async () => {
		makeTracking(read);
		await claim();
		await installation.use((db) => db.run(refuse("UPDATE OF task_id ON image_job")));
		await expect(send()).rejects.toThrow();
		expect(posts).toHaveLength(1);
		await installation.use((db) => db.run(sql`DROP TRIGGER refused`));
		await reopen(read);
		await tracker?.resume();
		expect(await imageJobStore(installation).get(id)).toMatchObject({
			state: "unknown",
			skipped: null,
		});
	});
});

test("a dispatch that may not start leaves the job as it is", async () => {
	makeTracking(async () => {
		throw new Error("Unexpected request");
	});
	await insert("job", "poyo");
	const before = await imageJobStore(installation).get("job");
	await dispatch("toapis");
	expect(await imageJobStore(installation).get("job")).toEqual(before);
});

test("lookup stores the recovered task's links independently of a failed video preview", async () => {
	const backup = "https://cdn.example.net/fallback.mov?sig=backup#one";
	const jobs = makeTracking(async (_url, init) => {
		if (init.method === "POST") return Response.json({}, { status: 503 });
		return Response.json({
			...completedEdit(),
			result: { type: "video", data: [{ url: signedUrl, fallback_url: backup, format: "mov" }] },
		});
	});
	await insertEdit();
	await jobs.dispatchVideo("edit", credential, editTarget());
	now += 5000;
	await jobs.lookup("edit");
	expect(await imageJobStore(installation).get("edit")).toMatchObject({
		state: "completed",
		task_id: "task_edit",
		completion_seen: 1,
	});
	await reopen(async () => {
		throw new Error("No extra status read");
	});
	expect(await retainedLink("edit")).toMatchObject({ url: signedUrl });
	expect(await retainedLink("edit", "alternate")).toMatchObject({ url: backup });
	expect(JSON.stringify(await latest("edit"))).not.toContain("signed-result-sentinel");
});

test("an ambiguous video status can shorten the Save handoff without replacing the Jobs link", async () => {
	const jobs = makeTracking(async (_url, init) =>
		Response.json(init.method === "POST" ? { ...editTask, status: "queued" } : completedEdit()),
	);
	await insertEdit();
	await jobs.dispatchVideo("edit", credential, editTarget());
	now += 5000;
	await jobs.refresh("edit");
	const prior = await retainedLink("edit");
	expect(prior?.url).toBe(signedUrl);
	const cutoff = now + 30_000;
	const fresh = "https://cdn.example.net/recovery.mp4";
	const calls: string[] = [];
	const recovered = await reopen(async () => {
		calls.push("status");
		if (calls.length > 1) return new Response(null, { status: 404 });
		const body = completedEdit(cutoff / 1000);
		body.result.data[0].url = fresh;
		return new Response(
			JSON.stringify(body).replace('"progress":100', '"progress":99,"progress":100'),
		);
	});
	now += 10_000;
	const worker = createAutoSave(installation, {
		readForSave: recovered.readForSave,
		readability: providerStore(installation).jobReadability,
		now: () => now,
		transport: {
			async resolve() {
				calls.push("dns");
				now = cutoff;
				return "93.184.216.34";
			},
			async request() {
				calls.push("media");
				return new Response(null, { status: 404 });
			},
		},
	});
	try {
		worker.start();
		await worker.idle();
		worker.recheck();
		await worker.idle();
	} finally {
		await worker.close();
	}
	expect(calls).toEqual(["status", "dns"]);
	expect(await imageJobStore(installation).get("edit")).toMatchObject({
		save_due: null,
		save_hold: "failed",
		save_tries: 0,
	});
	expect(await retainedLink("edit")).toEqual(prior);
});

test("Retry without a usable result ends a paused download after one read", async () => {
	let reads = 0;
	const jobs = makeTracking(async (_url, init) => {
		if (init.method === "POST") return acceptToapis();
		reads++;
		if (reads === 1) return completedToapis();
		if (reads === 2) return new Response(null, { status: 401 });
		return Response.json({ id: taskId, status: "completed", result: { type: "image", data: [] } });
	});
	await insert();
	await dispatch("toapis");
	now += 5000;
	await jobs.refresh("job");
	now += 5000;
	expect(await jobs.readForSave("job")).toMatchObject({ kind: "paused" });
	now += 5000;
	expect(await jobs.refreshPausedSave("job")).toBeFalse();
	expect(await imageJobStore(installation).get("job")).toMatchObject({
		save_hold: "failed",
		save_due: null,
		save_tries: 0,
	});
	expect(reads).toBe(3);
	expect((await retainedLink("job"))?.url).toBe(signedUrl);
});

test("completed link Refresh backs off consecutive temporary failures and resets on success", async () => {
	let response = completedToapis;
	const jobs = makeTracking(async (_url, init) =>
		init.method === "POST" ? acceptToapis() : response(),
	);
	await insert();
	await dispatch("toapis");
	now += 5000;
	await jobs.refresh("job");
	response = () => new Response(null, { status: 503 });
	now += 5000;
	for (const delay of [10_000, 20_000]) {
		await jobs.refresh("job", "status");
		expect((await imageJobStore(installation).get("job"))?.next_read_at).toBe(now + delay);
		now += delay;
	}
	response = completedToapis;
	await jobs.refresh("job", "status");
	expect((await imageJobStore(installation).get("job"))?.read_failures).toBe(0);
});

test("link-only Refresh after restart cannot resume Save or share a replacement URL with Save", async () => {
	const calls: string[] = [];
	const ready = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const jobs = makeTracking(async (_url, init) =>
		init.method === "POST" ? acceptToapis() : completedToapis(),
	);
	await insert();
	await dispatch("toapis");
	now += 5000;
	await jobs.refresh("job");
	const earlier = await imageJobStore(installation).get("job");
	if (!earlier) throw new Error("Missing completed job");
	expect(earlier).toMatchObject({ state: "completed", save_due: now, save_tries: 0 });
	const fresh = "https://cdn.example.net/renewed.png#signed";
	await reopen(async () => {
		throw new Error("No startup requests");
	});
	expect(await retainedLink("job")).toMatchObject({ url: signedUrl });
	tracker?.close();
	const restarted = makeTracking(
		async (url, init) => {
			calls.push(`${init.method} ${url}`);
			ready.resolve();
			await finish.promise;
			return Response.json({
				id: taskId,
				status: "completed",
				expires_at: (start + 600_000) / 1000,
				result: { type: "image", data: [{ url: fresh }] },
			});
		},
		() => calls.push("Save handoff"),
	);
	now += 10_000;
	const refresh = restarted.refresh("job", "status");
	await ready.promise;
	const saving = restarted.readForSave("job");
	finish.resolve();
	await refresh;
	expect(await saving).toMatchObject({ kind: "cooldown" });
	expect(calls).toEqual([`GET https://api.toapis.com/v1/images/generations/${taskId}`]);
	expect(await retainedLink("job")).toMatchObject({ url: fresh, deadline: start + 300_000 });
	expect(await imageJobStore(installation).get("job")).toEqual({
		...earlier,
		next_read_at: expect.any(Number),
	});
});

test("Refresh of a paused download settles billing only for a matching completion", async () => {
	let response = () =>
		Response.json({
			id: taskId,
			status: "completed",
			expires_at: (start + 300_000) / 1_000,
			billing: { status: "pending" },
			result: { type: "image", data: [{ url: signedUrl }] },
		});
	let deliveries = 0;
	const jobs = makeTracking(
		async (_url, init) => (init.method === "POST" ? acceptToapis() : response()),
		() => deliveries++,
	);
	await insert();
	await dispatch("toapis");
	now += 5000;
	await jobs.refresh("job");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET pause_reason='status-size' WHERE id='job'`),
	);
	const store = imageJobStore(installation);
	const paused = await store.get("job");
	if (!paused) throw new Error("Missing paused job");
	expect(paused.billing).toEqual(JSON.stringify({ status: "unknown" }));
	expect(deliveries).toBe(1);
	response = () =>
		Response.json({
			id: taskId,
			model: "other",
			status: "completed",
			billing: { status: "settled", credits: "5", cost_usd: "1" },
			result: { type: "image", data: [{ url: signedUrl }] },
		});
	now += 10_000;
	await jobs.refresh("job", "status");
	expect((await store.get("job"))?.billing).toEqual(paused.billing);
	response = completedToapis;
	now += 10_000;
	await jobs.refresh("job", "status");
	expect(await store.get("job")).toEqual({
		...paused,
		next_read_at: expect.any(Number),
		billing: JSON.stringify({ status: "settled", credits: "1.007", usd: "0.0215" }),
	});
	for (const model of ["other", undefined]) {
		response = () =>
			Response.json({ id: taskId, model, status: "failed", error: { reason: "service_busy" } });
		now += 10_000;
		await jobs.refresh("job", "status");
		expect(await store.get("job")).toEqual({
			...paused,
			next_read_at: expect.any(Number),
			billing: JSON.stringify(
				model ? { status: "settled", credits: "1.007", usd: "0.0215" } : { status: "conflicting" },
			),
		});
	}
	expect(deliveries).toBe(1);
});

test.each(["status", undefined] as const)(
	"a conflicting ToAPIs model cannot expire or replace a retained link on %s",
	async (action) => {
		let response = completedToapis;
		const jobs = makeTracking(async (_url, init) =>
			init.method === "POST" ? acceptToapis() : response(),
		);
		await insert();
		await dispatch("toapis");
		now += 5000;
		await jobs.refresh("job");
		const before = await retainedLink("job");
		expect(before).toMatchObject({ url: signedUrl, deadline: start + 300_000 });
		const file = { url: "https://cdn.example.net/other.png" };
		for (const conflict of [
			{ model: "wrong", result: { data: [file] } },
			{ model_id: "wrong", result: { data: [] } },
			{ result: { model: "wrong", data: [file] } },
			{ result: { data: [{ ...file, model: "wrong" }] } },
			{ result: { data: [{ ...file, model: "wrong", role: "input" }] } },
		]) {
			now += 10_000;
			response = () =>
				Response.json({
					id: taskId,
					status: "completed",
					expires_at: now / 1000,
					...conflict,
				});
			await jobs.refresh("job", action);
			expect((await imageJobStore(installation).get("job"))?.expires_at).toBe(start + 300_000);
			expect(await retainedLink("job")).toEqual(before);
		}
	},
);

async function completeLayer(read: CheckFetch, onDelivery?: DeliveryHandoff) {
	const contract = positionedContract(2, "image/png", false);
	await insert("job", "poyo", contract.operationKey.model);
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET operation=${contract.operationKey.operation},
			contract=${JSON.stringify(contract)}, state='waiting', task_id=${taskId},
			submission_recorded_at=${now} WHERE id='job'`),
	);
	const jobs = makeTracking(read, onDelivery);
	now += 5000;
	await jobs.refresh("job");
	expect(await retainedLink("job")).toMatchObject({ url: signedUrl, deadline: now + 86_400_000 });
	return jobs;
}

function layerResult(url: string) {
	return Response.json({
		code: 200,
		data: {
			task_id: taskId,
			status: "finished",
			credits_amount: 5,
			files: [{ file_type: "image", file_url: url, layer: { z_index: 0 } }],
		},
	});
}

test("a fresh layer URL gets its own day after Save expires within the three-day window", async () => {
	const day = 86_400_000;
	await completeLayer(async () => layerResult(signedUrl));
	const before = await imageJobStore(installation).get("job");
	if (!before) throw new Error("Missing completed layer job");
	expect(before).toMatchObject({ expires_at: now + day, save_due: now });
	now += day + 1;
	await resultLinkStore(installation, () => now).sweep();
	let url = signedUrl;
	let reads = 0;
	const jobs = await reopen(async () => {
		reads++;
		return layerResult(url);
	});
	await jobs.refresh("job", "status");
	expect(await retainedLink("job")).toBeNull();
	now += 10_000;
	url = "https://cdn.example.net/layer.png?sig=second";
	await jobs.refresh("job", "status");
	expect(reads).toBe(2);
	expect(await retainedLink("job")).toMatchObject({ url, deadline: now + day });
	now += day;
	expect(await retainedLink("job")).toBeNull();
	url = "https://cdn.example.net/layer.png?sig=third";
	await jobs.refresh("job", "status");
	expect(await retainedLink("job")).toMatchObject({ url, deadline: start + 3 * day });
	expect(await imageJobStore(installation).get("job")).toEqual({
		...before,
		next_read_at: expect.any(Number),
	});
	now = start + 3 * day;
	expect(await retainedLink("job")).toBeNull();
});

test("Retry download cannot claim success from a concurrent layer link Refresh", async () => {
	const ready = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	let reads = 0;
	let deliveries = 0;
	const jobs = await completeLayer(
		async () => {
			reads++;
			if (reads === 2) return new Response(" ".repeat(256 * 1024 + 1));
			if (reads === 3) {
				ready.resolve();
				await finish.promise;
			}
			return layerResult(signedUrl);
		},
		() => deliveries++,
	);
	now += 10_000;
	expect(await jobs.readForSave("job")).toEqual({ kind: "paused", note: "status-size" });
	const paused = await imageJobStore(installation).get("job");
	if (!paused) throw new Error("Missing paused layer job");
	now += 10_000;
	const refresh = jobs.refresh("job", "status");
	await ready.promise;
	const retry = jobs.refreshPausedSave("job");
	// Queue behind Retry’s eligibility check before releasing the held read.
	expect((await imageJobStore(installation).get("job"))?.pause_reason).toBe("status-size");
	finish.resolve();
	await refresh;
	expect(await retry).toBe(false);
	expect(reads).toBe(3);
	expect(deliveries).toBe(1);
	expect(await imageJobStore(installation).get("job")).toEqual({
		...paused,
		next_read_at: expect.any(Number),
	});
	now += 10_000;
	expect(await jobs.refreshPausedSave("job")).toBe(true);
	expect(reads).toBe(4);
	expect(deliveries).toBe(2);
	expect((await imageJobStore(installation).get("job"))?.pause_reason).toBeNull();
});

test("an empty Refresh can shorten Jobs retention without affecting the Save clock", async () => {
	let response = completedToapis;
	const timers = manualTimers();
	const expiry = createResultExpiry(installation, () => now, timers.scheduleRead);
	await expiry.start();
	let rechecking: Promise<void> | undefined;
	tracker = createJobTracking(installation, providerStore(installation), {
		fetch: async (_url, init) => (init.method === "POST" ? acceptToapis() : response()),
		now: () => now,
		random: () => 0,
		onResultLinksChanged: () => {
			rechecking = expiry.changed();
		},
	});
	await insert();
	await dispatch("toapis");
	now += 5000;
	await tracker.refresh("job");
	await rechecking;
	expect(timers.due.at(-1)?.delay).toBe(295_000);
	const cutoff = start + 30_000;
	response = () =>
		Response.json({
			id: taskId,
			status: "completed",
			expires_at: cutoff / 1000,
			result: { type: "image", data: [] },
		});
	now += 10_000;
	await tracker.refresh("job", "status");
	await rechecking;
	expect(timers.due.at(-1)?.delay).toBe(15_000);
	expect((await imageJobStore(installation).get("job"))?.expires_at).toBe(start + 300_000);
	expect((await retainedLink("job"))?.deadline).toBe(cutoff);
	now = cutoff;
	await timers.fire();
	await expiry.close();
	expect(await installation.use((db) => db.all(sql`SELECT job_id FROM job_result_window`))).toEqual(
		[],
	);
	const restarted = await reopen(async () => completedToapis());
	await restarted.refresh("job", "status");
	expect(await retainedLink("job")).toBeNull();
	expect((await imageJobStore(installation).get("job"))?.expires_at).toBe(start + 300_000);
});

test("startup keeps an orphaned claim uncertain and never sends its reserved attempt", async () => {
	await insert();
	let calls = 0;
	const jobs = makeTracking(async () => {
		calls++;
		return acceptToapis();
	});
	await jobs.resume();
	await jobs.resume();
	await dispatch("toapis");
	await jobs.refresh("job");
	expect(await latest()).toMatchObject({
		state: "unknown",
		quote,
		canRefresh: false,
		library: "none",
		message: expect.stringContaining("provider history"),
	});
	expect(calls).toBe(0);
});

test("durable acknowledgement resumes automatic reads without resubmitting", async () => {
	let submits = 0;
	const readArrived = Promise.withResolvers<void>();
	const jobs = makeTracking(async (_url, request) => {
		if (request.method !== "POST") throw new Error("Only submission expected");
		submits++;
		return acceptToapis();
	});
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	expect(await latest()).toMatchObject({
		state: "waiting",
		nextReadAt: start + 5_000,
		tracking: "automatic",
	});
	const restarted = await reopen(async (url, request) => {
		if (request.method === "POST") submits++;
		expect(url).toBe(`https://api.toapis.com/v1/images/generations/${taskId}`);
		readArrived.resolve();
		return completedToapis();
	});
	now += 5_000;
	await restarted.resume();
	await readArrived.promise;
	await restarted.refresh("job");
	expect(submits).toBe(1);
	expect(await latest()).toMatchObject({
		state: "completed",
		tracking: "done",
		library: "waiting",
	});
});

test.each([
	[
		"failed",
		"reference_media_unreadable",
		"The provider could not read one or more reference images.",
	],
	["failed", "private-unknown-reason", "The provider reported that the job failed."],
	["completed", null, null],
] as const)(
	"ToAPIs edit stores only bounded status data after %s (%s) and restart",
	async (state, reason, message) => {
		const echo = { prompt, input_media_errors: [{ message: referenceUrl }] };
		let submits = 0;
		let reads = 0;
		const read: CheckFetch = async (url, request) => {
			if (request.method === "POST") {
				submits++;
				expect(url).toBe("https://api.toapis.com/v1/images/generations");
				expect(JSON.parse(String(request.body))).toMatchObject({
					prompt,
					image_urls: [referenceUrl],
				});
				return Response.json({ id: taskId, status: "pending", metadata: echo });
			}
			reads++;
			expect(url).toBe(`https://api.toapis.com/v1/images/generations/${taskId}`);
			return Response.json(
				state === "failed"
					? {
							id: taskId,
							status: state,
							error: { ...echo, reason: reads === 1 ? reason : undefined },
						}
					: { id: taskId, status: state, metadata: echo, result: { data: [{ url: signedUrl }] } },
			);
		};
		const jobs = makeTracking(read);
		await jobs.resume();
		await insert();
		await dispatch("toapis", "job", referenceUrl);
		now += 5_000;
		await jobs.refresh("job");
		expect(await latest()).toMatchObject({ state, message });
		const restarted = await reopen(read);
		await restarted.resume();
		expect(await latest()).toMatchObject({ state, message });
		now += 5_000;
		if (state === "completed")
			expect(await restarted.readForSave("job")).toEqual({
				kind: "delivered",
				delivery: { url: signedUrl, fallback: null },
			});
		else await restarted.refresh("job");
		expect(await latest()).toMatchObject({ state, message });
		expect(submits).toBe(1);
		expect(reads).toBe(2);
		const rows = await installation.use((db) => db.all(sql`SELECT * FROM image_job`));
		expect(rows).toMatchObject([
			{ failure_reason: reason === "reference_media_unreadable" ? reason : null },
		]);
		const serialized = JSON.stringify([rows, await restarted.list()]);
		for (const privateValue of [
			credential,
			prompt,
			signedUrl,
			"reference-sentinel",
			"reference-path",
			"reference-query",
			"reference-fragment",
			"private-unknown-reason",
		])
			expect(serialized).not.toContain(privateValue);
	},
);

test("automatic tracking starts with the durable acknowledgement even after a slow submission", async () => {
	await insert();
	makeTracking(async () => {
		now += 25_000;
		return acceptToapis();
	});
	await dispatch("toapis");
	expect(await imageJobStore(installation).get("job")).toMatchObject({
		poll_deadline: now + imagePollWindowMs.toapis,
	});
	const restarted = await reopen(async () => Response.json({ id: taskId, status: "queued" }));
	now = start + 305_000;
	await restarted.resume();
	expect(await latest()).toMatchObject({ tracking: "automatic", checksResumeAt: null });
});

test("a successful completed status can be saved after its normal read interval", async () => {
	const jobs = makeTracking(async (_url, request) => {
		if (request.method === "POST") return acceptToapis();
		const completed = completedToapis();
		completed.headers.set("Retry-After", "99999999999");
		return completed;
	});
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now += 5_000;
	await jobs.refresh("job");
	expect(await latest()).toMatchObject({ state: "completed", nextReadAt: now + 5_000 });
	expect(await jobs.readForSave("job")).toEqual({ kind: "cooldown", until: now + 5_000 });
	now += 5_000;
	expect(await jobs.readForSave("job")).toEqual({
		kind: "delivered",
		delivery: { url: signedUrl, fallback: null },
	});
});

test("Retry-After survives restart, blocks Refresh and Save, and permits one shared later read", async () => {
	let reads = 0;
	const read: CheckFetch = async (_url, request) => {
		if (request.method === "POST") return acceptToapis();
		reads++;
		if (reads === 2) return new Response(null, { status: 429, headers: { "Retry-After": "180" } });
		return completedToapis();
	};
	const jobs = makeTracking(read);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	await jobs.refresh("job");
	expect(reads).toBe(0);
	now += 5_000;
	await jobs.refresh("job");
	now += 5_000;
	expect(await jobs.readForSave("job")).toEqual({ kind: "failed" });
	expect(await latest()).toMatchObject({
		state: "completed",
		nextReadAt: now + 180_000,
		library: "waiting",
		billing: { status: "settled", credits: "1.007", usd: "0.0215" },
	});
	const restarted = await reopen(read);
	await restarted.resume();
	await Promise.all([restarted.refresh("job"), restarted.readForSave("job")]);
	expect(reads).toBe(2);
	now += 180_000;
	const [, observed] = await Promise.all([restarted.refresh("job"), restarted.readForSave("job")]);
	expect(reads).toBe(3);
	expect(observed).toEqual({ kind: "delivered", delivery: { url: signedUrl, fallback: null } });
	const rows = await installation.use((db) => db.all(sql`SELECT * FROM image_job`));
	const serialized = JSON.stringify([rows, await restarted.list()]);
	for (const privateValue of [credential, prompt, signedUrl])
		expect(serialized).not.toContain(privateValue);
	expect(await restarted.list()).not.toEqual(
		expect.arrayContaining([expect.objectContaining({ task_id: taskId })]),
	);
});

test("a ToAPIs image tracks automatically for 300 s, then rests until its next span, and Refresh reads the original task", async () => {
	let reads = 0;
	const read: CheckFetch = async (_url, request) => {
		if (request.method === "POST") return acceptToapis();
		reads++;
		return Response.json({ id: taskId, status: "in_progress" });
	};
	const jobs = makeTracking(read);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	const timers = manualTimers();
	const restarted = await reopen(read, timers.scheduleRead);
	now += 299_000;
	await restarted.resume();
	expect(await latest()).toMatchObject({ tracking: "automatic" });
	expect(timers.due).toHaveLength(1);
	// The read queued at +299 s fires after the span ends, reads nothing and waits for the next span.
	now = start + 300_000;
	await timers.fire();
	expect(await latest()).toMatchObject({
		tracking: "resting",
		checksResumeAt: start + 600_000,
		canRefresh: true,
	});
	expect(timers.due).toMatchObject([{ delay: 300_000 }]);
	expect(reads).toBe(0);
	await restarted.refresh("job");
	expect(reads).toBe(1);
	expect(await latest()).toMatchObject({ tracking: "resting", state: "running" });
});

test("a NULL image deadline resumes on manual Refresh with no automatic read", async () => {
	let reads = 0;
	const read: CheckFetch = async (_url, request) => {
		if (request.method === "POST") return acceptToapis();
		reads++;
		return Response.json({ id: taskId, status: "in_progress" });
	};
	const jobs = makeTracking(read);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET poll_deadline=NULL WHERE id='job'`),
	);
	const timers = manualTimers();
	const restarted = await reopen(read, timers.scheduleRead);
	now += 5_000;
	await restarted.resume();
	expect(timers.due).toHaveLength(0);
	expect(await latest()).toMatchObject({
		state: "waiting",
		tracking: "manual",
		trackingEnd: null,
		checksResumeAt: null,
		canRefresh: true,
		nextReadAt: start + 5_000,
	});
	expect(reads).toBe(0);
	// The store refuses an automatic read on a NULL deadline in SQL as well.
	expect(
		await imageJobStore(installation).reserveRead("job", "null-deadline", () => now, 1_000, true),
	).toBeUndefined();
	await restarted.refresh("job");
	expect(reads).toBe(1);
	expect(await latest()).toMatchObject({
		tracking: "manual",
		state: "running",
	});
});

test("unknown status and authorization pause reads while keeping the last provider state", async () => {
	const responses = [
		Response.json({ id: taskId, status: "in_progress" }),
		Response.json({ id: taskId, status: "private-unsupported-sentinel" }),
		new Response(null, { status: 401 }),
	];
	let reads = 0;
	const jobs = makeTracking(async (_url, request) =>
		request.method === "POST" ? acceptToapis() : (responses[reads++] ?? completedToapis()),
	);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now += 5_000;
	await jobs.refresh("job");
	now += 5_000;
	await jobs.refresh("job");
	expect(await latest()).toMatchObject({ tracking: "paused", state: "running", canRefresh: true });
	expect(JSON.stringify(await latest())).not.toContain("private-unsupported-sentinel");
	now += 5_000;
	await jobs.refresh("job");
	expect(await latest()).toMatchObject({ tracking: "paused", state: "running", canRefresh: true });
	expect(await jobs.needsCredential("toapis")).toBe(true);
	await installation.use((db) =>
		db.run(sql`UPDATE provider_credential SET revision=2
		WHERE provider='toapis'`),
	);
	now += 5_000;
	await jobs.refresh("job");
	expect(reads).toBe(3);
	expect(await latest()).toMatchObject({
		tracking: "paused",
		state: "running",
		canRefresh: false,
		message: expect.stringContaining("original API key"),
	});
	expect(await jobs.needsCredential("toapis")).toBe(false);
});

test("a stored contract selects its adapter; an unknown adapter version is held with no read", async () => {
	const statusReads: string[] = [];
	const jobs = makeTracking(async (url, request) => {
		if (request.method === "POST") return Response.json({ code: 200, data: { task_id: taskId } });
		if (String(url).includes("/api/user/balance"))
			return Response.json({ code: 200, data: { credits_amount: 10 } });
		statusReads.push(String(url));
		return Response.json({ code: 200, data: { task_id: taskId, status: "running" } });
	});
	await jobs.resume();
	const contract = (adapter: string) =>
		JSON.stringify({
			v: 1,
			adapter,
			statusRoute: "GET /api/generate/status/{task_id}",
		});
	for (const [id, stored] of [
		["shipped", null],
		["current", contract("poyo-image-v1")],
		["newer", contract("poyo-image-v9")],
	] as const) {
		await insert(id, "poyo");
		await installation.use((db) =>
			db.run(sql`UPDATE image_job SET contract=${stored} WHERE id=${id}`),
		);
		await dispatch("poyo", id);
	}
	// Poyo.ai reads are spaced, so each refresh waits out the one before.
	for (const id of ["shipped", "current", "newer"]) {
		now += 10_000;
		await jobs.refresh(id);
	}
	// A NULL contract keeps the shipped path; the current version reads the same status route.
	expect(statusReads).toEqual([
		`https://api.poyo.ai/api/generate/status/${taskId}`,
		`https://api.poyo.ai/api/generate/status/${taskId}`,
	]);
	expect(await latest("shipped")).toMatchObject({ state: "running" });
	expect(await latest("current")).toMatchObject({ state: "running" });
	expect(await latest("newer")).toMatchObject({
		tracking: "paused",
		state: "waiting",
		message: "A newer version of Siluet recorded this job. Update Siluet to check its status.",
	});
});

test("a derived job whose row a re-pin removed dispatches, recovers and delivers from its contract", async () => {
	const posts: unknown[] = [];
	const jobs = makeTracking(async (url, request) => {
		if (request.method === "POST") {
			posts.push(JSON.parse(String(request.body)));
			return Response.json({ code: 200, data: { task_id: taskId } });
		}
		if (String(url).includes("/api/user/balance"))
			return Response.json({ code: 200, data: { credits_amount: 10 } });
		return Response.json({
			code: 200,
			data: {
				task_id: taskId,
				status: "finished",
				files: [{ file_type: "image", file_url: signedUrl }],
			},
		});
	});
	// A balance-verified Poyo.ai key without the Seedream check serves every derived row.
	expect(await providerStore(installation).save("poyo", credential, now, false, 1)).toBe(true);
	await jobs.resume();
	// No projection lists this model: the claim's stored contract is all recovery needs.
	await insert("retired", "poyo", "retired-derived-model", 2);
	await installation.use((db) =>
		db.run(
			sql`UPDATE image_job SET contract=${JSON.stringify({
				v: 1,
				adapter: "poyo-image-v1",
				statusRoute: "GET /api/generate/status/{task_id}",
			})} WHERE id='retired'`,
		),
	);
	const request = {
		method: "POST",
		url: "https://api.poyo.ai/api/generate/submit",
		body: {
			model: "retired-derived-model",
			input: { prompt, n: 1, enable_safety_checker: false },
		},
	} as const;
	if (!tracker) throw new Error("No tracker.");
	await tracker.dispatch("retired", "poyo", credential, request);
	expect(posts).toEqual([request.body]);
	now += 10_000;
	await jobs.refresh("retired");
	expect(await latest("retired")).toMatchObject({ state: "completed" });
	now += 10_000;
	expect(await jobs.readForSave("retired")).toEqual({
		kind: "delivered",
		delivery: { url: signedUrl, fallback: null },
	});
	expect(posts).toHaveLength(1);
});

for (const [label, file_url] of [
	["the model guide’s empty file placeholder", ""],
	["a file placeholder with a valid URL", signedUrl],
]) {
	test(`Poyo.ai Image Translator never downloads or publishes ${label}`, async () => {
		const key = {
			provider: "poyo",
			model: "poyo-ai/image-translator",
			route: "POST /api/generate/submit",
			operation: "image-translation",
		} as const;
		const contract = imageJobContract(key, imageContract(key) ?? null, undefined);
		const jobs = makeTracking(
			async (url, request) => {
				if (url.endsWith("/api/user/balance"))
					return Response.json({ code: 200, data: { credits_amount: 20 } });
				if (request.method === "POST")
					return Response.json({ code: 200, data: { task_id: taskId } });
				expect(url).toBe(`https://api.poyo.ai/api/generate/status/${taskId}`);
				return Response.json({
					code: 200,
					data: {
						task_id: taskId,
						status: "finished",
						credits_amount: 10,
						files: [{ file_type: "file", file_url }],
					},
				});
			},
			(id, delivery) => saves.deliver(id, delivery),
			() => () => {},
		);
		let downloads = 0;
		const saves = createAutoSave(installation, {
			readForSave: jobs.readForSave,
			readability: providerStore(installation).jobReadability,
			now: () => now,
			transferImage: async () => {
				downloads++;
				return referencePng;
			},
		});
		try {
			await jobs.resume();
			saves.start();
			await insert("job", "poyo", key.model);
			await installation.use((db) =>
				db.run(
					sql`UPDATE image_job SET operation=${key.operation}, contract=${contract} WHERE id='job'`,
				),
			);
			await jobs.dispatch("job", "poyo", credential, {
				method: "POST",
				url: "https://api.poyo.ai/api/generate/submit",
				body: {
					model: key.model,
					input: { image_urls: ["https://example.net/poster.png"], target_language: "ja" },
				},
			});
			now += 10_000;
			await jobs.refresh("job");
			await saves.idle();
			expect(await latest()).toMatchObject({
				state: "completed",
				library: "failed",
				billing: { status: "reported", credits: "10" },
			});
			expect(downloads).toBe(0);
			expect(await createGallery(installation).list()).toEqual([]);
		} finally {
			await saves.close();
		}
	});
}

test("a Poyo.ai permission refusal rejects one job, keeps the key and records the refusal", async () => {
	let posts = 0;
	const jobs = makeTracking(async (_url, request) => {
		if (request.method === "POST") {
			posts++;
			return Response.json(
				{ code: 403, error: { type: "permission_denied_error", message: "not enabled" } },
				{ status: 403 },
			);
		}
		return Response.json({ code: 200, data: { credits_amount: 10 } });
	});
	await jobs.resume();
	const before = await installation.use((db) =>
		db.get(
			sql`SELECT revision, ciphertext, verified_at FROM provider_credential WHERE provider='poyo'`,
		),
	);
	await insert("refused", "poyo", "flux-dev");
	await dispatch("poyo", "refused");
	expect(posts).toBe(1);
	expect(await latest("refused")).toMatchObject({
		state: "rejected",
		message: "Poyo.ai refused this model for this key. The saved key is unchanged.",
	});
	expect(
		await installation.use((db) =>
			db.get(
				sql`SELECT revision, ciphertext, verified_at FROM provider_credential WHERE provider='poyo'`,
			),
		),
	).toEqual(before);
	expect(await jobs.needsCredential("poyo")).toBe(false);
	expect(
		await installation.use((db) =>
			db.all(sql`SELECT provider, model, credential_revision, job_id FROM model_refusal`),
		),
	).toEqual([{ provider: "poyo", model: "flux-dev", credential_revision: 1, job_id: "refused" }]);
});

test("Poyo wallet comparison stays separate from task credits and omits account details", async () => {
	let balances = 0;
	const jobs = makeTracking(async (url, request) => {
		if (url.endsWith("/user/balance")) {
			return Response.json({
				code: 200,
				data: {
					credits_amount: ++balances === 1 ? 42.125 : 40,
					email: "account-sentinel@example.org",
				},
			});
		}
		if (request.method === "POST") return Response.json({ code: 200, data: { task_id: taskId } });
		return Response.json({
			code: 200,
			data: {
				task_id: taskId,
				status: "finished",
				credits_amount: 1.5,
				files: [{ file_type: "image", file_url: signedUrl }],
			},
		});
	});
	await jobs.resume();
	await insert("job", "poyo");
	await dispatch("poyo");
	now += 2_000;
	await jobs.refresh("job");
	expect(balances).toBe(2);
	expect(await latest()).toMatchObject({
		state: "completed",
		billing: { status: "reported", credits: "1.5" },
		wallet: { status: "observed", before: "42.125", after: "40", delta: "-2.125" },
	});
	const rows = await installation.use((db) => db.all(sql`SELECT * FROM image_job`));
	expect(JSON.stringify(rows)).not.toContain("account-sentinel");
});

test("overlapping Poyo jobs permanently withhold the wallet comparison across restart", async () => {
	let submitted = 0;
	const read: CheckFetch = async (url, request) => {
		if (url.endsWith("/user/balance"))
			return Response.json({ code: 200, data: { credits_amount: 20 } });
		if (request.method === "POST")
			return Response.json({ code: 200, data: { task_id: `task-${++submitted}` } });
		return Response.json({
			code: 200,
			data: {
				task_id: url.split("/").at(-1),
				status: "failed",
				error_message: "private-account-input",
			},
		});
	};
	const jobs = makeTracking(read);
	await jobs.resume();
	await insert("first", "poyo");
	await dispatch("poyo", "first");
	await insert("second", "poyo");
	await dispatch("poyo", "second");
	const restarted = await reopen(read);
	await restarted.resume();
	now += 2_000;
	await restarted.refresh("first");
	await restarted.refresh("second");
	for (const id of ["first", "second"]) {
		const job = await latest(id);
		expect(job).toMatchObject({
			state: "failed",
			wallet: { status: "unavailable", reason: "overlap" },
		});
		expect(JSON.stringify(job)).not.toContain("private-account-input");
	}
	expect(submitted).toBe(2);
});

test("a missing Poyo balance does not block a verified rejection, and an uncertain job has no after-read", async () => {
	let submits = 0;
	let balances = 0;
	const jobs = makeTracking(async (_url, request) => {
		if (request.method === "GET") {
			balances++;
			return new Response(null, { status: 503 });
		}
		if (++submits === 1)
			return Response.json({
				code: 400,
				error: { type: "invalid_request_error", message: "private-echo" },
			});
		return new Response(null, { status: 502 });
	});
	await jobs.resume();
	await insert("one", "poyo");
	await dispatch("poyo", "one");
	await insert("two", "poyo");
	await dispatch("poyo", "two");
	expect(submits).toBe(2);
	expect(balances).toBe(3);
	expect(await latest("one")).toMatchObject({
		state: "rejected",
		wallet: { status: "unavailable", reason: "missing" },
	});
	expect(await latest("two")).toMatchObject({
		state: "unknown",
		wallet: { status: "unavailable", reason: "uncertain" },
	});
});

test("temporary errors double the read interval and honor an absolute Retry-After", async () => {
	let reads = 0;
	const retryAt = start + 75_000;
	const jobs = makeTracking(async (_url, request) => {
		if (request.method === "POST") return acceptToapis();
		const headers = ++reads === 2 ? { "Retry-After": new Date(retryAt).toUTCString() } : undefined;
		return new Response(null, { status: 503, headers });
	});
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now = start + 5_000;
	await jobs.refresh("job");
	expect(await latest()).toMatchObject({ tracking: "automatic", nextReadAt: now + 10_000 });
	now += 10_000;
	await jobs.refresh("job");
	expect(await latest()).toMatchObject({ state: "waiting", nextReadAt: retryAt });
	now += 20_000;
	await jobs.refresh("job");
	expect(reads).toBe(2);
});

test("completion and billing survive an expired result and a later incomplete observation", async () => {
	let reads = 0;
	const jobs = makeTracking(async (_url, request) => {
		if (request.method === "POST") return acceptToapis();
		const first = ++reads === 1;
		return Response.json({
			id: taskId,
			status: "completed",
			...(first && {
				expires_at: start / 1_000,
				billing: { status: "settled", credits: "15.0002", cost_usd: "0.012" },
			}),
			result: { data: [{ url: signedUrl }] },
		});
	});
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now += 5_000;
	await jobs.refresh("job");
	now += 5_000;
	expect(await jobs.readForSave("job")).toEqual({ kind: "expired" });
	expect(reads).toBe(1);
	expect(await latest()).toMatchObject({
		state: "completed",
		expiresAt: start,
		billing: { status: "settled", credits: "15.0002", usd: "0.012" },
	});
});

test("the claimed key can dispatch once even if Settings changes before the generation POST", async () => {
	let submits = 0;
	let statusReads = 0;
	const jobs = makeTracking(async (url, request) => {
		expect(new Headers(request.headers).get("Authorization")).toBe(`Bearer ${credential}`);
		if (url.endsWith("/user/balance")) {
			await installation.use((db) =>
				db.run(sql`UPDATE provider_credential SET revision=2 WHERE provider='poyo'`),
			);
			return Response.json({ code: 200, data: { credits_amount: 50 } });
		}
		if (request.method === "POST") {
			submits++;
			return Response.json({ code: 200, data: { task_id: taskId } });
		}
		statusReads++;
		return new Response(null, { status: 503 });
	});
	await jobs.resume();
	await insert("job", "poyo");
	await Promise.all([dispatch("poyo"), dispatch("poyo")]);
	now += 2_000;
	await jobs.refresh("job");
	expect(submits).toBe(1);
	expect(statusReads).toBe(0);
	expect(await latest()).toMatchObject({ state: "waiting", tracking: "paused" });
});

test("startup on a second handle preserves a live dispatch's later acknowledgement", async () => {
	let submits = 0;
	let reads = 0;
	const sent = Promise.withResolvers<void>();
	const accepted = Promise.withResolvers<Response>();
	const read: CheckFetch = async (_url, request) => {
		if (request.method !== "POST") {
			reads++;
			return completedToapis();
		}
		submits++;
		sent.resolve();
		return accepted.promise;
	};
	const jobs = makeTracking(read);
	await jobs.resume();
	await insert();
	const pending = dispatch("toapis");
	await sent.promise;
	const second = await openInstallation(directory);
	const recovering = createJobTracking(second, providerStore(second), {
		fetch: read,
		now: () => now,
	});
	try {
		await recovering.resume();
		expect((await recovering.list())[0]?.state).toBe("unknown");
		accepted.resolve(acceptToapis());
		await pending;
		await dispatch("toapis");
		const row = await second.use((db) =>
			db.get<{ task_id: string }>(sql`SELECT task_id FROM image_job WHERE id='job'`),
		);
		expect(row?.task_id).toBe(taskId);
		expect((await recovering.list())[0]?.state).toBe("waiting");
		now += 5_000;
		await Promise.all([jobs.refresh("job"), recovering.refresh("job")]);
		expect((await recovering.list())[0]?.state).toBe("completed");
		expect(reads).toBe(1);
		expect(submits).toBe(1);
	} finally {
		accepted.resolve(acceptToapis());
		await pending;
		recovering.close();
		await second.close();
	}
});

const klingKey = {
	provider: "toapis",
	model: "kling-v3",
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
} as const;
const klingBusiness = "siluet-00000000-0000-4000-8000-00000000f0ab";

async function insertKling(id = "kling", business = klingBusiness) {
	const contract = toapisVideoJobContract(klingKey, "e".repeat(64), "reviewed-video-revision");
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job (id,binding,provider,revision,quote,state,created_at,model,operation,business_id,video_terms,contract)
			VALUES (${id},'binding','toapis',1,${JSON.stringify(quote)},'submitting',${now},
				${klingKey.model},${klingKey.operation},${business},'["terms"]',${contract})`),
	);
}

const klingStatus = (id: string) => ({
	id,
	object: "generation.task",
	model: klingKey.model,
	client_business_id: klingBusiness,
	status: "in_progress",
});

test.each(["echoed", "clean", "lost"] as const)(
	"a second handle cannot look up a live Kling POST before its %s reply is recorded",
	async (reply) => {
		await insertKling();
		await installation.use((db) =>
			db.transaction((tx) => claimDraftMember(tx, "sender", "kling", "batch", [], () => now), {
				behavior: "immediate",
			}),
		);
		const sent = Promise.withResolvers<void>();
		const response = Promise.withResolvers<Response>();
		const recording = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const candidate = reply === "echoed" ? "video_violet" : "tsk_vid_clean";
		const calls: string[] = [];
		const read: CheckFetch = async (_url, request) => {
			calls.push(request.method ?? "GET");
			if (request.method !== "POST") return Response.json(klingStatus(candidate));
			sent.resolve();
			return response.promise;
		};
		// Pause the sender's next database operation after classification, before it can commit.
		const sender: Installation = {
			...installation,
			use: (work) =>
				installation.use(async (db) => {
					if (calls.includes("POST")) {
						recording.resolve();
						await release.promise;
					}
					return work(db);
				}),
		};
		const jobs = createJobTracking(sender, providerStore(sender), { fetch: read, now: () => now });
		const second = await openInstallation(directory);
		const recovering = createJobTracking(second, providerStore(second), {
			fetch: read,
			now: () => now,
		});
		const pending = jobs.dispatchVideo("kling", credential, {
			provider: "toapis",
			body: { model: klingKey.model, prompt, metadata: { negative_prompt: "Violet" } },
			business: klingBusiness,
			objects: ["video"],
			checkTaskPrivacy: true,
		});
		try {
			await sent.promise;
			await fileAttemptStore(second, "other-runtime").recover(now);
			await recovering.resume();
			const checkPending = async () => {
				now += 15_000;
				await recovering.lookup("kling");
				expect(await imageJobStore(second).get("kling")).toMatchObject({
					state: "submitting",
					task_id: null,
					read_token: null,
				});
				expect(calls).toEqual(["POST"]);
				expect((await recovering.list())[0]?.canLookup).toBe(false);
			};
			await checkPending();
			response.resolve(
				reply === "lost"
					? new Response(null, { status: 503 })
					: Response.json({ ...klingStatus(candidate), object: "video" }),
			);
			await recording.promise;
			await imageJobStore(second).recover(now);
			await checkPending();
			release.resolve();
			await pending;
			now += 15_000;
			await recovering.lookup("kling");
			expect(calls).toEqual(reply === "lost" ? ["POST", "GET"] : ["POST"]);
			expect(await imageJobStore(second).get("kling")).toMatchObject({
				state: reply === "echoed" ? "unknown" : reply === "lost" ? "running" : "waiting",
				task_id: reply === "echoed" ? null : candidate,
				pause_reason: reply === "echoed" ? "private-task-id" : null,
				read_token: null,
			});
		} finally {
			response.resolve(new Response(null, { status: 503 }));
			release.resolve();
			await pending;
			await jobs.close();
			await recovering.close();
			await second.close();
		}
	},
);

test.each(["finalization", "recovery", "shutdown", "local retry", "release alone"])(
	"a withheld Kling submission retries local writes for draft %s",
	async (retry) => {
		await insertKling();
		await installation.use((db) =>
			db.transaction((tx) => claimDraftMember(tx, "sender", "kling", "batch", [], () => now), {
				behavior: "immediate",
			}),
		);
		const batches = createDraftBatches(10, () => now);
		const released = spyOn(batches, "release");
		const members = createQueueDrafts(
			installation,
			await reviewSigner(installation),
			{ runtime: "sender", batches },
			() => now,
		);
		const calls: string[] = [];
		const read: CheckFetch = async (_url, request) => {
			calls.push(request.method ?? "GET");
			return Response.json({
				...klingStatus("video_violet"),
				object: request.method === "POST" ? "video" : "generation.task",
			});
		};
		const timers = manualTimers();
		const jobs = makeTracking(read, undefined, timers.scheduleRead);
		const trigger =
			retry === "release alone"
				? sql`CREATE TRIGGER refused BEFORE UPDATE OF live ON draft_member BEGIN SELECT RAISE(IGNORE); END`
				: sql`CREATE TRIGGER refused BEFORE UPDATE OF pause_reason ON image_job
		WHEN NEW.id='kling' AND NEW.pause_reason='private-task-id' BEGIN SELECT RAISE(FAIL,'refused'); END`;
		await installation.use((db) => db.run(trigger));
		await expect(
			members.dispatch("kling", async () => {
				try {
					await jobs.dispatchVideo("kling", credential, {
						provider: "toapis",
						body: { model: klingKey.model, prompt, metadata: { negative_prompt: "Violet" } },
						business: klingBusiness,
						objects: ["video"],
						checkTaskPrivacy: true,
					});
				} finally {
					if (retry === "finalization")
						await installation.use((db) => db.run(sql`DROP TRIGGER refused`));
				}
			}),
		).rejects.toThrow();
		now += 15_000;
		await jobs.lookup("kling");
		if (retry === "release alone") {
			expect((await imageJobStore(installation).get("kling"))?.pause_reason).toBe(
				"private-task-id",
			);
			expect(timers.due.map(({ delay }) => delay)).toEqual([30_000]);
			await installation.use((db) => db.run(sql`DROP TRIGGER refused`));
			await timers.fire();
			expect(timers.due).toBeEmpty();
		}
		if (retry === "local retry") {
			expect(timers.due.map(({ delay }) => delay)).toEqual([30_000]);
			await timers.fire();
			expect(timers.due.map(({ delay }) => delay)).toEqual([30_000]);
			await installation.use((db) => db.run(sql`DROP TRIGGER refused`));
			await installation.use((db) =>
				db.run(sql`CREATE TRIGGER refused BEFORE UPDATE OF live ON draft_member
				BEGIN SELECT RAISE(FAIL,'refused'); END`),
			);
			await timers.fire();
			expect((await imageJobStore(installation).get("kling"))?.pause_reason).toBe(
				"private-task-id",
			);
			await installation.use((db) => db.run(sql`DROP TRIGGER refused`));
			await timers.fire();
			expect(timers.due).toBeEmpty();
			await jobs.lookup("kling");
		}
		if (retry === "recovery") {
			const store = imageJobStore(installation);
			await insert("other");
			await insertKling("later", "siluet-00000000-0000-4000-8000-00000000f0ac");
			await store.beginDispatch("later", "toapis", now);
			{
				using check = protectSubmission(installation.id, "later");
				check.withhold();
			}
			await store.recover(now);
			expect((await store.get("other"))?.state).toBe("unknown");
			expect((await store.get("later"))?.pause_reason).toBe("private-task-id");
			const files = fileAttemptStore(installation, "other-runtime");
			await files.recover(now);
			expect((await store.get("kling"))?.state).toBe("submitting");
			await jobs.lookup("kling");
			expect(await jobs.close()).toBeFalse();
			await installation.use((db) => db.run(sql`DROP TRIGGER refused`));
			const second = await openInstallation(directory);
			try {
				await fileAttemptStore(second, "other-runtime").recover(now);
			} finally {
				await second.close();
			}
			await makeTracking(read).lookup("kling");
		}
		if (retry === "shutdown") {
			await installation.use((db) => db.run(sql`DROP TRIGGER refused`));
			expect(await jobs.close()).toBeTrue();
			// A fresh process cannot repair the row using this process's registry.
			expect(pendingTaskChecks(installation.id)).toEqual([]);
			expect((await imageJobStore(installation).get("kling"))?.pause_reason).toBe(
				"private-task-id",
			);
			const restarted = await reopen(read);
			await restarted.resume();
			await restarted.lookup("kling");
		}
		expect(released).toHaveBeenCalledWith("kling");
		expect(
			await installation.use((db) =>
				db.get(sql`SELECT live FROM draft_member WHERE job_id='kling'`),
			),
		).toEqual({ live: 0 });
		expect(calls).toEqual(["POST"]);
		expect(await imageJobStore(installation).get("kling")).toMatchObject({
			state: "unknown",
			task_id: null,
			pause_reason: "private-task-id",
		});
	},
);

test("a Kling dispatch interrupted before recording a reply still recovers by business ID", async () => {
	await insertKling();
	await imageJobStore(installation).beginDispatch("kling", "toapis", now);
	const calls: string[] = [];
	const jobs = await reopen(async (url, request) => {
		calls.push(`${request.method} ${url}`);
		return Response.json(klingStatus("tsk_vid_recovered"));
	});
	now += 15_000;
	await jobs.resume();
	await jobs.lookup("kling");
	expect(calls).toEqual([`GET https://api.toapis.com/v1/videos/generations/${klingBusiness}`]);
	expect(await imageJobStore(installation).get("kling")).toMatchObject({
		state: "running",
		task_id: "tsk_vid_recovered",
	});
});

test("Poyo wallet windows can overlap across key replacements", async () => {
	let submitted = 0;
	const jobs = makeTracking(async (url, request) => {
		if (url.endsWith("/user/balance")) {
			return Response.json({ code: 200, data: { credits_amount: 50 - submitted } });
		}
		if (request.method === "POST") {
			return Response.json({ code: 200, data: { task_id: `task-${++submitted}` } });
		}
		return Response.json({
			code: 200,
			data: {
				task_id: url.split("/").at(-1),
				status: "finished",
				credits_amount: 1,
			},
		});
	});
	await jobs.resume();
	await insert("first", "poyo");
	await dispatch("poyo", "first");
	await providerStore(installation).save("poyo", credential, now, true, 1);
	await insert("second", "poyo");
	await installation.use((db) => db.run(sql`UPDATE image_job SET revision=2 WHERE id='second'`));
	await dispatch("poyo", "second");
	now += 2_000;
	await jobs.refresh("second");
	expect(await latest("second")).toMatchObject({
		state: "completed",
		wallet: { status: "unavailable", reason: "overlap" },
	});
});

test("a prior ambiguous Poyo dispatch can overlap a later wallet interval", async () => {
	let submitted = 0;
	const read: CheckFetch = async (url, request) => {
		if (url.endsWith("/user/balance")) {
			return Response.json({ code: 200, data: { credits_amount: 50 - submitted } });
		}
		if (request.method === "POST") {
			return ++submitted === 1
				? new Response(null, { status: 502 })
				: Response.json({ code: 200, data: { task_id: taskId } });
		}
		return Response.json({ code: 200, data: { task_id: taskId, status: "finished" } });
	};
	const jobs = makeTracking(read);
	await jobs.resume();
	await insert("first", "poyo");
	await dispatch("poyo", "first");
	const restarted = await reopen(read);
	await restarted.resume();
	now += imagePollWindowMs.poyo;
	await insert("second", "poyo");
	await dispatch("poyo", "second");
	now += 2_000;
	await restarted.refresh("second");
	expect(await latest("first")).toMatchObject({
		state: "unknown",
		wallet: { status: "unavailable", reason: "uncertain" },
	});
	expect(await latest("second")).toMatchObject({
		state: "completed",
		wallet: { status: "unavailable", reason: "overlap" },
	});
});

test("a second startup preserves a terminal job's in-flight wallet interval", async () => {
	let balances = 0;
	let submits = 0;
	const readingAfter = Promise.withResolvers<void>();
	const after = Promise.withResolvers<Response>();
	const balance = (credits: number) =>
		Response.json({ code: 200, data: { credits_amount: credits } });
	const read: CheckFetch = async (url, request) => {
		if (url.endsWith("/user/balance")) {
			balances++;
			if (balances === 2) {
				readingAfter.resolve();
				return after.promise;
			}
			return balance(30 - submits);
		}
		if (request.method === "POST")
			return Response.json({ code: 200, data: { task_id: `task-${++submits}` } });
		return Response.json({ code: 200, data: { task_id: "task-1", status: "finished" } });
	};
	const jobs = makeTracking(read);
	await jobs.resume();
	await insert("first", "poyo");
	await dispatch("poyo", "first");
	now += 2_000;
	const completing = jobs.refresh("first");
	await readingAfter.promise;
	const second = await openInstallation(directory);
	const recovering = createJobTracking(second, providerStore(second), {
		fetch: read,
		now: () => now,
	});
	try {
		await recovering.resume();
		await insert("second", "poyo");
		await dispatch("poyo", "second");
		after.resolve(balance(28));
		await completing;
		expect(await latest("first")).toMatchObject({
			state: "completed",
			wallet: { status: "unavailable", reason: "overlap" },
		});
	} finally {
		after.resolve(balance(28));
		await completing;
		recovering.close();
		await second.close();
	}
});

test.each(["generate", "edit"] as const)(
	"Z-Image %s retries a failed Save on the same task after an unresolved Seedream submission",
	async (operation) => {
		const posts: unknown[] = [];
		const statusUrls: string[] = [];
		const read: CheckFetch = async (url, init) => {
			if (url.endsWith("/user/balance"))
				return Response.json({ code: 200, data: { credits_amount: 61 - posts.length } });
			if (init.method === "POST") {
				posts.push(JSON.parse(String(init.body)));
				return posts.length === 1
					? new Response(null, { status: 502 })
					: Response.json({ code: 200, data: { task_id: taskId } });
			}
			statusUrls.push(url);
			return Response.json({
				code: 200,
				data: {
					task_id: taskId,
					status: "finished",
					credits_amount: 2,
					files: [{ file_type: "image", file_url: signedUrl }],
				},
			});
		};
		const jobs = makeTracking(read);
		await insert("uncertain", "poyo");
		await dispatch("poyo", "uncertain");
		expect(await latest("uncertain")).toMatchObject({ state: "unknown" });
		await providerStore(installation).save("poyo", "replacement-key", now, false, 1);
		await insert("z-job", "poyo", "z-image", 2);
		const validated = validateZImageDraft({
			...createZImageDraft(operation, prompt),
			references: operation === "edit" ? [{ kind: "url", url: referenceUrl }] : [],
		});
		if (!validated.ok) throw new Error("Invalid fixture");
		const request = buildZImageRequest(validated.input);
		await Promise.all([
			jobs.dispatch("z-job", "poyo", "replacement-key", request),
			jobs.dispatch("z-job", "poyo", "replacement-key", request),
		]);
		now += 2000;
		await jobs.refresh("z-job");
		expect(await latest("z-job")).toMatchObject({
			state: "completed",
			model: "z-image",
			billing: { status: "reported", credits: "2" },
			wallet: { status: "unavailable", reason: "overlap" },
		});
		expect(await jobs.needsCredential("poyo")).toBe(true);
		expect(await providerStore(installation).remove("poyo", true)).toBe("job-warning");
		const downloads: string[] = [];
		// No handoff here: the worker recovers the pending intent with one status read.
		const autoSave = createAutoSave(installation, {
			readForSave: jobs.readForSave,
			readability: providerStore(installation).jobReadability,
			now: () => now,
			transferImage: async (url) => {
				downloads.push(url);
				if (downloads.length === 1) throw new Error("Expired link");
				return referencePng;
			},
		});
		try {
			now += 2000;
			autoSave.start();
			await Bun.sleep(5);
			await autoSave.idle();
			expect(await latest("z-job")).toMatchObject({ state: "completed", library: "waiting" });
			now += 30_000;
			autoSave.start();
			await Bun.sleep(5);
			await autoSave.idle();
		} finally {
			await autoSave.close();
		}
		expect(await latest("z-job")).toMatchObject({ library: "saved" });
		expect(downloads).toEqual([signedUrl, signedUrl]);
		expect(statusUrls).toEqual(Array(2).fill(`https://api.poyo.ai/api/generate/status/${taskId}`));
		const restarted = await reopen(read);
		await restarted.resume();
		await providerStore(installation).remove("poyo");
		expect((await galleryStorage(installation).read("z-job"))?.bytes).toEqual(referencePng);
		expect(posts).toHaveLength(2);
		expect(posts[1]).toEqual(request.body);
		const rows = await installation.use((db) => db.all(sql`SELECT * FROM image_job`));
		for (const value of [prompt, referenceUrl, signedUrl, credential, "replacement-key"])
			expect(JSON.stringify(rows)).not.toContain(value);
	},
);

// A Poyo video claim as Video Queue writes it: no correlation ID and a NULL video deadline.
async function insertH3(id = "h3", revision = 1, state = "submitting") {
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job (id,binding,provider,revision,quote,state,created_at,model,operation,poll_deadline,video_terms)
			VALUES (${id},'binding','poyo',${revision},${JSON.stringify(quote)},${state},${now},'h3-max','text-to-video',
				${now + videoClaimWindowMs},'["terms"]')`),
	);
}

function h3Reader(reads: string[], status = "running") {
	return (async (url: string) => {
		reads.push(url);
		return Response.json({ code: 200, data: { task_id: "h3_task", status } });
	}) as CheckFetch;
}

function manualTimers() {
	const due: { read: () => Promise<void>; delay: number }[] = [];
	return {
		due,
		scheduleRead: (read: () => Promise<void>, delay: number) => {
			due.push({ read, delay });
			return () => {};
		},
		async fire() {
			const timer = due.pop();
			if (!timer) throw new Error("No scheduled read.");
			await timer.read();
		},
	};
}

test("accepted H3 ack records; its 600 s first span outlasts both image windows, and it reads again at 900 s", async () => {
	// A balance-only Poyo key: Seedream access is not required to poll H3.
	await providerStore(installation).save("poyo", credential, now, false, 1);
	await insertH3("h3", 2);
	const reads: string[] = [];
	const timers = manualTimers();
	tracker = createJobTracking(installation, providerStore(installation), {
		fetch: h3Reader(reads),
		now: () => now,
		random: () => 0,
		scheduleRead: timers.scheduleRead,
	});
	const store = imageJobStore(installation);
	expect(await store.beginDispatch("h3", "poyo", now)).toBeTruthy();
	const recorded = await store.recordSubmission(
		"h3",
		{ kind: "accepted", taskId: "h3_task" },
		now,
		2_000,
	);
	expect(recorded).toMatchObject({
		state: "waiting",
		task_id: "h3_task",
		video_poll_deadline: null,
	});
	const acknowledged = now;
	await tracker.resume();
	// Past both image windows.
	now = acknowledged + 310_000;
	await timers.fire();
	expect(reads).toEqual(["https://api.poyo.ai/api/generate/status/h3_task"]);
	expect(await latest("h3")).toMatchObject({
		state: "running",
		tracking: "automatic",
	});
	now = acknowledged + videoJobPollingWindowMs;
	await timers.fire().catch(() => {});
	expect(reads).toHaveLength(1);
	expect(await latest("h3")).toMatchObject({
		tracking: "resting",
		checksResumeAt: acknowledged + 900_000,
		canRefresh: true,
	});
	expect(timers.due.at(-1)?.delay).toBe(300_000);
	now = acknowledged + 900_000;
	await timers.fire();
	expect(reads).toHaveLength(2);
	expect(await latest("h3")).toMatchObject({ tracking: "automatic" });
	now += 2_000;
	await tracker.refresh("h3");
	expect(reads).toHaveLength(3);
});

test("replacing the Poyo key pauses H3 reads and discards a read in flight", async () => {
	await insertH3();
	const store = imageJobStore(installation);
	await store.beginDispatch("h3", "poyo", now);
	await store.recordSubmission("h3", { kind: "accepted", taskId: "h3_task" }, now, 2_000);
	const settings = providerStore(installation);
	let replace = true;
	makeTracking(async () => {
		if (replace) {
			replace = false;
			await settings.save("poyo", "replacement", now, true, 1);
		}
		return Response.json({ code: 200, data: { task_id: "h3_task", status: "failed" } });
	});
	now += 2_000;
	await tracker?.refresh("h3");
	expect(await store.get("h3")).toMatchObject({ state: "waiting", read_token: expect.any(String) });
	now += 60_000;
	await tracker?.refresh("h3");
	expect(await latest("h3")).toMatchObject({
		state: "waiting",
		message: expect.stringContaining("original API key"),
	});
});

test("an unsupported H3 video result is held as unsupported with no Retry download", async () => {
	await insertH3();
	const store = imageJobStore(installation);
	await store.beginDispatch("h3", "poyo", now);
	await store.recordSubmission("h3", { kind: "accepted", taskId: "h3_task" }, now, 2_000);
	const media = { file_type: "video", file_url: signedUrl };
	const { calls, onDelivery } = handoffs();
	makeTracking(
		async () =>
			Response.json({
				code: 200,
				data: { task_id: "h3_task", status: "finished", files: [media, media] },
			}),
		onDelivery,
	);
	now += 2_000;
	await tracker?.refresh("h3");
	expect(await store.get("h3")).toMatchObject({ save_hold: "unsupported", save_due: null });
	expect(await latest("h3")).toMatchObject({
		library: "unsupported",
		retryable: false,
		message: expect.stringContaining("did not return a video result Gallery can save"),
	});
	expect(calls).toEqual([]);
});

test("unknown Poyo job raises no Settings warning; active and unsaved H3 jobs do", async () => {
	const settings = providerStore(installation);
	await settings.save("poyo", credential, now, false, 1);
	await insertH3("lost", 2, "unknown");
	const store = imageJobStore(installation);
	expect(await store.needsCredential("poyo", now)).toBe(false);
	await insertH3("active", 2, "running");
	expect(await store.needsCredential("poyo", now)).toBe(true);
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET state='completed', save_due=${now} WHERE id='active'`),
	);
	expect(await store.needsCredential("poyo", now)).toBe(true);
});

test.each([
	["a dispatched", true, { status: "unavailable", reason: "overlap" }],
	["an undispatched", false, { status: "observed", delta: "0" }],
])(
	"%s uncertain Poyo job decides whether a later wallet comparison is withheld",
	async (_, sent, wallet) => {
		const read: CheckFetch = async (url, request) => {
			if (url.endsWith("/user/balance"))
				return Response.json({ code: 200, data: { credits_amount: 50 } });
			if (request.method === "POST") return Response.json({ code: 200, data: { task_id: taskId } });
			return Response.json({ code: 200, data: { task_id: taskId, status: "finished" } });
		};
		// Built by hand to isolate the unresolved-spend clause: an uncertain Poyo row without its own
		// open interval, as a later batch attempt leaves it. A lost H3 acknowledgement keeps wallet_open=1.
		await insertH3("lost");
		if (sent)
			await installation.use((db) =>
				db.run(sql`UPDATE image_job SET dispatch_started_at=${now} WHERE id='lost'`),
			);
		const jobs = makeTracking(read);
		await jobs.resume();
		expect(await imageJobStore(installation).get("lost")).toMatchObject({
			state: "unknown",
			wallet_open: 0,
		});
		// Only a request that may have reached Poyo withholds a later interval, even on a replacement key.
		await providerStore(installation).save("poyo", credential, now, true, 1);
		await insert("next", "poyo", "seedream-5.5", 2);
		await dispatch("poyo", "next");
		now += 2_000;
		await jobs.refresh("next");
		expect(await latest("next")).toMatchObject({ state: "completed", wallet });
		expect(await latest("lost")).toMatchObject({
			wallet: { status: "unavailable", reason: "uncertain" },
		});
	},
);

const h3Target = {
	provider: "poyo",
	body: {
		model: "h3-max",
		input: {
			prompt,
			duration: 5,
			resolution: "768p",
			aspect_ratio: "16:9",
			enable_safety_checker: false,
		},
	},
} as const;

test.each(["image", "video"] as const)(
	"a job starting during a %s after-read withholds both comparisons",
	async (first) => {
		let hold: PromiseWithResolvers<void> | undefined;
		const reading = Promise.withResolvers<void>();
		const jobs = makeTracking(async (url, request) => {
			if (url.endsWith("/user/balance")) {
				if (hold) {
					reading.resolve();
					await hold.promise;
				}
				return Response.json({ code: 200, data: { credits_amount: 40 } });
			}
			if (request.method === "POST") {
				const body = JSON.parse(String(request.body));
				return Response.json({ code: 200, data: { task_id: body.model.replace(/\W/g, "_") } });
			}
			const id = url.split("/").at(-1);
			return Response.json({
				code: 200,
				data: { task_id: id, status: "finished", credits_amount: 1 },
			});
		});
		await insert("image", "poyo");
		await insertH3("video");
		const start = async (kind: "image" | "video") =>
			kind === "image"
				? dispatch("poyo", "image")
				: jobs.dispatchVideo("video", credential, h3Target);
		const second = first === "image" ? "video" : "image";
		await start(first);
		now += 2_000;
		hold = Promise.withResolvers<void>();
		const afterRead = jobs.refresh(first);
		await reading.promise;
		const release = hold;
		hold = undefined;
		await start(second);
		release.resolve();
		await afterRead;
		now += 2_000;
		await jobs.refresh(second);
		for (const id of ["image", "video"])
			expect(await latest(id)).toMatchObject({
				state: "completed",
				wallet: { status: "unavailable", reason: "overlap" },
			});
	},
);

test("P-02: a key replaced after the claim leaves the H3 job unsent with no POST", async () => {
	let posts = 0;
	const jobs = makeTracking(async (url, request) => {
		if (url.endsWith("/user/balance")) {
			await providerStore(installation).save("poyo", "replacement", now, true, 1);
			return Response.json({ code: 200, data: { credits_amount: 40 } });
		}
		if (request.method === "POST") posts++;
		return Response.json({ code: 200, data: { task_id: "x" } });
	});
	await insertH3("video");
	await jobs.dispatchVideo("video", credential, h3Target);
	expect(posts).toBe(0);
	expect(await latest("video")).toMatchObject({
		state: "unsent",
		skipped: "interrupted",
		wallet: null,
	});
});

const delivered = { kind: "delivered", delivery: { url: signedUrl, fallback: null } } as const;
const handoffs = () => {
	const calls: [string, unknown][] = [];
	const onDelivery: DeliveryHandoff = (id, delivery) => void calls.push([id, delivery]);
	return { calls, onDelivery };
};

test("completion during cooldown hands over the delivery with zero extra reads and zero POSTs", async () => {
	let reads = 0;
	let posts = 0;
	const { calls, onDelivery } = handoffs();
	const jobs = makeTracking(async (_url, request) => {
		if (request.method === "POST") {
			posts++;
			return acceptToapis();
		}
		reads++;
		return completedToapis();
	}, onDelivery);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now += 5_000;
	await jobs.refresh("job");
	await Bun.sleep(1);
	expect(calls).toEqual([["job", { url: signedUrl, fallback: null }]]);
	// The completing read left a cooldown, and nothing reads again.
	expect(await latest()).toMatchObject({ library: "waiting", nextReadAt: now + 5_000 });
	await Bun.sleep(5);
	expect([reads, posts]).toEqual([1, 1]);
});

test("onDelivery cannot block readStatus", async () => {
	let calls = 0;
	const jobs = makeTracking(
		async (_url, request) => (request.method === "POST" ? acceptToapis() : completedToapis()),
		() => {
			calls++;
			if (calls === 1) return new Promise(() => {});
			throw new Error("Fixture handoff failure");
		},
	);
	await jobs.resume();
	for (const id of ["one", "two"]) {
		await insert(id);
		await dispatch("toapis", id);
	}
	now += 5_000;
	await jobs.refresh("one");
	await jobs.refresh("two");
	await Bun.sleep(1);
	expect(calls).toBe(2);
	expect(await latest("two")).toMatchObject({ state: "completed", library: "waiting" });
});

test("Refresh on a completed job calls no onDelivery unless a waiting intent resumes", async () => {
	let response = completedToapis;
	const { calls, onDelivery } = handoffs();
	const jobs = makeTracking(
		async (_url, request) => (request.method === "POST" ? acceptToapis() : response()),
		onDelivery,
	);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now += 5_000;
	await jobs.refresh("job");
	// Saved, removed or link-less: Refresh arms and hands over nothing.
	for (const change of [
		sql`UPDATE image_job SET save_due=NULL WHERE id='job'`,
		sql`UPDATE image_job SET save_hold='removed' WHERE id='job'`,
	]) {
		await installation.use((db) => db.run(change));
		now += 5_000;
		await jobs.refresh("job");
	}
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_hold=NULL, save_due=${now} WHERE id='job'`),
	);
	response = () => Response.json({ id: taskId, status: "completed", result: { data: [] } });
	now += 5_000;
	await jobs.refresh("job");
	await Bun.sleep(1);
	expect(calls).toHaveLength(1);
	// A waiting intent takes the link a Refresh brings.
	response = completedToapis;
	now += 5_000;
	await jobs.refresh("job");
	await Bun.sleep(1);
	expect(calls).toEqual([
		["job", { url: signedUrl, fallback: null }],
		["job", { url: signedUrl, fallback: null }],
	]);
});

test("readForSave reports each outcome without submitting", async () => {
	let response: () => Response = completedToapis;
	let posts = 0;
	const jobs = makeTracking(async (_url, request) => {
		if (request.method === "POST") {
			posts++;
			return acceptToapis();
		}
		return response();
	});
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now += 5_000;
	await jobs.refresh("job");
	expect(await jobs.readForSave("job")).toEqual({ kind: "cooldown", until: now + 5_000 });
	now += 5_000;
	expect(await jobs.readForSave("job")).toEqual(delivered);
	now += 5_000;
	response = () => Response.json({ id: taskId, status: "completed", result: { data: [] } });
	expect(await jobs.readForSave("job")).toEqual({ kind: "failed" });
	now += 5_000;
	response = () => new Response(null, { status: 401 });
	expect(await jobs.readForSave("job")).toEqual({ kind: "paused", note: "authorization" });
	expect(await jobs.readForSave("job")).toEqual({ kind: "paused", note: "authorization" });
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET pause_reason=NULL, expires_at=${now} WHERE id='job'`),
	);
	expect(await jobs.readForSave("job")).toEqual({ kind: "expired" });
	expect(posts).toBe(1);
});

test("Jobs reads a file job's phase and slots from one snapshot", async () => {
	await installation.use((db) =>
		db.transaction(async (tx) => {
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase)
				VALUES('file','binding','toapis',1,${JSON.stringify(quote)},'submitting','doubao-seedream-5-5',${now},${now + imagePollWindowMs.toapis},'runtime','claimed')`);
			await claimFileSlots(tx, "file", [1, 2], 2);
			await tx.run(
				sql`UPDATE file_slot SET outcome='stored', attempts=3, uncertain=2 WHERE job_id='file' AND position=1`,
			);
			await tx.run(sql`UPDATE image_job SET file_phase='uploaded' WHERE id='file'`);
		}),
	);
	// The next upload starts right after the first read of each summary.
	let advance = false;
	const wrapped: Installation = {
		...installation,
		use: async (work) => {
			const result = await installation.use(work);
			if (advance) {
				advance = false;
				await installation.use((db) =>
					db.transaction((tx) => startFileUpload(tx, "file", "runtime", 2, now)),
				);
			}
			return result;
		},
	};
	tracker = createJobTracking(wrapped, providerStore(installation), { now: () => now });
	const before = {
		filePhase: "uploaded",
		file: {
			references: 2,
			slots: [
				{ position: 1, outcome: "stored", attempts: 3, uncertain: 2 },
				{ position: 2, outcome: "unsent", attempts: 0, uncertain: 0 },
			],
		},
	};
	advance = true;
	expect((await tracker.list()).find(({ id }) => id === "file")).toMatchObject(before);
	await installation.use((db) =>
		db.transaction((tx) => undoFileUpload(tx, "file", "runtime", 2, now)),
	);
	advance = true;
	expect((await tracker.history()).jobs.find(({ id }) => id === "file")).toMatchObject(before);
});

test.each([
	["claimed", "unsent", "unsent", false],
	["uploading", "uploading", "upload-unknown", false],
	["uploaded", "stored", "stored", false],
	["editing", "stored", "edit-unknown", true],
] as const)(
	"Mini file restart from %s only needs the original key after generation handoff",
	async (id, slot, filePhase, needsKey) => {
		const operationKey = {
			provider: "toapis",
			model: "seedance-2-mini",
			route: "POST /v1/videos/generations",
			operation: "first-frame-to-video",
		} as const;
		const business = `siluet-${id}`;
		const contract = toapisVideoJobContract(
			operationKey,
			"e".repeat(64),
			"reviewed-video-revision",
		);
		await installation.use((db) =>
			db.transaction(async (tx) => {
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,business_id,video_terms,contract,created_at,poll_deadline,file_owner,file_phase)
					VALUES(${id},${id},'toapis',1,${JSON.stringify(quote)},'submitting',${operationKey.model},${operationKey.operation},
						${business},'["terms"]',${contract},${now},${now + videoClaimWindowMs},'prior-runtime',${id})`);
				await claimFileSlots(tx, id, [1], 1);
				await tx.run(
					sql`UPDATE file_slot SET outcome=${slot}, attempts=${slot === "unsent" ? 0 : 1} WHERE job_id=${id}`,
				);
			}),
		);
		expect(await imageJobStore(installation).needsCredential("toapis", now)).toBe(true);
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		await fileAttemptStore(installation, "new-runtime").recover(now);
		now += 5000;
		const requests: { method: string | undefined; url: string }[] = [];
		const jobs = makeTracking(async (url, init) => {
			requests.push({ method: init.method, url });
			return Response.json({
				id: "mini-task",
				object: "generation.task",
				model: operationKey.model,
				client_business_id: business,
				status: "in_progress",
			});
		});
		await jobs.resume();
		const recovered = await latest(id);
		expect(recovered).toMatchObject({ filePhase, canLookup: needsKey });
		if (slot === "uploading")
			expect(recovered?.file?.slots[0]).toMatchObject({
				attempts: 1,
				uncertain: 1,
				outcome: "unknown",
			});
		expect(await jobs.needsCredential("toapis")).toBe(needsKey);
		await jobs.lookup(id);
		if (needsKey) {
			expect(requests).toEqual([
				{ method: "GET", url: `https://api.toapis.com/v1/videos/generations/${business}` },
			]);
			expect(await latest(id)).toMatchObject({ filePhase: "edit-recorded", state: "running" });
		} else {
			await jobs.refresh(id);
			expect(requests).toEqual([]);
		}
	},
);

test("stored ToAPIs video recovery uses the exact model and holds unusable contracts before a read", async () => {
	const operationKey = {
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	} as const;
	const contract = toapisVideoJobContract(operationKey, "e".repeat(64), "reviewed-video-revision");
	const business = "siluet-00000000-0000-4000-8000-00000000f0aa";
	const remote = {
		id: "task_mini",
		object: "generation.task",
		model: operationKey.model,
		client_business_id: business,
		status: "in_progress",
	};
	const requests: string[] = [];
	const jobs = makeTracking(async (url, init) => {
		requests.push(`${init.method} ${url}`);
		return Response.json(remote);
	});
	const insertStored = (
		id: string,
		model: string,
		businessId: string | null,
		stored: string | null,
		task: string | null,
	) =>
		installation.use((db) =>
			db.run(sql`INSERT INTO image_job (id,binding,provider,revision,quote,state,created_at,model,operation,business_id,video_terms,contract,task_id)
				VALUES (${id},${id},'toapis',1,${JSON.stringify(quote)},${task ? "waiting" : "unknown"},${now},
					${model},${operationKey.operation},${businessId},'["terms"]',${stored},${task})`),
		);
	await insertStored("mini", operationKey.model, business, contract, null);
	now += 10_000;
	await jobs.lookup("mini");
	expect(await imageJobStore(installation).get("mini")).toMatchObject({
		state: "running",
		task_id: remote.id,
	});
	now += 10_000;
	await jobs.refresh("mini");
	expect(requests).toEqual([
		`GET https://api.toapis.com/v1/videos/generations/${business}`,
		`GET https://api.toapis.com/v1/videos/generations/${remote.id}`,
	]);

	for (const [id, model, businessId, stored] of [
		["future", operationKey.model, "siluet-other-future", contract.replace("video-v1", "video-v2")],
		["wrong-model", "seedance-2-5", "siluet-other-model", contract],
		["no-business", operationKey.model, null, contract],
		["wrong-legacy-model", operationKey.model, "siluet-other-legacy", null],
	] as const) {
		await insertStored(id, model, businessId, stored, `task_${id}`);
		now += 10_000;
		await jobs.refresh(id);
		expect(await imageJobStore(installation).get(id)).toMatchObject({
			state: "waiting",
			pause_reason: "held-contract",
		});
	}
	expect(requests).toHaveLength(2);
});

// A Seedance keyframe claim as Video Queue writes it: correlation ID, keyframe operation and terms.
const frameUrls = [
	"https://frames-sentinel.example.com/start.png?X-Amz-Signature=frame-one",
	"https://frames-sentinel.example.com/end.png?X-Amz-Signature=frame-two",
];
const frameBusiness = "siluet-00000000-0000-4000-8000-00000000f0a1";
const frameTarget = () => {
	const [, interpolate] = seedanceKeyframeOperations;
	const input = parseVideo({
		draft: {
			prompt,
			duration: 5,
			resolution: "720p",
			generate_audio: true,
			frames: [
				{ role: "first_frame", url: frameUrls[0] },
				{ role: "last_frame", url: frameUrls[1] },
			],
		},
		operationKey: interpolate.key,
		count: 1,
		retryLimit: 0,
		acceptTerms: true,
	});
	if (!input || "input" in input.body) throw new Error("Invalid keyframe fixture.");
	return { provider: "toapis", body: input.body, business: frameBusiness } as const;
};
async function insertKeyframes(id = "frames") {
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job (id,binding,provider,revision,quote,state,created_at,model,operation,poll_deadline,business_id,video_terms)
			VALUES (${id},'binding','toapis',1,${JSON.stringify(quote)},'submitting',${now},'seedance-2-5',
				'first-and-last-frame-to-video',${now + videoClaimWindowMs},${frameBusiness},'["terms"]')`),
	);
}
const frameTask = {
	id: "task_frames",
	object: "generation.task",
	model: "seedance-2-5",
	client_business_id: frameBusiness,
};

test("keyframe asset review outlasts automatic tracking; Refresh saves it and Retry download reads the same task", async () => {
	const posts: unknown[] = [];
	const reads: string[] = [];
	let status: Record<string, unknown> = { ...frameTask, status: "queued" };
	let saver: ReturnType<typeof createAutoSave> | undefined;
	const jobs = makeTracking(
		async (url, init) => {
			if (init.method === "POST") {
				posts.push(JSON.parse(String(init.body)));
				return Response.json({ ...frameTask, status: "queued" });
			}
			reads.push(url);
			return Response.json(status);
		},
		(id, delivery) => saver?.deliver(id, delivery),
	);
	await insertKeyframes();
	await jobs.dispatchVideo("frames", credential, frameTarget());
	expect(posts).toHaveLength(1);
	expect(posts[0]).toMatchObject({
		aspect_ratio: "adaptive",
		disable_nsfw: false,
		image_with_roles: [
			{ url: frameUrls[0], role: "first_frame" },
			{ url: frameUrls[1], role: "last_frame" },
		],
	});
	expect(await latest("frames")).toMatchObject({ state: "waiting", tracking: "automatic" });
	// Asset review keeps the task queued past the ten-minute first span, into its first pause.
	now += videoJobPollingWindowMs + 60_000;
	expect(await latest("frames")).toMatchObject({
		state: "waiting",
		tracking: "resting",
		canRefresh: true,
	});
	const transfers: string[] = [];
	const sample = h264Aac();
	saver = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: providerStore(installation).jobReadability,
		now: () => now,
		backoff: [1, 1],
		transferVideo: async (delivery, path) => {
			transfers.push(delivery.url);
			if (transfers.length <= 3) throw new Error("Interrupted download");
			await Bun.write(path, sample);
			return { size: sample.length, digest: createHash("sha256").update(sample).digest("hex") };
		},
	});
	const settle = async () => {
		await Bun.sleep(5);
		await saver?.idle();
	};
	try {
		saver.start();
		status = {
			...frameTask,
			status: "completed",
			progress: 100,
			expires_at: Math.floor(now / 1000) + 86_400,
			billing: { status: "settled", credits: "5", cost_usd: "0.25" },
			result: { type: "video", data: [{ url: signedUrl }] },
		};
		await jobs.refresh("frames");
		for (let i = 0; i < 3; i++) {
			await settle();
			now += 10;
		}
		await settle();
		expect(await latest("frames")).toMatchObject({
			state: "completed",
			library: "failed",
			retryable: true,
		});
		now += 5_000;
		expect(await saver.retry("frames")).toBe(true);
		await settle();
		expect(await latest("frames")).toMatchObject({ library: "saved" });
	} finally {
		await saver.close();
	}
	expect(posts).toHaveLength(1);
	expect(transfers).toEqual(Array(4).fill(signedUrl));
	expect(reads.length).toBeGreaterThan(0);
	for (const url of reads)
		expect(url).toBe("https://api.toapis.com/v1/videos/generations/task_frames");
	const video = await createGallery(installation).openVideo("frames");
	try {
		expect(await video?.handle.readFile()).toEqual(sample);
	} finally {
		await video?.handle.close();
	}
	const rows = JSON.stringify(await installation.use((db) => db.all(sql`SELECT * FROM image_job`)));
	for (const secret of [...frameUrls, "frames-sentinel", prompt, signedUrl, credential])
		expect(rows).not.toContain(secret);
});

test.each([
	["a matching task attaches", "match"],
	["a missing task stays uncertain", "miss"],
	["a mismatched task stays uncertain", "mismatch"],
] as const)(
	"a contradictory invalid_private_assets response is recovered by lookup: %s",
	async (_, outcome) => {
		let posts = 0;
		const auth: (string | null)[] = [];
		const jobs = makeTracking(async (_url, init) => {
			if (init.method === "POST") {
				posts++;
				// Task attributes beside the rejection: the task may exist.
				return Response.json(
					{
						...frameTask,
						success: false,
						error: { code: "invalid_private_assets", type: "invalid_request_error" },
					},
					{ status: 400 },
				);
			}
			auth.push(new Headers(init.headers).get("authorization"));
			if (outcome === "miss") return new Response(null, { status: 404 });
			return Response.json({
				...frameTask,
				...(outcome === "mismatch" && { client_business_id: "siluet-other" }),
				status: "in_progress",
			});
		});
		await insertKeyframes();
		await jobs.dispatchVideo("frames", credential, frameTarget());
		expect(await imageJobStore(installation).get("frames")).toMatchObject({
			state: "unknown",
			rejection: null,
		});
		now += 5_000;
		await jobs.lookup("frames");
		expect(auth).toEqual([`Bearer ${credential}`]);
		const job = await imageJobStore(installation).get("frames");
		// A recovered ToAPIs video records its image window and still tracks on the video window.
		if (outcome === "match") {
			expect(job).toMatchObject({
				state: "running",
				task_id: "task_frames",
				submission_recorded_at: now,
				poll_deadline: now + 300_000,
				video_poll_deadline: now + videoJobPollingWindowMs,
			});
			expect(await latest("frames")).toMatchObject({ tracking: "automatic" });
		} else expect(job).toMatchObject({ state: "unknown", task_id: null });
		if (outcome !== "match")
			expect((await latest("frames"))?.message).toContain("may still cost credits");
		expect(posts).toBe(1);
	},
);

// A Seedance source-video edit claim as Video Queue writes it.
const sourceUrl = "https://source-sentinel.example.com/take.mp4?X-Amz-Signature=source-query#t=1";
const editBusiness = "siluet-00000000-0000-4000-8000-00000000ed17";
const editTarget = () => {
	const input = parseVideo({
		draft: {
			prompt,
			resolution: "720p",
			generate_audio: true,
			frames: [{ role: "reference_video", url: sourceUrl }],
		},
		operationKey: seedanceEditOperation.key,
		count: 1,
		retryLimit: 0,
		acceptTerms: true,
	});
	if (!input || "input" in input.body) throw new Error("Invalid edit fixture.");
	return { provider: "toapis", body: input.body, business: editBusiness } as const;
};
// Queue stores the edit operation's Save limit with the job.
async function insertEdit(id = "edit", saveSeconds = seedanceEditOperation.save?.seconds ?? null) {
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job (id,binding,provider,revision,quote,state,created_at,model,operation,poll_deadline,business_id,video_terms,save_seconds)
			VALUES (${id},${"a".repeat(64)},'toapis',1,${JSON.stringify(quote)},'submitting',${now},'seedance-2-5',
				'video-edit',${now + videoClaimWindowMs},${editBusiness},'["terms"]',${saveSeconds})`),
	);
}
const editTask = {
	id: "task_edit",
	object: "generation.task",
	model: "seedance-2-5",
	client_business_id: editBusiness,
};
const editBilling = { status: "settled", credits: "40", cost_usd: "0.2" };
const completedEdit = (expiresAt = Math.floor(now / 1000) + 86_400) => ({
	...editTask,
	status: "completed",
	progress: 100,
	expires_at: expiresAt,
	billing: editBilling,
	result: { type: "video", data: [{ url: signedUrl }] },
});

/** One queued edit, with its POSTs, status reads and a saver over `transfer`. */
async function trackEdit(
	transfer: (path: string) => Promise<Buffer | null>,
	saveSeconds = seedanceEditOperation.save?.seconds ?? null,
) {
	const posts: unknown[] = [];
	const reads: string[] = [];
	const transfers: string[] = [];
	let status: Record<string, unknown> = { ...editTask, status: "queued" };
	let saver: ReturnType<typeof createAutoSave> | undefined;
	const jobs = makeTracking(
		async (url, init) => {
			if (init.method === "POST") {
				posts.push(JSON.parse(String(init.body)));
				return Response.json({ ...editTask, status: "queued" });
			}
			reads.push(url);
			return Response.json(status);
		},
		(id, delivery) => saver?.deliver(id, delivery),
	);
	await insertEdit("edit", saveSeconds);
	await jobs.dispatchVideo("edit", credential, editTarget());
	saver = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: providerStore(installation).jobReadability,
		now: () => now,
		backoff: [1, 1],
		transferVideo: async (delivery, path) => {
			transfers.push(delivery.url);
			const bytes = await transfer(path);
			if (!bytes) throw new Error("Interrupted download");
			await Bun.write(path, bytes);
			return { size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") };
		},
	});
	const settle = async () => {
		for (let i = 0; i < 4; i++) {
			await Bun.sleep(5);
			await saver?.idle();
			now += 10;
		}
	};
	return {
		jobs,
		saver,
		posts,
		reads,
		transfers,
		settle,
		complete: async (next: Record<string, unknown>) => {
			status = next;
			// Refresh waits for the first scheduled read.
			now += 5_000;
			await jobs.refresh("edit");
			await settle();
		},
	};
}

async function editRows() {
	const rows = JSON.stringify(await installation.use((db) => db.all(sql`SELECT * FROM image_job`)));
	for (const secret of [
		sourceUrl,
		"source-sentinel",
		"source-query",
		prompt,
		signedUrl,
		credential,
	])
		expect(rows).not.toContain(secret);
}

test("edit asset review outlasts automatic tracking; Refresh saves it and Retry download reads the same task", async () => {
	const sample = h264Aac();
	let attempts = 0;
	const edit = await trackEdit(async () => (++attempts <= 3 ? null : sample));
	expect(edit.posts).toEqual([{ ...editTarget().body, client_business_id: editBusiness }]);
	expect(edit.posts[0]).toMatchObject({
		video_operation: "edit",
		duration: -1,
		aspect_ratio: "adaptive",
		disable_nsfw: false,
		video_with_roles: [{ url: sourceUrl, role: "reference_video" }],
	});
	expect(await latest("edit")).toMatchObject({ state: "waiting", tracking: "automatic" });
	now += videoJobPollingWindowMs + 60_000;
	expect(await latest("edit")).toMatchObject({
		state: "waiting",
		tracking: "resting",
		canRefresh: true,
	});
	try {
		edit.saver.start();
		await edit.complete(completedEdit());
		expect(await latest("edit")).toMatchObject({
			state: "completed",
			library: "failed",
			retryable: true,
		});
		now += 5_000;
		expect(await edit.saver.retry("edit")).toBe(true);
		await edit.settle();
		expect(await latest("edit")).toMatchObject({
			library: "saved",
			billing: { status: "settled", credits: "40", usd: "0.2" },
		});
	} finally {
		await edit.saver.close();
	}
	expect(edit.posts).toHaveLength(1);
	expect(edit.transfers).toEqual(Array(4).fill(signedUrl));
	for (const url of edit.reads)
		expect(url).toBe("https://api.toapis.com/v1/videos/generations/task_edit");
	const video = await createGallery(installation).openVideo("edit");
	try {
		expect(await video?.handle.readFile()).toEqual(sample);
	} finally {
		await video?.handle.close();
	}
	await editRows();
});

test.each([30, 31])(
	"a %i-second edit saves within the rounding allowance with no new POST",
	async (seconds) => {
		const sample = retimeClip(h264Aac(), seconds, 2);
		const edit = await trackEdit(async () => sample);
		try {
			edit.saver.start();
			await edit.complete(completedEdit());
			expect(await latest("edit")).toMatchObject({ state: "completed", library: "saved" });
		} finally {
			await edit.saver.close();
		}
		expect(edit.transfers).toEqual([signedUrl]);
		expect(edit.posts).toHaveLength(1);
		const video = await createGallery(installation).openVideo("edit");
		try {
			expect(await video?.handle.readFile()).toEqual(sample);
		} finally {
			await video?.handle.close();
		}
		await editRows();
	},
);

test.each([
	{ ms: 31001, stored: undefined },
	{ ms: 16100, stored: 15 },
])(
	"an edit beyond its stored limit and allowance (%o) stays billed with no retry, Gallery entry or new POST",
	async ({ ms, stored }) => {
		const edit = await trackEdit(async () => retimeClip(h264Aac(), ms, 2000), stored);
		try {
			edit.saver.start();
			await edit.complete(completedEdit());
			expect(await latest("edit")).toMatchObject({
				state: "completed",
				library: "unsupported",
				retryable: false,
				billing: { status: "settled", credits: "40", usd: "0.2" },
			});
			expect(await edit.saver.retry("edit")).toBe(false);
		} finally {
			await edit.saver.close();
		}
		expect(edit.transfers).toEqual([signedUrl]);
		expect(edit.posts).toHaveLength(1);
		expect(await createGallery(installation).openVideo("edit")).toBeFalsy();
		await editRows();
	},
);

test("an expired edit result makes zero media reads and no new POST", async () => {
	const edit = await trackEdit(async () => h264Aac());
	try {
		edit.saver.start();
		await edit.complete(completedEdit(Math.floor(now / 1000) - 1));
		expect(await latest("edit")).toMatchObject({
			state: "completed",
			library: "expired",
			retryable: false,
			billing: { status: "settled", credits: "40", usd: "0.2" },
		});
	} finally {
		await edit.saver.close();
	}
	expect(edit.transfers).toEqual([]);
	expect(edit.posts).toHaveLength(1);
});

test("a confirmed invalid_private_assets refusal names the source clip and sends once", async () => {
	let posts = 0;
	const jobs = makeTracking(async (_url, init) => {
		if (init.method === "POST") posts++;
		return Response.json(
			{
				success: false,
				error: {
					code: "invalid_private_assets",
					type: "invalid_request_error",
					message: sourceUrl,
				},
			},
			{ status: 400 },
		);
	});
	await insertEdit();
	await jobs.dispatchVideo("edit", credential, editTarget());
	expect(await latest("edit")).toMatchObject({
		state: "rejected",
		message: expect.stringContaining("ToAPIs refused the source clip"),
	});
	expect(posts).toBe(1);
	await editRows();
});

test.each([
	["a matching task attaches", "match"],
	["a mismatched task stays uncertain", "mismatch"],
] as const)("an uncertain edit submission is recovered by lookup: %s", async (_, outcome) => {
	let posts = 0;
	const jobs = makeTracking(async (_url, init) => {
		if (init.method === "POST") {
			posts++;
			// An undocumented code: the task may exist.
			return Response.json(
				{ success: false, error: { code: "video_edit_parameters_required" } },
				{ status: 400 },
			);
		}
		return Response.json({
			...editTask,
			...(outcome === "mismatch" && { model: "seedance-2-5-fast" }),
			status: "in_progress",
		});
	});
	await insertEdit();
	await jobs.dispatchVideo("edit", credential, editTarget());
	expect(await imageJobStore(installation).get("edit")).toMatchObject({ state: "unknown" });
	now += 5_000;
	await jobs.lookup("edit");
	const job = await imageJobStore(installation).get("edit");
	if (outcome === "match") expect(job).toMatchObject({ state: "running", task_id: "task_edit" });
	else {
		expect(job).toMatchObject({ state: "unknown", task_id: null });
		expect((await latest("edit"))?.message).toContain("may still cost credits");
	}
	expect(posts).toBe(1);
});

// Status-check cycles (G13e): the first span ends at d0, then 300 s pauses separate 300 s spans.
const inProgressToapis = () => Response.json({ id: taskId, status: "in_progress" });
const toapisReader =
	(
		counter: { reads: number; posts: number },
		status: () => Response = inProgressToapis,
	): CheckFetch =>
	async (_url, request) => {
		if (request.method === "POST") {
			counter.posts++;
			return acceptToapis();
		}
		counter.reads++;
		return status();
	};
const imageD0 = start + imagePollWindowMs.toapis;

test("a ToAPIs image reads in its first span, makes no read in the pause, reads again at 600 s and saves with no POST", async () => {
	const counter = { reads: 0, posts: 0 };
	let status = inProgressToapis;
	const { calls, onDelivery } = handoffs();
	const timers = manualTimers();
	const jobs = makeTracking(
		toapisReader(counter, () => status()),
		onDelivery,
		timers.scheduleRead,
	);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now = start + 5_000;
	await timers.fire();
	now = start + 295_000;
	await timers.fire();
	expect(counter.reads).toBe(2);
	// The span's last ordinary delay stops at its end; the timer waits for the next span.
	expect(timers.due.at(-1)?.delay).toBe(305_000);
	for (const at of [300_000, 450_000, 599_999]) {
		now = start + at;
		await timers.fire();
		expect(counter.reads).toBe(2);
		expect(timers.due.at(-1)?.delay).toBe(600_000 - at);
	}
	now = start + 600_000;
	await timers.fire();
	expect(counter.reads).toBe(3);
	expect(await latest()).toMatchObject({ tracking: "automatic", checksResumeAt: null });
	status = () =>
		Response.json({
			id: taskId,
			status: "completed",
			expires_at: (start + 86_400_000) / 1_000,
			result: { type: "image", data: [{ url: signedUrl }] },
		});
	now = start + 620_000;
	await timers.fire();
	await Bun.sleep(1);
	expect(counter.reads).toBe(4);
	expect(calls).toEqual([["job", { url: signedUrl, fallback: null }]]);
	expect(await latest()).toMatchObject({ state: "completed", library: "waiting" });
	expect(counter.posts).toBe(1);
});

test("a restart in a pause makes no read until the next span; mid-span it keeps the stored next read", async () => {
	const counter = { reads: 0, posts: 0 };
	const read = toapisReader(counter);
	const jobs = makeTracking(read, undefined, manualTimers().scheduleRead);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	let timers = manualTimers();
	let restarted = await reopen(read, timers.scheduleRead);
	now = start + 450_000;
	await restarted.resume();
	expect(timers.due).toMatchObject([{ delay: 150_000 }]);
	await timers.fire();
	expect(counter.reads).toBe(0);
	now = start + 600_000;
	await timers.fire();
	expect(counter.reads).toBe(1);
	timers = manualTimers();
	restarted = await reopen(read, timers.scheduleRead);
	now = start + 602_000;
	await restarted.resume();
	expect(timers.due).toMatchObject([{ delay: 3_000 }]);
});

test("a closed app makes up no missed span: stopped at 290 s and reopened at 1,550 s, it reads once at 1,800 s", async () => {
	const counter = { reads: 0, posts: 0 };
	const read = toapisReader(counter);
	const running = manualTimers();
	const jobs = makeTracking(read, undefined, running.scheduleRead);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now = start + 290_000;
	await running.fire();
	expect(counter.reads).toBe(1);
	const timers = manualTimers();
	const restarted = await reopen(read, timers.scheduleRead);
	now = start + 1_550_000;
	await restarted.resume();
	expect(timers.due).toMatchObject([{ delay: 250_000 }]);
	await timers.fire();
	expect(counter.reads).toBe(1);
	now = start + 1_800_000;
	await timers.fire();
	expect(counter.reads).toBe(2);
});

test.each([
	["poyo", 3],
	["toapis", 30],
] as const)(
	"a %s image at its %i-day retention is manual with no timer, and Refresh reads once",
	async (provider, days) => {
		let reads = 0;
		const read: CheckFetch = async (url, request) => {
			if (url.endsWith("/user/balance"))
				return Response.json({ code: 200, data: { credits_amount: 10 } });
			if (request.method === "POST")
				return provider === "poyo"
					? Response.json({ code: 200, data: { task_id: taskId } })
					: acceptToapis();
			reads++;
			return provider === "poyo"
				? Response.json({ code: 200, data: { task_id: taskId, status: "running" } })
				: inProgressToapis();
		};
		const jobs = makeTracking(read, undefined, manualTimers().scheduleRead);
		await jobs.resume();
		await insert("job", provider);
		await dispatch(provider);
		const timers = manualTimers();
		const restarted = await reopen(read, timers.scheduleRead);
		now = start + days * 86_400_000;
		await restarted.resume();
		expect(timers.due).toHaveLength(0);
		expect(await latest()).toMatchObject({
			tracking: "manual",
			trackingEnd: "retention",
			checksResumeAt: null,
			canRefresh: true,
		});
		await restarted.refresh("job");
		expect(reads).toBe(1);
		expect(timers.due).toHaveLength(0);
		expect(await latest()).toMatchObject({
			state: "running",
			tracking: "manual",
			trackingEnd: "retention",
		});
	},
);

test("a running ToAPIs video that reports an expiry is read until then, and is manual with the expiry from then on", async () => {
	let reads = 0;
	const expiresAt = start + 3_600_000;
	const timers = manualTimers();
	const jobs = makeTracking(
		async (_url, init) => {
			if (init.method === "POST") return Response.json({ ...frameTask, status: "queued" });
			reads++;
			return Response.json({ ...frameTask, status: "in_progress", expires_at: expiresAt / 1_000 });
		},
		undefined,
		timers.scheduleRead,
	);
	await insertKeyframes();
	await jobs.dispatchVideo("frames", credential, frameTarget());
	now = start + 5_000;
	await timers.fire();
	expect(reads).toBe(1);
	expect(await imageJobStore(installation).get("frames")).toMatchObject({
		state: "running",
		expires_at: expiresAt,
	});
	expect(await latest("frames")).toMatchObject({ tracking: "automatic" });
	now = expiresAt;
	expect(await latest("frames")).toMatchObject({
		tracking: "manual",
		trackingEnd: "expiry",
		checksResumeAt: null,
	});
	await timers.fire();
	expect(reads).toBe(1);
	expect(timers.due).toHaveLength(0);
});

test("Refresh in a pause reads once at once and leaves the next span's start unchanged", async () => {
	const counter = { reads: 0, posts: 0 };
	const timers = manualTimers();
	const jobs = makeTracking(toapisReader(counter), undefined, timers.scheduleRead);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now = start + 400_000;
	expect(await latest()).toMatchObject({
		tracking: "resting",
		checksResumeAt: start + 600_000,
		canRefresh: true,
	});
	await jobs.refresh("job");
	expect(counter.reads).toBe(1);
	expect(await latest()).toMatchObject({
		tracking: "resting",
		checksResumeAt: start + 600_000,
		nextReadAt: start + 405_000,
	});
	expect(timers.due.at(-1)?.delay).toBe(200_000);
});

test.each([
	["an ordinary read", null],
	["a 503 with Retry-After: 30", "30"],
] as const)(
	"after %s at d0 − 2 s, Refresh past the span's end reads once unless the provider holds it",
	async (_, retryAfter) => {
		const counter = { reads: 0, posts: 0 };
		const timers = manualTimers();
		const jobs = makeTracking(
			toapisReader(counter, () =>
				retryAfter
					? new Response(null, { status: 503, headers: { "Retry-After": retryAfter } })
					: inProgressToapis(),
			),
			undefined,
			timers.scheduleRead,
		);
		await jobs.resume();
		await insert();
		await dispatch("toapis");
		now = imageD0 - 2_000;
		await timers.fire();
		expect(counter.reads).toBe(1);
		const stored = await imageJobStore(installation).get("job");
		if (!retryAfter) {
			expect(stored?.next_read_at).toBe(imageD0);
			now = imageD0 + 1_000;
			await jobs.refresh("job");
			expect(counter.reads).toBe(2);
			return;
		}
		expect(stored?.next_read_at).toBe(imageD0 + 28_000);
		for (const at of [1_000, 27_999]) {
			now = imageD0 + at;
			await jobs.refresh("job");
			expect(counter.reads).toBe(1);
		}
		now = imageD0 + 28_000;
		await jobs.refresh("job");
		expect(counter.reads).toBe(2);
	},
);

test("a Refresh at d0 − 2 s keeps its full interval across the span's end", async () => {
	const counter = { reads: 0, posts: 0 };
	const jobs = makeTracking(
		toapisReader(counter, () => inProgressToapis()),
		undefined,
		manualTimers().scheduleRead,
	);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now = imageD0 - 2_000;
	await jobs.refresh("job");
	expect(counter.reads).toBe(1);
	expect((await imageJobStore(installation).get("job"))?.next_read_at).toBeGreaterThanOrEqual(
		imageD0 + 3_000,
	);
	now = imageD0 + 1_000;
	await jobs.refresh("job");
	expect(counter.reads).toBe(1);
});

test("a read reserved at d0 − 1 s that ends at d0 + 1 s with a 503 keeps its next read at the span's end", async () => {
	let reads = 0;
	const timers = manualTimers();
	const jobs = makeTracking(
		async (_url, request) => {
			if (request.method === "POST") return acceptToapis();
			reads++;
			if (reads > 1) return inProgressToapis();
			now = imageD0 + 1_000;
			return new Response(null, { status: 503 });
		},
		undefined,
		timers.scheduleRead,
	);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now = imageD0 - 1_000;
	await timers.fire();
	expect(reads).toBe(1);
	expect((await imageJobStore(installation).get("job"))?.next_read_at).toBeLessThanOrEqual(imageD0);
	now = imageD0 + 2_000;
	await jobs.refresh("job");
	expect(reads).toBe(2);
});

test("a 25-day Retry-After on a ToAPIs job arms the longest timer, whose early wake reads nothing and re-arms", async () => {
	const counter = { reads: 0, posts: 0 };
	const timers = manualTimers();
	const jobs = makeTracking(
		toapisReader(
			counter,
			() => new Response(null, { status: 503, headers: { "Retry-After": String(25 * 86_400) } }),
		),
		undefined,
		timers.scheduleRead,
	);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now = start + 5_000;
	await timers.fire();
	expect(counter.reads).toBe(1);
	const held = now + 25 * 86_400_000;
	expect((await imageJobStore(installation).get("job"))?.next_read_at).toBe(held);
	expect(timers.due.at(-1)?.delay).toBe(2_147_483_647);
	now += 2_147_483_647;
	await timers.fire();
	expect(counter.reads).toBe(1);
	expect(timers.due.at(-1)?.delay).toBe(held - now);
});

async function insertBatchAttempt() {
	await installation.use(async (db) => {
		await db.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,accepted_unknown,model,operation,
			terms_digest,disclosure_version,request_count,retry_limit,created_at,deadline)
			VALUES ('batch','batch-binding','toapis',1,'{}',1,'doubao-seedream-5-5','generate','terms','batch-terms-v1',1,3,${start},${start + 120_000})`);
		await db.run(sql`INSERT INTO image_job (id,binding,provider,revision,quote,state,created_at,model,poll_deadline,
			batch_id,slot,attempt,task_id,submission_recorded_at,next_read_at)
			VALUES ('attempt','attempt-binding','toapis',1,${JSON.stringify(quote)},'waiting',${start},'doubao-seedream-5-5',
				${imageD0},'batch',1,1,${taskId},${start},${start + 5_000})`);
	});
}

test("a poll joining Refresh on a completed batch attempt still checks settlement", async () => {
	await insertBatchAttempt();
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET retry_state='watch' WHERE id='attempt'`),
	);
	const timers = manualTimers();
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	let reads = 0;
	let saves = 0;
	const jobs = makeTracking(
		async () => {
			if (++reads === 2) {
				started.resolve();
				await finish.promise;
			}
			if (reads === 3) return completedToapis();
			return Response.json({
				id: taskId,
				status: "completed",
				expires_at: (start + 300_000) / 1000,
				result: { type: "image", data: [{ url: signedUrl }] },
				billing: { status: "pending" },
			});
		},
		() => saves++,
		timers.scheduleRead,
	);
	now += 5000;
	await jobs.refresh("attempt", "status");
	expect(saves).toBe(1);
	expect(timers.due).toHaveLength(1);
	now += timers.due[0].delay;
	const refresh = jobs.refresh("attempt", "status");
	await started.promise;
	const joined = timers.fire();
	finish.resolve();
	await Promise.all([refresh, joined]);
	expect(reads).toBe(2);
	expect(saves).toBe(1);
	expect(timers.due).toHaveLength(1);
	now += timers.due[0].delay;
	await timers.fire();
	expect(reads).toBe(3);
	expect(saves).toBe(1);
	expect(await imageJobStore(installation).get("attempt")).toMatchObject({
		retry_state: "done",
		billing: JSON.stringify({ status: "settled", credits: "1.007", usd: "0.0215" }),
	});
});

test("a batch attempt whose transient failure appears in its second span keeps retry_state empty and submits nothing", async () => {
	await insertBatchAttempt();
	const counter = { reads: 0, posts: 0 };
	const timers = manualTimers();
	const jobs = makeTracking(
		toapisReader(counter, () =>
			Response.json({
				id: taskId,
				status: "failed",
				error: { reason: "service_busy" },
				billing: { status: "refunded", credits: "0", cost_usd: "0" },
			}),
		),
		undefined,
		timers.scheduleRead,
	);
	now = start + 600_000;
	await jobs.resume();
	await timers.fire();
	expect(counter.reads).toBe(1);
	expect(await imageJobStore(installation).get("attempt")).toMatchObject({
		state: "failed",
		transient_failure: "service_busy",
		retry_state: null,
	});
	expect(counter.posts).toBe(0);
});

// Rate limits on status reads (G13e): provider-wide back-off, and ToAPIs' video interval.
const queryAfter = async (provider: ProviderId) =>
	(
		await installation.use((db) =>
			db.get<{ query_after: number }>(
				sql`SELECT query_after FROM provider_gate WHERE provider=${provider}`,
			),
		)
	)?.query_after ?? 0;

test("a status 429 backs off every job on its provider: 2×, then 4× the interval, capped at 60 s; a non-429 read resets it", async () => {
	const responses: (() => Response)[] = [];
	const limited = () => new Response(null, { status: 429 });
	const jobs = makeTracking(
		async (_url, request) =>
			request.method === "POST" ? acceptToapis() : (responses.shift() ?? inProgressToapis)(),
		undefined,
		manualTimers().scheduleRead,
	);
	await jobs.resume();
	for (const id of ["a", "b"]) {
		await insert(id);
		await dispatch("toapis", id);
	}
	const store = imageJobStore(installation);
	/** One read of `id` as soon as both its own next read and the provider gate allow it. */
	const readOnce = async (id: string, response: () => Response) => {
		now = Math.max(now, await queryAfter("toapis"), (await store.get(id))?.next_read_at ?? 0);
		responses.push(response);
		await jobs.refresh(id);
		expect(responses).toHaveLength(0);
	};
	await readOnce("a", limited);
	expect(await queryAfter("toapis")).toBe(now + 10_000);
	// A second job's 429 doubles it: the count is per provider.
	await readOnce("b", limited);
	expect(await queryAfter("toapis")).toBe(now + 20_000);
	// The job's own next read keeps its own back-off.
	expect((await store.get("b"))?.next_read_at).toBe(now + 10_000);
	// A read that is not a 429 resets the count.
	await readOnce("a", inProgressToapis);
	await readOnce("b", limited);
	expect(await queryAfter("toapis")).toBe(now + 10_000);
	for (const [id, gate] of [
		["a", 20_000],
		["b", 40_000],
		["a", 60_000],
		["b", 60_000],
	] as const) {
		await readOnce(id, limited);
		expect(await queryAfter("toapis")).toBe(now + gate);
	}
});

test("a ToAPIs video reads every 10–15 s once its stored state is running, and every 5–10 s before", async () => {
	const statuses = ["queued", "in_progress", "in_progress"];
	for (const [random, low, high] of [
		[0, 5_000, 10_000],
		[0.99999, 10_000, 15_000],
	] as const) {
		now = start;
		const queue = [...statuses];
		tracker?.close();
		await installation.use((db) => db.run(sql`DELETE FROM image_job`));
		await installation.use((db) => db.run(sql`DELETE FROM provider_start`));
		tracker = createJobTracking(installation, providerStore(installation), {
			fetch: async (_url, init) =>
				init.method === "POST"
					? Response.json({ ...frameTask, status: "queued" })
					: Response.json({ ...frameTask, status: queue.shift() }),
			now: () => now,
			random: () => random,
			scheduleRead: manualTimers().scheduleRead,
		});
		await insertKeyframes();
		await tracker.dispatchVideo("frames", credential, frameTarget());
		const nextRead = async () =>
			(await imageJobStore(installation).get("frames"))?.next_read_at ?? 0;
		// queued: stored waiting, so 5–10 s.
		now = await nextRead();
		await tracker.refresh("frames");
		expect(await nextRead()).toBe(now + low);
		// The first in_progress read was reserved with waiting stored, so it lags by one interval.
		now = await nextRead();
		await tracker.refresh("frames");
		expect(await imageJobStore(installation).get("frames")).toMatchObject({ state: "running" });
		expect(await nextRead()).toBe(now + low);
		// With running stored, 10–15 s.
		now = await nextRead();
		await tracker.refresh("frames");
		expect(await nextRead()).toBe(now + high);
	}
});

test("regression: a temporary read's Retry-After holds every job on its provider, uncapped, and a 500 backs off only its own job", async () => {
	const responses: (() => Response)[] = [];
	let poyoReads = 0;
	const jobs = makeTracking(
		async (url, request) => {
			if (url.endsWith("/user/balance"))
				return Response.json({ code: 200, data: { credits_amount: 10 } });
			if (request.method === "POST")
				return url.includes("poyo")
					? Response.json({ code: 200, data: { task_id: taskId } })
					: acceptToapis();
			if (url.includes("poyo")) {
				poyoReads++;
				return Response.json({ code: 200, data: { task_id: taskId, status: "running" } });
			}
			return (responses.shift() ?? inProgressToapis)();
		},
		undefined,
		manualTimers().scheduleRead,
	);
	await jobs.resume();
	for (const id of ["a", "b"]) {
		await insert(id);
		await dispatch("toapis", id);
	}
	await insert("p", "poyo");
	await dispatch("poyo", "p");
	const store = imageJobStore(installation);
	now = start + 5_000;
	// A 500 without Retry-After backs off only its own job.
	responses.push(() => new Response(null, { status: 500 }));
	await jobs.refresh("a");
	expect(await queryAfter("toapis")).toBe(0);
	expect((await store.get("a"))?.next_read_at).toBe(now + 10_000);
	now += 1_000;
	responses.push(() => new Response(null, { status: 503, headers: { "Retry-After": "120" } }));
	await jobs.refresh("b");
	expect(await queryAfter("toapis")).toBe(now + 120_000);
	const held = now + 120_000;
	now += 15_000;
	await jobs.refresh("a");
	expect(responses).toHaveLength(0);
	expect((await store.get("a"))?.next_read_at).toBe(held);
	await jobs.refresh("p");
	expect(poyoReads).toBe(1);
	expect(await queryAfter("poyo")).toBe(0);
	// An hour's Retry-After is not capped, and on a ToAPIs image it outlasts the span.
	now = held;
	responses.push(() => new Response(null, { status: 503, headers: { "Retry-After": "3600" } }));
	await jobs.refresh("a");
	expect(await queryAfter("toapis")).toBe(now + 3_600_000);
	expect((await store.get("a"))?.next_read_at).toBe(now + 3_600_000);
});

test("regression: a Retry-After that ends in a pause moves the next automatic read to the next span's start", async () => {
	const timers = manualTimers();
	const jobs = makeTracking(
		async (_url, request) =>
			request.method === "POST"
				? acceptToapis()
				: new Response(null, { status: 503, headers: { "Retry-After": "120" } }),
		undefined,
		timers.scheduleRead,
	);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now = imageD0 - 20_000;
	await timers.fire();
	expect((await imageJobStore(installation).get("job"))?.next_read_at).toBe(imageD0 + 100_000);
	expect(timers.due.at(-1)?.delay).toBe(imageD0 + 300_000 - now);
	expect(await latest()).toMatchObject({
		tracking: "resting",
		checksResumeAt: imageD0 + 300_000,
		canRefresh: true,
	});
});

test("regression: ToAPIs' depleted async_query bucket still raises the query gate to its reset", async () => {
	const reset = Math.floor((start + 90_000) / 1_000);
	const jobs = makeTracking(
		async (_url, request) =>
			request.method === "POST"
				? acceptToapis()
				: Response.json(
						{ id: taskId, status: "in_progress" },
						{
							headers: {
								"X-RateLimit-Category": "async_query",
								"X-RateLimit-Remaining": "0",
								"X-RateLimit-Reset": String(reset),
							},
						},
					),
		undefined,
		manualTimers().scheduleRead,
	);
	await jobs.resume();
	await insert();
	await dispatch("toapis");
	now = start + 5_000;
	await jobs.refresh("job");
	expect(await queryAfter("toapis")).toBe(reset * 1_000);
});
