import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { installLegacyToapis } from "../../../../../tests/fixtures/legacy-toapis";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { imageJobStore } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { imageJobContract, toapisVideoJobContract } from "../queue/contract";
import { createJobTracking } from "./tracking";

const start = 1_800_000_000_000;
const legacy = "https://toapis.com";
const current = "https://api.toapis.com";
const models = ["doubao-seedream-5-5", "minimax-h3-image"];
let db: RuntimeInstallation;
let directory: string;
let jobs: ReturnType<typeof createJobTracking> | undefined;

beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
});

afterEach(async () => {
	await jobs?.close();
	jobs = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

test.each([legacy, current])(
	"after restart, reads stay on %s until the original revision ends",
	async (origin) => {
		const key = origin === legacy ? "legacy-fixture" : "current-fixture";
		if (origin === legacy) await installLegacyToapis(db, key, start);
		else await providerStore(db).save("toapis", key, start, true, 0, false, models);
		const set = imageJobContract(
			{
				provider: "toapis",
				model: "minimax-h3-image",
				route: "POST /v1/images/generations",
				operation: "text-to-image",
			},
			"e".repeat(64),
			undefined,
			undefined,
			2,
		);
		const wan = toapisVideoJobContract(
			{
				provider: "toapis",
				model: "wan3.0-video",
				route: "POST /v1/videos/generations",
				operation: "text-to-video",
			},
			"e".repeat(64),
			"fixture-revision",
			undefined,
			{ uncorrelated: true, submitObjects: ["video"] },
		);
		await db.use((tx) =>
			tx.run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,created_at,model,operation,task_id,contract,business_id,video_terms)
		VALUES
		('image','i','toapis',1,'{}','waiting',${start},'doubao-seedream-5-5','text-to-image','image-task',NULL,NULL,NULL),
		('set','s','toapis',1,'{}','waiting',${start},'minimax-h3-image','text-to-image','set-task',${set},NULL,NULL),
		('wan','w','toapis',1,'{}','waiting',${start},'wan3.0-video','text-to-video','wan-task',${wan},NULL,'[]'),
		('video','v','toapis',1,'{}','unknown',${start},'seedance-2-5','text-to-video',NULL,NULL,'siluet-video','[]'),
		('other','o','toapis',1,'{}','unknown',${start},'seedance-2-5','text-to-video',NULL,NULL,'siluet-other','[]')`),
		);
		await db.close();
		db = await openRuntimeInstallation(directory);
		const store = providerStore(db);
		let now = start + 10_000;
		const calls: string[] = [];
		jobs = createJobTracking(db, store, {
			now: () => now,
			scheduleRead: () => () => {},
			fetch: async (url, init) => {
				calls.push(
					`${init.method} ${url} ${new Headers(init.headers).get("authorization")} ${init.redirect}`,
				);
				const remote = new URL(url);
				const task = remote.pathname.split("/").at(-1);
				if (task === "set-task")
					return Response.json({
						id: task,
						status: "completed",
						result: {
							data: [1, 0].map((index) => ({
								image_index: index,
								url: `https://cdn.example.org/${remote.hostname}/${index}.png`,
							})),
						},
					});
				if (remote.pathname.includes("/images/"))
					return Response.json({ id: task, status: "in_progress" });
				const seedance = remote.origin === legacy ? "legacy-task" : "current-task";
				return Response.json({
					id: task === "wan-task" ? task : seedance,
					model: task === "wan-task" ? "wan3.0-video" : "seedance-2-5",
					object: "generation.task",
					status: "in_progress",
					client_business_id: "siluet-video",
				});
			},
		});
		await jobs.resume();
		await jobs.lookup("video");
		const recovered = origin === legacy ? "legacy-task" : "current-task";
		expect((await imageJobStore(db).get("video"))?.task_id).toBe(recovered);
		for (const id of ["image", "set", "wan", "video"]) {
			now += 15_000;
			await jobs.refresh(id);
			expect((await imageJobStore(db).get(id))?.state).toBe(id === "set" ? "completed" : "running");
		}
		now += 15_000;
		expect(await jobs.readForSave("set")).toEqual({
			kind: "delivered",
			delivery: {
				set: [0, 1].map((index) => ({
					url: `https://cdn.example.org/${new URL(origin).hostname}/${index}.png`,
				})),
			},
		});
		const expected = [
			"videos/generations/siluet-video",
			"images/generations/image-task",
			"images/generations/set-task",
			"videos/generations/wan-task",
			`videos/generations/${recovered}`,
			"images/generations/set-task",
		].map((path) => `GET ${origin}/v1/${path} Bearer ${key} error`);
		expect(calls).toEqual(expected);

		if (origin === legacy)
			expect(await store.save("toapis", key, now, true, 1, false, models, 5)).toBe(true);
		else await store.remove("toapis");
		now += 60_000;
		await jobs.lookup("other");
		for (const id of ["image", "set", "wan", "video"]) await jobs.refresh(id);
		expect(calls).toEqual(expected);
		for (const id of ["image", "set", "wan", "video", "other"])
			expect((await imageJobStore(db).get(id))?.pause_reason).toBe("credential-changed");
	},
);

test.each([
	["doubao-seedream-4-0", "text-to-image"],
	["doubao-seedream-4-5", "reference-image-edit"],
	["doubao-seedream-5-0-lite", "sequential-image-set"],
	["doubao-seedream-5-0", "sequential-image-set"],
] as const)("%s after restart polls and settles only its own task", async (model, operation) => {
	await installLegacyToapis(db, "legacy-fixture", start);
	const set = operation === "sequential-image-set";
	const contract = imageJobContract(
		{ provider: "toapis", model, route: "POST /v1/images/generations", operation },
		"e".repeat(64),
		set ? "png" : undefined,
		undefined,
		set ? 3 : 1,
	);
	await db.use((tx) =>
		tx.run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,created_at,model,operation,task_id,contract,submission_recorded_at,next_read_at,poll_deadline)
		VALUES ('job','binding','toapis',1,'{}','waiting',${start},${model},${operation},'task',${contract},${start},${start + 5_000},${start + 300_000})`),
	);
	await db.close();
	db = await openRuntimeInstallation(directory);

	let now = start + 5_000;
	const url = "https://cdn.example.org/first.png";
	const other =
		model === "doubao-seedream-5-0" ? "doubao-seedream-5-0-lite" : "doubao-seedream-5-0";
	let echo: string | undefined = other;
	const calls: string[] = [];
	const timers: (() => Promise<void>)[] = [];
	jobs = createJobTracking(db, providerStore(db), {
		now: () => now,
		scheduleRead: (run) => {
			timers.push(run);
			return () => {};
		},
		fetch: async (endpoint, init) => {
			calls.push(`${init.method} ${endpoint} ${new Headers(init.headers).get("authorization")}`);
			return Response.json({
				id: "task",
				status: "completed",
				model: echo,
				result: { data: [{ url: echo === other ? "https://cdn.example.org/wrong.png" : url }] },
				billing: { status: "settled", credits: echo === other ? "4" : "2", cost_usd: "0.01" },
			});
		},
	});
	const get = () => imageJobStore(db).get("job");
	const links = resultLinkStore(db, () => now);
	const link = () =>
		db.use((tx) =>
			tx.transaction((connection) =>
				links.disclose(connection, "job", { position: 1, role: "primary" }),
			),
		);
	await jobs.resume();
	expect(timers).toHaveLength(1);
	await timers[0]();
	expect(await get()).toMatchObject({
		state: "waiting",
		pause_reason: "unknown-status",
		billing: null,
		save_due: null,
	});
	expect(await link()).toBeNull();

	now += 15_000;
	echo = set ? model : undefined;
	await jobs.refresh("job");
	const job = await get();
	expect(job).toMatchObject({ model, contract, state: "completed", save_due: now });
	expect(JSON.parse(job?.billing ?? "null")).toEqual({
		status: "settled",
		credits: "2",
		usd: "0.01",
	});
	expect(await link()).toMatchObject({ url });
	now += 15_000;
	echo = set ? undefined : model;
	expect(await jobs.readForSave("job")).toEqual({
		kind: "delivered",
		delivery: set ? { set: [{ url }] } : { url, fallback: null },
	});
	now += 15_000;
	echo = other;
	expect(await jobs.readForSave("job")).toEqual({ kind: "paused", note: "unknown-status" });
	expect((await get())?.billing).toBe(job?.billing);
	expect(await link()).toMatchObject({ url });
	expect(calls).toEqual(
		Array(4).fill("GET https://toapis.com/v1/images/generations/task Bearer legacy-fixture"),
	);
});
