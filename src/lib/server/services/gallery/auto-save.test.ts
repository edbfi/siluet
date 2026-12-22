import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type SQL, sql } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referenceGif, referencePng } from "../../../../../tests/fixtures/reference-image";
import { addC2PrefixSei, c2Hevc, prefixSei } from "../../../../../tests/fixtures/video/c2-hevc";
import {
	afterFileType,
	c2paBox,
	declareAvcSize,
	h264Aac,
	retimeClip,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { webpFixtures } from "../../../../../tests/fixtures/webp";
import { largeProfile, standardProfile } from "../../../shared/gallery/limits";
import type { ImageJob } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerKeyFilename } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import {
	openRuntimeInstallation,
	type RuntimeInstallation,
	runtimeEntry,
} from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { createJobTracking } from "../jobs/tracking";
import { freeSpaceFloor, reserveDisk } from "../media-staging/disk-space";
import { createScratchPool, ScratchFull } from "../media-staging/scratch";
import { videoJobContract } from "../queue/contract";
import { poyoBinding } from "../queue/contracts/poyo-input";
import { downloadVideo } from "../video-media/download";
import { videoByteLimit } from "../video-media/limits";
import { createAutoSave } from "./auto-save";
import { downloadImage, type Transport } from "./download";
import { createGallery } from "./gallery";
import { originalStorage } from "./original-storage";
import { pausedExport } from "./paused-export.fixture";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";
import { verifyImage } from "./verify-image";

const start = 1_800_000_000_000;
const credential = "fixture-key-sentinel";
const signed = (id: string) => `https://cdn.example.net/${id}?sig=signed-result-sentinel`;
const video = h264Aac();
let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: ReturnType<typeof open> | undefined;
let reads: string[];
let posts: number;
let transfers: string[];
let status: (id: string) => Response | Promise<Response>;
let media: (id: string) => Response | Promise<Response>;

beforeEach(async () => {
	now = start;
	reads = [];
	posts = 0;
	transfers = [];
	status = (id) => finished(id);
	media = (id) => new Response(id.startsWith("video") ? video : referencePng);
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", credential, now, true, 0);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

const finished = (id: string, url: string | null = signed(id)) =>
	Response.json({
		code: 200,
		data: {
			task_id: `${id}-task`,
			status: "finished",
			files: url ? [{ file_type: id.startsWith("video") ? "video" : "image", file_url: url }] : [],
		},
	});
const fetch: CheckFetch = async (url, init) => {
	if (init.method === "POST") posts++;
	const id =
		url
			.split("/")
			.at(-1)
			?.replace(/-task$/, "") ?? "";
	reads.push(id);
	if (url.includes("/v1/videos/generations/"))
		return Response.json({
			id: `${id}-task`,
			object: "generation.task",
			model: "seedance-2-5",
			client_business_id: `${id}-business`,
			status: "completed",
			progress: 100,
			result: { type: "video", data: [{ url: signed(id) }] },
		});
	return status(id);
};
const transport: Transport = {
	resolve: async () => "93.184.216.34",
	request: async (url) => {
		const id = url.pathname.slice(1);
		transfers.push(id);
		return media(id);
	},
};

type Overrides = Partial<Parameters<typeof createAutoSave>[1]>;
function open(overrides: Overrides = {}) {
	const store = providerStore(installation);
	const handoffs: string[] = [];
	const jobs = createJobTracking(installation, store, {
		fetch,
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, delivery) => {
			handoffs.push(id);
			autoSave.deliver(id, delivery);
		},
	});
	const autoSave = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport,
		...overrides,
	});
	const gallery = createGallery(installation);
	return {
		jobs,
		autoSave,
		gallery,
		handoffs,
		async start() {
			await gallery.recover();
			await saveIntentStore(installation).recoverCrashed(now);
			await jobs.resume();
			autoSave.start();
			await settle(this);
		},
		async close() {
			jobs.close();
			await autoSave.close();
		},
	};
}
async function settle(target = runtime) {
	await Bun.sleep(5);
	await target?.autoSave.idle();
}
async function reopen(overrides: Overrides = {}) {
	await runtime?.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = open(overrides);
	await runtime.start();
	return runtime;
}
/** A crash: the process stops without close(), so its claims stay behind for startup. */
async function crash(overrides: Overrides = {}) {
	runtime?.jobs.close();
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = open(overrides);
	await runtime.start();
	return runtime;
}
async function insert(id: string, state = "running") {
	const isVideo = id.startsWith("video");
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job
			(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,submission_recorded_at,task_id,next_read_at,video_terms)
			VALUES (${id},${id},'poyo',1,'{}',${state},${isVideo ? "h3-max" : "seedream-5.5"},${now},${now + 120_000},
			${now},${`${id}-task`},${now},${isVideo ? "[]" : null})`),
	);
}
/** A running video job with the Save limit Queue stores. */
async function insertVideo(
	id: string,
	model: "seedance-2-5" | "seedance-2.5" | "h3-max",
	limit: number | null,
) {
	const toapis = model === "seedance-2-5";
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job
			(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,submission_recorded_at,
			task_id,next_read_at,business_id,video_terms,save_seconds)
			VALUES (${id},${id},${toapis ? "toapis" : "poyo"},1,'{}','running',${model},'text-to-video',${now},
			${now + 120_000},${now},${`${id}-task`},${now},${toapis ? `${id}-business` : null},'[]',${limit})`),
	);
}
const job = (id: string) =>
	installation.use((db) =>
		db.get<{
			save_due: number | null;
			save_hold: string | null;
			save_attempt: string | null;
			save_tries: number;
		}>(sql`SELECT save_due, save_hold, save_attempt, save_tries FROM image_job WHERE id=${id}`),
	);
const summary = async (id: string) => (await runtime?.jobs.list())?.find((row) => row.id === id);
const leftovers = async () =>
	(await readdir(directory)).filter(
		(name) => name.endsWith(".part") || name.startsWith("gallery-"),
	);
async function complete(...ids: string[]) {
	for (const id of ids) await insert(id);
	for (const id of ids) await runtime?.jobs.refresh(id);
	await settle();
}

test("a completed image and video save with no click and no extra status read", async () => {
	runtime = open();
	await runtime.start();
	await complete("image", "video");
	expect(reads).toEqual(["image", "video"]);
	expect(runtime.handoffs).toEqual(["image", "video"]);
	expect(await summary("image")).toMatchObject({ library: "saved", retryable: false });
	expect((await galleryStorage(installation).read("image"))?.bytes).toEqual(referencePng);
	const saved = await runtime.gallery.openVideo("video");
	try {
		expect(await saved?.handle.readFile()).toEqual(video);
	} finally {
		await saved?.handle.close();
	}
	expect(await job("image")).toEqual({
		save_due: null,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
	// Refresh on a saved job hands nothing over and downloads nothing.
	now += 10_000;
	await runtime.jobs.refresh("image");
	await settle();
	expect(runtime.handoffs).toHaveLength(2);
	expect(transfers).toEqual(["image", "video"]);
	expect(posts).toBe(0);
});

test("duplicate handoffs transfer once and at most two images and one video run together", async () => {
	const gate = Promise.withResolvers<void>();
	let peak = { image: 0, video: 0 };
	const running = { image: 0, video: 0 };
	const track = async <T>(kind: "image" | "video", work: () => Promise<T>) => {
		running[kind]++;
		peak = {
			image: Math.max(peak.image, running.image),
			video: Math.max(peak.video, running.video),
		};
		await gate.promise;
		try {
			return await work();
		} finally {
			running[kind]--;
		}
	};
	runtime = open({
		transferImage: (url, t, signal) => track("image", () => downloadImage(url, t, signal)),
		transferVideo: (source, path, t, signal) =>
			track("video", () => downloadVideo(source, path, t, signal)),
	});
	await runtime.start();
	const ids = ["image-1", "image-2", "image-3", "video-1", "video-2"];
	for (const id of ids) await insert(id);
	// The query gate allows two status reads a second.
	for (const [index, id] of ids.entries()) {
		now = start + Math.floor(index / 2) * 1_000;
		await runtime.jobs.refresh(id);
	}
	runtime.autoSave.deliver("image-1", { url: signed("image-1"), fallback: null });
	await until(() => running.image === 2 && running.video === 1);
	gate.resolve();
	await settle();
	expect(peak).toEqual({ image: 2, video: 1 });
	expect(transfers.sort()).toEqual([...ids].sort());
	for (const id of ids) expect((await summary(id))?.library, id).toBe("saved");
});

/** Polls a condition so a loaded host cannot outrun a fixed sleep. */
async function until(condition: () => boolean | Promise<boolean>, timeout = 5_000) {
	const deadline = performance.now() + timeout;
	while (!(await condition())) {
		if (performance.now() > deadline) throw new Error("condition not met in time");
		await Bun.sleep(5);
	}
}

/** A transfer and a verification that each count how many run together, held at a gate. */
function overlapProbe() {
	const transfers = { running: 0, peak: 0, finished: 0, gate: Promise.withResolvers<void>() };
	const verifications = { running: 0, peak: 0, started: 0, gate: Promise.withResolvers<void>() };
	const firstVerification = Promise.withResolvers<void>();
	return {
		transfers,
		verifications,
		firstVerification: firstVerification.promise,
		overrides: {
			transferImage: async (url, t, signal) => {
				transfers.peak = Math.max(transfers.peak, ++transfers.running);
				try {
					await transfers.gate.promise;
					return await downloadImage(url, t, signal);
				} finally {
					transfers.running--;
					transfers.finished++;
				}
			},
			verify: async (bytes) => {
				verifications.started++;
				verifications.peak = Math.max(verifications.peak, ++verifications.running);
				firstVerification.resolve();
				try {
					await verifications.gate.promise;
					return await verifyImage(bytes);
				} finally {
					verifications.running--;
				}
			},
		} satisfies Overrides,
	};
}

test("two image saves overlap their transfers while only one verifies at a time", async () => {
	const probe = overlapProbe();
	runtime = open(probe.overrides);
	await runtime.start();
	for (const id of ["image-1", "image-2"]) await insert(id);
	for (const id of ["image-1", "image-2"]) await runtime.jobs.refresh(id);
	await until(() => probe.transfers.running === 2);
	probe.transfers.gate.resolve();
	await probe.firstVerification;
	// Both transfers finish; the second verification waits for the first.
	await until(() => probe.transfers.finished === 2);
	await Bun.sleep(20);
	expect(transfers.sort()).toEqual(["image-1", "image-2"]);
	expect(probe.verifications).toMatchObject({ running: 1, started: 1 });
	probe.verifications.gate.resolve();
	await settle();
	expect(probe.transfers.peak).toBe(2);
	expect(probe.verifications).toMatchObject({ peak: 1, started: 2 });
	for (const id of ["image-1", "image-2"]) expect((await summary(id))?.library, id).toBe("saved");
});

test("shutdown rejects a save waiting to verify at once and releases both claims", async () => {
	const probe = overlapProbe();
	probe.transfers.gate.resolve();
	runtime = open(probe.overrides);
	await runtime.start();
	const ids = ["image-1", "image-2"];
	for (const id of ids) await insert(id);
	for (const id of ids) await runtime.jobs.refresh(id);
	await probe.firstVerification;
	await until(() => probe.transfers.finished === 2);
	expect(transfers.sort()).toEqual(ids);
	const claimed = async () =>
		(await Promise.all(ids.map(job))).filter((row) => row?.save_attempt).length;
	expect(await claimed()).toBe(2);
	let closed = false;
	const closing = runtime.autoSave.close().then(() => {
		closed = true;
	});
	// The waiting save leaves at once; the running verification finishes before close resolves.
	await until(async () => (await claimed()) === 1);
	expect(closed).toBe(false);
	probe.verifications.gate.resolve();
	await closing;
	expect(probe.verifications.started).toBe(1);
	for (const id of ids)
		expect(await job(id)).toEqual({
			save_due: start,
			save_hold: null,
			save_attempt: null,
			save_tries: 0,
		});
	expect(await runtime.gallery.list()).toEqual([]);
	now += 5_000;
	await reopen();
	for (const id of ids) expect((await summary(id))?.library, id).toBe("saved");
});

test("a video waiting behind the cap starts when the first video's claim misses", async () => {
	for (const id of ["video-1", "video-2"]) {
		await insert(id, "completed");
		await installation.use((db) =>
			db.run(sql`UPDATE image_job SET save_due=0, next_read_at=0 WHERE id=${id}`),
		);
	}
	const store = providerStore(installation);
	let raced = false;
	runtime = open({
		// Remove lands after the worker listed both videos and before it claims the first.
		readability: async () => {
			if (!raced) {
				raced = true;
				await runtime?.gallery.remove("video-1");
			}
			return store.jobReadability();
		},
	});
	await runtime.start();
	expect(await job("video-1")).toMatchObject({ save_hold: "removed", save_attempt: null });
	expect((await summary("video-2"))?.library).toBe("saved");
	expect(transfers).toEqual(["video-2"]);
});

test("a backfilled batch of three waits for the read gate without counting a try", async () => {
	runtime = open();
	for (const id of ["image-1", "image-2", "image-3"]) {
		await insert(id, "completed");
		await installation.use((db) => db.run(sql`UPDATE image_job SET save_due=0 WHERE id=${id}`));
	}
	await runtime.start();
	expect(reads.toSorted()).toEqual(["image-1", "image-2"]);
	expect(await job("image-3")).toMatchObject({ save_due: start + 1_000, save_tries: 0 });
	expect(await summary("image-3")).toMatchObject({ library: "waiting" });
	now += 1_000;
	runtime.autoSave.start();
	await settle();
	expect(reads.toSorted()).toEqual(["image-1", "image-2", "image-3"]);
	for (const id of ["image-1", "image-2", "image-3"])
		expect((await summary(id))?.library).toBe("saved");
	expect(posts).toBe(0);
});

test("a recovery read the gate blocked waits without a try even when the gate opened meanwhile", async () => {
	await insert("image", "completed");
	await installation.use(async (db) => {
		await db.run(sql`UPDATE image_job SET save_due=0, next_read_at=0 WHERE id='image'`);
		await db.run(
			sql`INSERT INTO provider_start VALUES('poyo','query',${now}),('poyo','query',${now})`,
		);
	});
	// The gate opens between the refused reservation and the outcome check.
	const use = installation.use;
	const gateOpens = now + 1_000;
	let jump = true;
	installation.use = (async (work) => {
		const result = await use(work);
		const row =
			jump &&
			(await use((db) =>
				db.get<{ at: number }>(sql`SELECT next_read_at AS at FROM image_job WHERE id='image'`),
			));
		if (row && row.at === gateOpens) {
			jump = false;
			now = gateOpens;
		}
		return result;
	}) as typeof use;
	runtime = open();
	await runtime.start();
	expect(jump).toBe(false);
	expect(reads).toEqual([]);
	expect(await job("image")).toMatchObject({ save_hold: null, save_attempt: null, save_tries: 0 });
	expect(await summary("image")).toMatchObject({ library: "waiting" });
	now += 1_000;
	runtime.autoSave.start();
	await settle();
	expect(reads).toEqual(["image"]);
	expect((await summary("image"))?.library).toBe("saved");
	expect(posts).toBe(0);
});

test("a crash after completion or after the claim recovers with one read, also inside a cooldown", async () => {
	runtime = open();
	await runtime.start();
	await insert("image");
	// The process stops after the completing read commits, before the worker runs.
	void runtime.autoSave.close();
	await runtime.jobs.refresh("image");
	expect(await job("image")).toMatchObject({ save_due: start, save_attempt: null });
	await reopen();
	// Restart inside the completing read's cooldown: the recovery read waits without a try.
	expect(reads).toEqual(["image"]);
	expect(await job("image")).toMatchObject({ save_due: start + 2_000, save_tries: 0 });
	now += 2_000;
	runtime.autoSave.start();
	await settle();
	expect(reads).toEqual(["image", "image"]);
	expect((await summary("image"))?.library).toBe("saved");

	// A claim left by a crash counts one try at startup, then saves once after the backoff.
	await insert("image-2", "completed");
	await installation.use((db) =>
		db.run(
			sql`UPDATE image_job SET save_due=0, save_attempt='crashed', next_read_at=0 WHERE id='image-2'`,
		),
	);
	await reopen();
	expect(await job("image-2")).toEqual({
		save_due: now + 30_000,
		save_hold: null,
		save_attempt: null,
		save_tries: 1,
	});
	expect(transfers).toEqual(["image"]);
	now += 30_000;
	runtime.autoSave.start();
	await settle();
	expect(reads.filter((id) => id === "image-2")).toEqual(["image-2"]);
	expect((await summary("image-2"))?.library).toBe("saved");
	expect(transfers).toEqual(["image", "image-2"]);
	expect(posts).toBe(0);
});

test("a save interrupted three times without close() shows Download failed with Retry download", async () => {
	// Each try reaches the transfer, which never ends, and the process stops there.
	let hung = 0;
	const hang: typeof downloadImage = () => {
		hung++;
		return new Promise(() => {});
	};
	const transferring = (count: number) => async () =>
		hung === count && (await job("image"))?.save_attempt != null;
	runtime = open({ transferImage: hang });
	await runtime.start();
	await insert("image");
	await runtime.jobs.refresh("image");
	await until(transferring(1));
	for (const [tries, backoff] of [
		[1, 30_000],
		[2, 120_000],
	]) {
		await crash({ transferImage: hang });
		expect(await job("image")).toEqual({
			save_due: now + backoff,
			save_hold: null,
			save_attempt: null,
			save_tries: tries,
		});
		expect(await summary("image")).toMatchObject({ retryable: false });
		now += backoff;
		runtime.autoSave.start();
		await until(transferring(tries + 1));
	}
	await crash();
	expect(await job("image")).toEqual({
		save_due: null,
		save_hold: "failed",
		save_attempt: null,
		save_tries: 3,
	});
	expect(await summary("image")).toMatchObject({ library: "failed", retryable: true });
	// The completing read and one recovery read per backoff; nothing was transferred.
	expect(reads).toEqual(["image", "image", "image"]);
	expect(transfers).toEqual([]);
	now += 2_000;
	expect(await runtime.autoSave.retry("image")).toBe(true);
	await settle();
	expect(await summary("image")).toMatchObject({ library: "saved" });
	expect(reads).toEqual(["image", "image", "image", "image"]);
	expect(posts).toBe(0);
});

test("a close() during a transfer gives the claim back and counts nothing", async () => {
	runtime = open({
		transferImage: (_url, _transport, signal) =>
			new Promise((_resolve, reject) =>
				signal?.addEventListener("abort", () => reject(signal.reason), { once: true }),
			),
	});
	await runtime.start();
	await insert("image");
	await runtime.jobs.refresh("image");
	await until(async () => (await job("image"))?.save_attempt != null);
	await reopen();
	expect(await job("image")).toMatchObject({ save_hold: null, save_attempt: null, save_tries: 0 });
	now += 2_000;
	runtime.autoSave.start();
	await settle();
	expect((await summary("image"))?.library).toBe("saved");
	expect(transfers).toEqual(["image"]);
});

test("a Poyo.ai kling-4.0-image job saves on the 8K profile and a Seedream job on the standard one", async () => {
	const transfers: [string, unknown][] = [];
	const verifies: [number, unknown][] = [];
	runtime = open({
		transferImage: (url, transport, signal, profile) => {
			transfers.push([new URL(url).pathname.slice(1), profile]);
			return downloadImage(url, transport, signal, profile);
		},
		verify: (bytes, profile) => {
			verifies.push([bytes.length, profile]);
			return verifyImage(bytes, profile);
		},
	});
	await runtime.start();
	for (const [id, operation] of [
		["kling", "text-to-image"],
		["kling-edit", "reference-image-edit"],
	] as const) {
		await insert(id);
		await installation.use((db) =>
			db.run(
				sql`UPDATE image_job SET model='kling-4.0-image', operation=${operation} WHERE id=${id}`,
			),
		);
	}
	await complete("seedream");
	// Reads on one key are spaced a second apart.
	for (const id of ["kling", "kling-edit"]) {
		now += 1_000;
		await runtime.jobs.refresh(id);
	}
	await settle();
	for (const id of ["seedream", "kling", "kling-edit"])
		expect((await summary(id))?.library, id).toBe("saved");
	expect(Object.fromEntries(transfers)).toEqual({
		seedream: standardProfile,
		kling: largeProfile,
		"kling-edit": largeProfile,
	});
	// One verify on the standard profile and two on the 8K profile, in any order.
	expect(verifies.filter(([, profile]) => profile === standardProfile)).toHaveLength(1);
	expect(verifies.filter(([, profile]) => profile === largeProfile)).toHaveLength(2);
	expect(verifies).toHaveLength(3);
});

test("a key replaced before publication fences the attempt and keeps the job waiting for its key", async () => {
	media = async (id) => {
		await providerStore(installation).save("poyo", "replacement", now, true, 1);
		return new Response(id.startsWith("video") ? video : referencePng);
	};
	runtime = open();
	await runtime.start();
	await complete("image");
	expect(await runtime.gallery.get("image")).toBeNull();
	expect(await job("image")).toMatchObject({
		save_due: start,
		save_hold: null,
		save_attempt: null,
	});
	expect(await summary("image")).toMatchObject({ library: "needs-key", retryable: false });
	runtime.autoSave.start();
	await settle();
	expect(transfers).toEqual(["image"]);
});

test("a key replaced during a transfer that then fails or finds an unsupported file changes nothing", async () => {
	const gate = Promise.withResolvers<void>();
	// Replace the key only once both transfers have started.
	const arrived = Promise.withResolvers<void>();
	const started = new Set<string>();
	media = async (id) => {
		started.add(id);
		if (started.size === 2) arrived.resolve();
		await gate.promise;
		return id === "image" ? new Response(null, { status: 404 }) : new Response(referenceGif);
	};
	runtime = open();
	await runtime.start();
	for (const id of ["image", "image-gif"]) {
		await insert(id);
		await runtime.jobs.refresh(id);
	}
	const original = await installation.use((db) =>
		db.get<{ revision: number; ciphertext: string; verified_at: number; seedream: number }>(
			sql`SELECT revision, ciphertext, verified_at, seedream FROM provider_credential WHERE provider='poyo'`,
		),
	);
	await arrived.promise;
	await providerStore(installation).save("poyo", "replacement", now, true, 1);
	gate.resolve();
	await settle();
	for (const id of ["image", "image-gif"]) {
		expect(await job(id)).toEqual({
			save_due: start,
			save_hold: null,
			save_attempt: null,
			save_tries: 0,
		});
		expect(await summary(id)).toMatchObject({ library: "needs-key" });
	}
	// Nothing was consumed: once the original key is current again, both save.
	await installation.use((db) =>
		db.run(sql`UPDATE provider_credential SET revision=${original?.revision},
			ciphertext=${original?.ciphertext}, verified_at=${original?.verified_at},
			seedream=${original?.seedream} WHERE provider='poyo'`),
	);
	media = () => new Response(referencePng);
	now += 5_000;
	runtime.autoSave.start();
	await settle();
	for (const id of ["image", "image-gif"]) expect((await summary(id))?.library).toBe("saved");
	// The fenced attempts forgot their links, so each recovery read afresh.
	expect(reads.toSorted()).toEqual(["image", "image", "image-gif", "image-gif"]);
});

test("full disk fails three times for images and videos and leaves no partial file", async () => {
	const full = () => Object.assign(new Error("Fixture disk full"), { code: "ENOSPC" });
	runtime = open({
		transferImage: async () => {
			throw full();
		},
		transferVideo: async (_source, path) => {
			await writeFile(path, video.subarray(0, 100));
			throw full();
		},
	});
	await runtime.start();
	await complete("image", "video");
	for (const id of ["image", "video"]) {
		expect(await job(id)).toMatchObject({ save_due: start + 30_000, save_tries: 1 });
		expect(await summary(id)).toMatchObject({ library: "waiting" });
	}
	now += 30_000;
	runtime.autoSave.start();
	await settle();
	for (const id of ["image", "video"])
		expect(await job(id)).toMatchObject({ save_due: now + 120_000, save_tries: 2 });
	now += 120_000;
	runtime.autoSave.start();
	await settle();
	for (const id of ["image", "video"]) {
		expect(await job(id)).toEqual({
			save_due: null,
			save_hold: "failed",
			save_attempt: null,
			save_tries: 3,
		});
		expect(await summary(id)).toMatchObject({ library: "failed", retryable: true });
	}
	expect(await leftovers()).toEqual([]);
	// The database stays writable.
	expect(await runtime.autoSave.retry("image")).toBe(true);
	expect(reads).toEqual(["image", "video"]);
});

test("a CDN 404 three times ends in Download failed, then Retry download reads once and saves", async () => {
	let missing = true;
	media = (id) =>
		missing ? new Response(null, { status: 404 }) : new Response(referencePng, { headers: { id } });
	runtime = open();
	await runtime.start();
	await complete("image");
	for (const wait of [30_000, 120_000]) {
		now += wait;
		runtime.autoSave.start();
		await settle();
	}
	expect(transfers).toEqual(["image", "image", "image"]);
	expect(await summary("image")).toMatchObject({ library: "failed", retryable: true });
	expect(reads).toEqual(["image"]);
	missing = false;
	expect(await runtime.autoSave.retry("image")).toBe(true);
	await settle();
	expect(reads).toEqual(["image", "image"]);
	expect(await summary("image")).toMatchObject({ library: "saved" });
	expect(posts).toBe(0);
});

test("a completion without a usable link shows Download failed with no extra read", async () => {
	status = (id) => finished(id, null);
	runtime = open();
	await runtime.start();
	await complete("image", "video");
	expect(reads).toEqual(["image", "video"]);
	for (const id of ["image", "video"])
		expect(await job(id)).toMatchObject({ save_hold: "failed", save_due: null, save_tries: 0 });
	expect(transfers).toEqual([]);
	status = (id) => finished(id);
	now += 5_000;
	expect(await runtime.autoSave.retry("video")).toBe(true);
	await settle();
	expect(reads).toEqual(["image", "video", "video"]);
	expect((await summary("video"))?.library).toBe("saved");
});

test("a link-less completion shows Download failed at once and a restart reads nothing", async () => {
	status = (id) => finished(id, null);
	runtime = open();
	await runtime.start();
	await insert("image");
	// The process stops after the completing read commits, before the worker runs.
	void runtime.autoSave.close();
	await runtime.jobs.refresh("image");
	expect(await job("image")).toMatchObject({ save_hold: "failed", save_due: null });
	expect(await summary("image")).toMatchObject({ library: "failed", retryable: true });
	await reopen();
	expect(reads).toEqual(["image"]);
	expect(await job("image")).toMatchObject({ save_hold: "failed", save_due: null });
});

test("a Retry or a recovery whose read has no usable link makes one read and shows Download failed", async () => {
	status = (id) => finished(id, null);
	runtime = open();
	await runtime.start();
	await complete("image");
	now += 5_000;
	expect(await runtime.autoSave.retry("image")).toBe(true);
	await settle();
	expect(reads).toEqual(["image", "image"]);
	expect(await job("image")).toMatchObject({ save_hold: "failed", save_due: null });
	expect(await summary("image")).toMatchObject({ library: "failed", retryable: true });

	// Recovery after a restart reads once as well.
	await insert("image-2", "completed");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=0, next_read_at=0 WHERE id='image-2'`),
	);
	await reopen();
	expect(reads).toEqual(["image", "image", "image-2"]);
	expect(await job("image-2")).toMatchObject({ save_hold: "failed", save_due: null });
	for (const wait of [30_000, 120_000]) {
		now += wait;
		runtime.autoSave.start();
		await settle();
	}
	expect(reads).toEqual(["image", "image", "image-2"]);
	expect(posts).toBe(0);
});

test("a Retry or a recovery read that finds an unsupported video result holds it as unsupported", async () => {
	const twoClips = (id: string) =>
		Response.json({
			code: 200,
			data: {
				task_id: `${id}-task`,
				status: "finished",
				files: [1, 2].map(() => ({ file_type: "video", file_url: signed(id) })),
			},
		});
	status = (id) => finished(id, null);
	runtime = open();
	await runtime.start();
	await complete("video");
	expect(await summary("video")).toMatchObject({ library: "failed", retryable: true });
	status = twoClips;
	now += 5_000;
	expect(await runtime.autoSave.retry("video")).toBe(true);
	await settle();
	expect(await job("video")).toMatchObject({ save_hold: "unsupported", save_due: null });
	expect(await summary("video")).toMatchObject({ library: "unsupported", retryable: false });

	await insert("video-2", "completed");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=0, next_read_at=0 WHERE id='video-2'`),
	);
	await reopen();
	expect(await job("video-2")).toMatchObject({ save_hold: "unsupported", save_due: null });
	expect(await summary("video-2")).toMatchObject({ library: "unsupported", retryable: false });
	// Refresh reads again but never reopens the held intent.
	now += 5_000;
	await runtime.jobs.refresh("video-2");
	await settle();
	expect(await summary("video-2")).toMatchObject({ library: "unsupported", retryable: false });
	expect(reads).toEqual(["video", "video", "video-2", "video-2"]);
	expect(transfers).toEqual([]);
	expect(posts).toBe(0);
});

test("a due time beyond the timer limit waits instead of looping", async () => {
	await insert("image", "completed");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=${start + 30 * 86_400_000} WHERE id='image'`),
	);
	let clock = 0;
	runtime = open({
		now: () => {
			clock++;
			return now;
		},
	});
	await runtime.start();
	const before = clock;
	await Bun.sleep(50);
	expect(clock - before).toBeLessThan(3);
	expect(reads).toEqual([]);
});

test("an expired pending job is cleared without any request", async () => {
	await insert("image", "completed");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=0, expires_at=${start - 1} WHERE id='image'`),
	);
	runtime = open();
	await runtime.start();
	expect(await job("image")).toMatchObject({ save_due: null, save_hold: null });
	expect(await summary("image")).toMatchObject({ library: "expired", retryable: false });
	expect([reads, transfers]).toEqual([[], []]);
});

test("an expired pending job is cleared even after its key was replaced", async () => {
	await insert("image", "completed");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=0, expires_at=${start - 1} WHERE id='image'`),
	);
	// Expiry needs no provider access, so the replaced key must not keep the intent pending.
	await providerStore(installation).save("poyo", "replacement", now, true, 1);
	runtime = open();
	await runtime.start();
	await settle();
	expect(await job("image")).toMatchObject({ save_due: null, save_hold: null, save_attempt: null });
	expect([reads, transfers]).toEqual([[], []]);
});

test("a short body without Content-Length counts a try and never holds the job", async () => {
	media = (id) =>
		new Response(
			new Blob([
				id.startsWith("video") ? video.subarray(0, -100) : referencePng.subarray(0, -12),
			]).stream(),
		);
	runtime = open();
	await runtime.start();
	await complete("image", "video");
	for (const id of ["image", "video"])
		expect(await job(id)).toMatchObject({ save_hold: null, save_tries: 1 });
	expect(await leftovers()).toEqual([]);
});

/** Fault the attempt's outcome write while unrelated scheduling queries can still run. */
function failSaveOutcome(shouldFail: () => boolean) {
	const use = installation.use;
	const dialect = new SQLiteDialect();
	installation.use = (work) =>
		use((db) =>
			work(
				new Proxy(db, {
					get(target, property) {
						if (property === "get") {
							return (statement: SQL) => {
								const query = dialect.sqlToQuery(statement).sql;
								if (
									query.startsWith(
										"UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL",
									) &&
									shouldFail()
								)
									return Promise.reject(
										Object.assign(new Error("Fixture database full"), { code: "SQLITE_FULL" }),
									);
								return target.get(statement);
							};
						}
						const value = Reflect.get(target, property);
						return typeof value === "function" ? value.bind(target) : value;
					},
				}),
			),
		);
}

test("a failed write that settles an attempt looks again after a delay without another event", async () => {
	let failNext = false;
	failSaveOutcome(() => {
		if (!failNext) return false;
		failNext = false;
		return true;
	});
	let refuse = true;
	runtime = open({
		settleRetryDelay: 20,
		transferImage: async (url, transport, signal) => {
			if (!refuse) return downloadImage(url, transport, signal);
			refuse = false;
			failNext = true;
			throw new Error("Fixture CDN reset");
		},
	});
	await runtime.start();
	await complete("image");
	// Past the completing read's cooldown. Nothing else happens: no handoff, Retry or restart.
	now += 2_000;
	await Bun.sleep(200);
	await settle();
	expect((await summary("image"))?.library).toBe("saved");
});

test("a claim whose release also failed is cleared by the next pass without a restart", async () => {
	let failures = 0;
	failSaveOutcome(() => {
		if (!failures) return false;
		failures--;
		return true;
	});
	let refuse = true;
	runtime = open({
		settleRetryDelay: 20,
		transferImage: async (url, transport, signal) => {
			if (!refuse) return downloadImage(url, transport, signal);
			refuse = false;
			// Both the outcome write and the release that gives the claim back fail.
			failures = 2;
			throw new Error("Fixture CDN reset");
		},
	});
	await runtime.start();
	await complete("image");
	now += 2_000;
	await Bun.sleep(200);
	await settle();
	expect((await summary("image"))?.library).toBe("saved");
});

test("a failed write that settles an attempt gives the claim back without counting a try", async () => {
	let failNext = false;
	failSaveOutcome(() => {
		if (!failNext) return false;
		failNext = false;
		return true;
	});
	let refuse = true;
	let failAfterRead = false;
	runtime = open({
		// The transfer fails, then the write that records its outcome fails too.
		transferImage: async (url, transport, signal) => {
			if (!refuse) return downloadImage(url, transport, signal);
			failNext = true;
			throw new Error("Fixture CDN reset");
		},
		readForSave: async (id) => {
			const read = await (runtime as ReturnType<typeof open>).jobs.readForSave(id);
			failNext = failAfterRead;
			return read;
		},
	});
	await runtime.start();
	await complete("image");
	expect(await job("image")).toEqual({
		save_due: start,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
	expect(await summary("image")).toMatchObject({ library: "waiting" });
	refuse = false;
	now += 2_000;
	runtime.autoSave.start();
	await settle();
	expect((await summary("image"))?.library).toBe("saved");
	expect(reads).toEqual(["image", "image"]);

	// A recovery read's cooldown whose deferral fails is given back the same way.
	await insert("image-2", "completed");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=0, next_read_at=${now + 5_000} WHERE id='image-2'`),
	);
	failAfterRead = true;
	runtime.autoSave.start();
	await settle();
	expect(await job("image-2")).toEqual({
		save_due: 0,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
	failAfterRead = false;
	now += 5_000;
	runtime.autoSave.start();
	await settle();
	expect((await summary("image-2"))?.library).toBe("saved");
	expect(reads).toEqual(["image", "image", "image-2"]);
	expect(posts).toBe(0);
});

test("still WebP saves its delivered bytes, animated or imageless WebP is held and a truncated one retries", async () => {
	const { saves, held, truncated } = await webpFixtures();
	const files: Record<string, Buffer<ArrayBuffer>> = {
		"image-lossy": saves.lossy,
		"image-lossless": saves.losslessAlpha,
		"image-animated": held.animated,
		"image-truncated": truncated["cut short"],
		"image-imageless": held["no image chunk"],
	};
	media = (id) => new Response(files[id] ?? referencePng);
	runtime = open();
	await runtime.start();
	// The read gate admits two status reads at a time.
	await complete("image-lossy", "image-lossless");
	now += 10_000;
	await complete("image-animated", "image-imageless");
	now += 10_000;
	await complete("image-truncated");
	for (const id of ["image-lossy", "image-lossless"]) {
		expect(await summary(id)).toMatchObject({ library: "saved", retryable: false });
		expect(await galleryStorage(installation).read(id)).toEqual({
			mime: "image/webp",
			bytes: files[id],
		});
	}
	for (const id of ["image-animated", "image-imageless"]) {
		expect(await summary(id)).toMatchObject({ library: "unsupported", retryable: false });
		expect(await job(id)).toMatchObject({ save_hold: "unsupported", save_tries: 0 });
	}
	expect(await job("image-truncated")).toMatchObject({ save_hold: null, save_tries: 1 });
	for (const wait of [30_000, 120_000]) {
		now += wait;
		runtime.autoSave.start();
		await settle();
	}
	expect(transfers.filter((id) => id === "image-truncated")).toHaveLength(3);
	expect(await summary("image-truncated")).toMatchObject({ library: "failed", retryable: true });
	for (const id of ["image-animated", "image-imageless"])
		expect(transfers.filter((transfer) => transfer === id)).toHaveLength(1);
	expect(posts).toBe(0);
});

test("complete files outside the profile are held as unsupported or WebM", async () => {
	const webm = Buffer.concat([
		Buffer.from("1a45dfa38b42868101428284", "hex"),
		Buffer.from("webm"),
		Buffer.alloc(32),
	]);
	media = (id) => new Response(id === "video-webm" ? webm : referenceGif);
	runtime = open();
	await runtime.start();
	await complete("image", "video-webm");
	expect(await summary("image")).toMatchObject({ library: "unsupported", retryable: false });
	expect(await summary("video-webm")).toMatchObject({ library: "webm", retryable: false });
	expect(await leftovers()).toEqual([]);
});

test.each([
	["seedance-2-5", 30, [31, 2], [311, 20]],
	["h3-max", 15, [8, 1], [161, 20]],
	["h3-max", null, [6, 1], [121, 20]],
] as const)(
	"a %s job with a %p-second limit saves its edge clip and holds one a tenth longer, with no retry or POST",
	async (model, limit, [num, den], [overNum, overDen]) => {
		await providerStore(installation).save("toapis", credential, now, false, 0);
		media = (id) =>
			new Response(
				id === "video-edge" ? retimeClip(video, num, den) : retimeClip(video, overNum, overDen),
			);
		runtime = open();
		await runtime.start();
		await insertVideo("video-edge", model, limit);
		await insertVideo("video-over", model, limit);
		for (const id of ["video-edge", "video-over"]) await runtime.jobs.refresh(id);
		await settle();
		const seconds = (limit ?? 11) + 1;
		expect((await runtime.gallery.list()).map(({ jobId, duration }) => [jobId, duration])).toEqual([
			["video-edge", seconds],
		]);
		expect(await summary("video-over")).toMatchObject({ library: "unsupported", retryable: false });
		expect(await job("video-over")).toMatchObject({ save_hold: "unsupported", save_tries: 0 });
		expect(reads.toSorted()).toEqual(["video-edge", "video-over"]);
		expect(transfers.toSorted()).toEqual(["video-edge", "video-over"]);
		expect(posts).toBe(0);
	},
);

test("shutdown during a write releases the claim without a try and the next start saves once", async () => {
	const writing = Promise.withResolvers<void>();
	runtime = open({
		transferVideo: (source, path, _transport, signal) => {
			writing.resolve();
			return downloadVideo(
				source,
				path,
				{ resolve: async () => "93.184.216.34", request: () => new Promise<Response>(() => {}) },
				signal,
			);
		},
	});
	await runtime.start();
	await insert("video");
	await runtime.jobs.refresh("video");
	await writing.promise;
	await runtime.close();
	expect(await job("video")).toEqual({
		save_due: start,
		save_hold: null,
		save_attempt: null,
		save_tries: 0,
	});
	expect(await leftovers()).toEqual([]);
	now += 5_000;
	await reopen();
	expect((await summary("video"))?.library).toBe("saved");
	expect(transfers).toEqual(["video"]);
});

test("shutdown during a slow pass waits for it and touches the database no more", async () => {
	await insert("image", "completed");
	await installation.use((db) => db.run(sql`UPDATE image_job SET save_due=0 WHERE id='image'`));
	const use = installation.use;
	let closed = false;
	let late = 0;
	installation.use = ((work) => {
		if (closed) late++;
		return use(work);
	}) as typeof use;
	const listed = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	const store = providerStore(installation);
	runtime = open({
		readability: async () => {
			listed.resolve();
			await gate.promise;
			return store.jobReadability();
		},
	});
	runtime.autoSave.start();
	await listed.promise;
	const closing = runtime.autoSave.close().then(() => {
		closed = true;
	});
	await Bun.sleep(10);
	expect(closed).toBe(false);
	gate.resolve();
	await closing;
	await Bun.sleep(10);
	expect(late).toBe(0);
	expect(reads).toEqual([]);
	expect(await job("image")).toMatchObject({ save_due: 0, save_attempt: null, save_tries: 0 });
});

test("Remove during a transfer keeps the hold, and Download again saves while the old attempt unwinds", async () => {
	const holds: PromiseWithResolvers<void>[] = [];
	const arrived: PromiseWithResolvers<void>[] = [Promise.withResolvers(), Promise.withResolvers()];
	media = async (id) => {
		const hold = Promise.withResolvers<void>();
		holds.push(hold);
		arrived[holds.length - 1]?.resolve();
		await hold.promise;
		return new Response(id.startsWith("video") ? video : referencePng);
	};
	runtime = open();
	await runtime.start();
	for (const id of ["image", "video"]) {
		await insert(id);
		await runtime.jobs.refresh(id);
	}
	await Promise.all(arrived.map((entry) => entry.promise));
	await runtime.gallery.remove("image");
	await runtime.gallery.remove("video");
	expect(await runtime.autoSave.retry("image")).toBe(true);
	for (const hold of holds) hold.resolve();
	await settle();
	expect(await runtime.gallery.get("video")).toBeNull();
	expect(await job("video")).toMatchObject({
		save_hold: "removed",
		save_due: null,
		save_attempt: null,
	});
	expect(await summary("video")).toMatchObject({ library: "removed", retryable: true });
	// The new attempt waited for the fenced one, read once and saved.
	for (const hold of holds.slice(2)) hold.resolve();
	media = (id) => new Response(id.startsWith("video") ? video : referencePng);
	now += 5_000;
	runtime.autoSave.start();
	await settle();
	expect((await summary("image"))?.library).toBe("saved");
	expect(await leftovers()).toHaveLength(1);
});

test("Remove and Download again during a recovery read leave the fenced link behind", async () => {
	await insert("image", "completed");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET save_due=0, next_read_at=0 WHERE id='image'`),
	);
	const reading = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	status = (id) => {
		reading.resolve();
		return gate.promise.then(() => finished(id));
	};
	runtime = open();
	runtime.autoSave.start();
	await reading.promise;
	await runtime.gallery.remove("image");
	expect(await runtime.autoSave.retry("image")).toBe(true);
	gate.resolve();
	await settle();
	expect(await runtime.gallery.get("image")).toBeNull();
	expect(reads).toEqual(["image"]);
	// The new attempt reads afresh instead of reusing the fenced attempt's link.
	status = (id) => finished(id);
	now += 60_000;
	runtime.autoSave.start();
	await settle();
	expect(reads).toEqual(["image", "image"]);
	expect((await summary("image"))?.library).toBe("saved");
});

test("a missing file stays unavailable until Download again", async () => {
	runtime = open();
	await runtime.start();
	await complete("image");
	const [file] = await leftovers();
	await rm(join(directory, file));
	expect(await runtime.gallery.list()).toMatchObject([{ jobId: "image", available: false }]);
	runtime.autoSave.start();
	await settle();
	expect(await summary("image")).toMatchObject({ library: "unavailable", retryable: true });
	expect(transfers).toEqual(["image"]);
	now += 5_000;
	expect(await runtime.autoSave.retry("image")).toBe(true);
	await settle();
	expect(await summary("image")).toMatchObject({ library: "saved" });
	expect(transfers).toEqual(["image", "image"]);
});

async function pendingPoyoReference(
	model: "muse-video-2" | "wan3.0-reference-to-video",
	paused: boolean,
) {
	const id = "video";
	const key = {
		provider: "poyo",
		model,
		operation: "reference-to-video",
		route: "POST /api/generate/submit",
	} as const;
	const contract = videoJobContract(key, "a".repeat(64), { references: 1 });
	const binding = poyoBinding(
		await installation.use(reviewSignerIn),
		id,
		contract,
		"b".repeat(64),
		["https://cdn.example.net/input"],
	);
	await insert(id, "completed");
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET model=${key.model},operation=${key.operation},
			contract=${contract},binding=${binding},save_seconds=30,save_due=${now},
			pause_reason=${paused ? "authorization" : null},completion_seen=1 WHERE id=${id}`),
	);
	// Every first completion records a link history, even an empty one.
	await installation.use((db) =>
		db.transaction(async (tx) => {
			const job = await tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id}`);
			if (!job) throw new Error("Missing Poyo.ai job.");
			await resultLinkStore(installation, () => now).record(tx, {
				job,
				origin: "https://api.poyo.ai",
				observedAt: now,
				firstCompletion: true,
				links: [],
			});
		}),
	);
	return id;
}

test.each(["paused", "pending"])(
	"lost Poyo input proof stops a %s Save but keeps Refresh billing",
	async (state) => {
		const id = await pendingPoyoReference("muse-video-2", state === "paused");
		await installation.use((db) =>
			db.run(sql`UPDATE image_review_key SET secret=${"c".repeat(64)}`),
		);
		runtime = open();
		expect(await runtime.jobs.refreshPausedSave(id)).toBeFalse();
		expect(reads).toBeEmpty();
		const restarted = await reopen();
		expect(await job(id)).toMatchObject({
			save_hold: "unsupported",
			save_due: null,
			save_tries: 0,
		});
		expect(reads).toBeEmpty();
		status = () =>
			Response.json({
				code: 200,
				data: {
					task_id: "video-task",
					status: "finished",
					credits_amount: 19,
					files: [{ file_type: "video", file_url: signed(id) }],
				},
			});
		await restarted.jobs.refresh(id, "status");
		await settle();
		const row = await installation.use((db) =>
			db.get<{ billing: string }>(sql`SELECT billing FROM image_job WHERE id=${id}`),
		);
		expect(row?.billing).toContain('"credits":"19"');
		expect(reads).toEqual([id]);
		expect(transfers).toBeEmpty();
		expect(posts).toBe(0);
	},
);

test("valid Poyo input proof permits Retry and Download again, then damage preserves local playback", async () => {
	const id = await pendingPoyoReference("wan3.0-reference-to-video", true);
	runtime = open();
	await runtime.start();
	expect(await runtime.jobs.refreshPausedSave(id)).toBeTrue();
	await settle();
	expect(await runtime.gallery.get(id)).toMatchObject({ available: true });
	await runtime.gallery.remove(id);
	now += 10_000;
	expect(await runtime.autoSave.retry(id)).toBeTrue();
	await settle();
	await installation.use((db) =>
		db.run(sql`UPDATE image_job SET binding='damaged' WHERE id=${id}`),
	);
	const restarted = await reopen();
	const saved = await restarted.gallery.openVideo(id);
	try {
		expect(await saved?.handle.readFile()).toEqual(video);
	} finally {
		await saved?.handle.close();
	}
	await restarted.gallery.remove(id);
	expect(await restarted.autoSave.retry(id)).toBeFalse();
	expect(await job(id)).toMatchObject({ save_hold: "removed", save_due: null });
	expect(reads).toEqual([id, id]);
	expect(transfers).toEqual([id, id]);
});

test("a paused job saves after Refresh with exactly one status read", async () => {
	let paused = true;
	status = (id) => (paused ? new Response(null, { status: 401 }) : finished(id));
	runtime = open();
	await runtime.start();
	await insert("image", "completed");
	await installation.use((db) => db.run(sql`UPDATE image_job SET save_due=0 WHERE id='image'`));
	runtime.autoSave.start();
	await settle();
	expect(await summary("image")).toMatchObject({ library: "paused", tracking: "paused" });
	expect(await job("image")).toMatchObject({ save_due: 0, save_tries: 0, save_attempt: null });
	expect(reads).toEqual(["image"]);
	paused = false;
	now += 60_000;
	await runtime.jobs.refresh("image");
	await settle();
	expect(reads).toEqual(["image", "image"]);
	expect(await summary("image")).toMatchObject({ library: "saved" });
});

test("signed result links never reach the database, logs or summaries", async () => {
	const logged: unknown[] = [];
	const methods = ["log", "info", "warn", "error"] as const;
	const originals = methods.map((name) => console[name]);
	for (const name of methods) console[name] = (...args: unknown[]) => void logged.push(args);
	try {
		runtime = open();
		await runtime.start();
		await complete("image", "video");
		status = (id) => finished(id, null);
		await complete("image-2");
	} finally {
		for (const [index, name] of methods.entries()) console[name] = originals[index];
	}
	const rows = await installation.use((db) => db.all(sql`SELECT * FROM image_job`));
	const text = JSON.stringify([
		rows,
		await runtime.jobs.list(),
		await runtime.jobs.history(),
		logged,
	]);
	expect(text).not.toContain("signed-result-sentinel");
	expect(text).not.toContain(credential);
	for (const name of await readdir(directory))
		if (name.startsWith("studio.db"))
			expect(await Bun.file(join(directory, name)).text()).not.toContain("signed-result-sentinel");
});

test("Retry download refuses a job whose key no longer decrypts", async () => {
	status = (id) => finished(id, null);
	runtime = open();
	await runtime.start();
	await complete("image");
	expect(await summary("image")).toMatchObject({ library: "failed", retryable: true });
	await rm(join(directory, providerKeyFilename));
	expect(await summary("image")).toMatchObject({ library: "failed", retryable: false });
	expect(await runtime.autoSave.retry("image")).toBe(false);
	expect(await job("image")).toMatchObject({ save_hold: "failed" });
});

test.each([
	["exact", 2200, 942, "valid"],
	["adjacent", 2196, 942, "valid"],
	["transposed", 942, 2200, "valid"],
	["legacy", 2200, 942, "absent"],
	["malformed", 2200, 942, "malformed"],
	["job mismatch", 2200, 942, "mismatch"],
	["contract mismatch", 2200, 942, "wrong-key"],
] as const)(
	"automatic Save applies the H3 Max frame allowance for %s",
	async (label, width, height, variant) => {
		const wide = await readFile("tests/fixtures/video/h3-max-widescreen.mp4");
		const bytes = declareAvcSize(wide, width, height);
		const key = {
			provider: "poyo",
			model: "h3-max",
			route: "POST /api/generate/submit",
			operation: "text-to-video",
		};
		const allowance = "h3-max-1080p-21x9-v1";
		let contract: string | null = videoJobContract(
			variant === "wrong-key" ? { ...key, model: "h3-max-turbo" } : key,
			null,
			{ frameAllowance: allowance },
		);
		if (variant === "absent") contract = null;
		if (variant === "malformed")
			contract = JSON.stringify({ ...JSON.parse(contract ?? ""), frameAllowance: [allowance] });
		const id = "video";
		media = () => new Response(bytes);
		runtime = open();
		await runtime.start();
		await insertVideo(id, "h3-max", 15);
		const operation = variant === "mismatch" ? "reference-to-video" : key.operation;
		await installation.use((db) =>
			db.run(sql`UPDATE image_job SET contract=${contract},operation=${operation} WHERE id=${id}`),
		);
		await runtime.jobs.refresh(id);
		await settle();
		const restarted = await reopen();
		if (label === "exact") {
			const saved = await restarted.gallery.openVideo(id);
			try {
				expect(await saved?.handle.readFile()).toEqual(wide);
			} finally {
				await saved?.handle.close();
			}
		} else {
			expect(await restarted.gallery.list()).toEqual([]);
			expect(await job(id)).toMatchObject({
				save_hold: "unsupported",
				save_due: null,
				save_tries: 0,
			});
			expect(await summary(id)).toMatchObject({ library: "unsupported", retryable: false });
		}
		expect(reads).toEqual([id]);
		// The mismatched reference job has no proof for its inputs, so it stops before transfer.
		expect(transfers).toEqual(variant === "mismatch" ? [] : [id]);
		expect(posts).toBe(0);
	},
);

test("C2 stays held without an authenticated claim and cannot extend another model's Save profile", async () => {
	media = () => new Response(addC2PrefixSei(c2Hevc()));
	runtime = open();
	await runtime.start();
	await insertVideo("video-held", "seedance-2.5", 30);
	await runtime.jobs.refresh("video-held");
	await settle();
	const restarted = await reopen({ c2ColourFor: () => "bt709" });
	now += 10_000;
	await insertVideo("video-other", "h3-max", 30);
	await restarted.jobs.refresh("video-other");
	await settle();
	for (const id of ["video-held", "video-other"])
		expect(await job(id)).toMatchObject({ save_hold: "unsupported", save_tries: 0 });
	expect(await restarted.gallery.list()).toEqual([]);
	expect(transfers).toEqual(["video-held", "video-other"]);
	expect(posts).toBe(0);
});

test("C2 automatic Save reads a synthetic allowance only for the job it authorizes", async () => {
	const bytes = afterFileType(addC2PrefixSei(c2Hevc()), c2paBox(128));
	const unauthorized = "video-unclaimed";
	const valid = "video-c2";
	const malformed = "video-bad-array";
	const incomplete = "video-truncated";
	const refused = [unauthorized, malformed];
	const ids = [valid, ...refused, incomplete];
	const allowed = new Set(ids.filter((id) => id !== unauthorized));
	const fixtures = new Map([
		[malformed, addC2PrefixSei(c2Hevc(), prefixSei(15))],
		[incomplete, bytes.subarray(0, -1)],
	]);
	media = (id) => new Response(fixtures.get(id) ?? bytes);
	status = (id) =>
		Response.json({
			code: 200,
			data: {
				task_id: `${id}-task`,
				status: "finished",
				credits_amount: 456,
				files: [{ file_type: "video", file_url: signed(id) }],
			},
		});
	runtime = open({
		c2ColourFor: (job) =>
			allowed.has(job.id) &&
			job.provider === "poyo" &&
			job.model === "seedance-2.5" &&
			job.operation === "text-to-video"
				? "bt709"
				: undefined,
	});
	await runtime.start();
	for (const id of ids) {
		now += 10_000;
		await insertVideo(id, "seedance-2.5", 30);
		await runtime.jobs.refresh(id);
		await settle();
	}
	const restarted = await reopen();
	expect(await restarted.gallery.list()).toEqual([
		expect.objectContaining({ jobId: valid, codec: "hevc-main10", colour: "bt709" }),
	]);
	expect(await restarted.gallery.get(valid)).toMatchObject({
		codec: "hevc-main10",
		colour: "bt709",
		available: true,
	});
	const saved = await restarted.gallery.openVideo(valid);
	try {
		expect(await saved?.handle.readFile()).toEqual(bytes);
	} finally {
		await saved?.handle.close();
	}
	for (const id of refused) {
		expect(await job(id)).toMatchObject({ save_hold: "unsupported", save_tries: 0 });
		expect(await summary(id)).toMatchObject({ library: "unsupported", retryable: false });
		const row = await installation.use((db) =>
			db.get<{ billing: string }>(sql`SELECT billing FROM image_job WHERE id=${id}`),
		);
		expect(row?.billing).toContain('"credits":"456"');
	}
	expect(await job(incomplete)).toMatchObject({ save_hold: null, save_tries: 1 });
	expect((await leftovers()).filter((name) => name.endsWith(".part"))).toEqual([]);
	expect(transfers).toEqual(ids);
	expect(reads).toEqual(ids);
	expect(posts).toBe(0);
});

test("Gallery reopens verified HLG, ordinary AVC and legacy results without guessing their format", async () => {
	const hlg = "video-hlg";
	const fallback = "video-avc-fallback";
	const legacy = "video-legacy";
	const image = "image";
	media = (id) => new Response(id === hlg ? c2Hevc("hlg") : id === image ? referencePng : video);
	runtime = open({
		c2ColourFor: (job) => (job.id === hlg || job.id === fallback ? "hlg" : undefined),
	});
	await runtime.start();
	for (const id of [hlg, fallback, legacy, image]) {
		now += 10_000;
		if (id === image) await insert(id);
		else
			await insertVideo(id, id === legacy ? "h3-max" : "seedance-2.5", id === legacy ? null : 30);
		await runtime.jobs.refresh(id);
		await settle();
	}
	await rm(join(directory, providerKeyFilename));
	const restarted = await reopen();
	const items = await restarted.gallery.list();
	expect(items).toHaveLength(4);
	expect(items.find((entry) => entry.jobId === hlg)).toMatchObject({
		available: true,
		mime: "video/mp4",
		codec: "hevc-main10",
		colour: "hlg",
	});
	for (const id of [fallback, legacy, image]) {
		const item = await restarted.gallery.get(id);
		expect(item).toMatchObject({ available: true, mime: id === image ? "image/png" : "video/mp4" });
		expect(item).not.toHaveProperty("codec");
		expect(item).not.toHaveProperty("colour");
	}
	expect(transfers).toEqual([hlg, fallback, legacy, image]);
	expect(reads).toEqual(transfers);
	expect(posts).toBe(0);
});

test("restart during a C2 transfer removes scratch and publishes the original exactly once", async () => {
	const id = "video-c2-restart";
	const bytes = afterFileType(addC2PrefixSei(c2Hevc()), c2paBox(128));
	const c2ColourFor = (job: { id: string }) => (job.id === id ? ("bt709" as const) : undefined);
	media = () =>
		new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(bytes.subarray(0, 128));
				},
			}),
		);
	runtime = open({ c2ColourFor });
	await runtime.start();
	await insertVideo(id, "seedance-2.5", 30);
	await runtime.jobs.refresh(id);
	await until(async () => {
		const [scratch] = await leftovers();
		return scratch?.endsWith(".part") && (await readFile(join(directory, scratch))).length === 128;
	});
	await runtime.close();
	expect(await leftovers()).toEqual([]);
	expect(await job(id)).toMatchObject({ save_hold: null, save_attempt: null, save_tries: 0 });
	media = () => new Response(bytes);
	now += 5_000;
	const recovered = await reopen({ c2ColourFor });
	const items = await recovered.gallery.list();
	expect(items).toMatchObject([
		{ jobId: id, available: true, codec: "hevc-main10", colour: "bt709" },
	]);
	const files = await leftovers();
	expect(files).toEqual([expect.stringMatching(/^gallery-[0-9a-f]{64}$/)]);
	expect(await readFile(join(directory, files[0]))).toEqual(bytes);
	const restarted = await reopen();
	expect(await restarted.gallery.list()).toEqual(items);
	expect(await leftovers()).toEqual(files);
	expect(reads).toEqual([id, id]);
	expect(transfers).toEqual([id, id]);
	expect(posts).toBe(0);
});

const captureLimits = { bytes: 1024 * 1024, headersMs: 5000, stallMs: 5000, totalMs: 10000 };
const retained = (id: string) => originalStorage(installation).get(id, 1);

test.each(["ordinary DNS", "staged DNS", "transfer", "verification"])(
	"a shared marker added during %s fences ordinary publication",
	async (phase) => {
		const mark = () =>
			installation.use((db) =>
				db.run(sql`UPDATE image_job SET binding='original-shared-pair-v1:late' WHERE id='image'`),
			);
		media = async () => {
			if (phase === "transfer") await mark();
			return new Response(referencePng);
		};
		runtime = open({
			captureLimits: phase === "ordinary DNS" ? undefined : captureLimits,
			transport: {
				...transport,
				async resolve(host) {
					if (phase.endsWith("DNS")) await mark();
					return transport.resolve(host);
				},
			},
			verify: async (...args) => {
				if (phase === "verification") await mark();
				return verifyImage(...args);
			},
		});
		await runtime.start();
		await complete("image");
		expect(transfers).toEqual(phase.endsWith("DNS") ? [] : ["image"]);
		const result = await installation.use((db) =>
			db.get(sql`SELECT (SELECT classification FROM gallery_original) AS original,
				EXISTS(SELECT 1 FROM gallery_image) AS published`),
		);
		expect(result).toEqual({ original: phase === "verification" ? "pending" : null, published: 0 });
	},
);

test("single capture keeps both original revisions and verified Gallery delivery offline", async () => {
	runtime = open({ captureLimits });
	await runtime.start();
	await complete("image", "video");
	for (const id of ["image", "video"]) {
		const row = await retained(id);
		expect(row).toMatchObject({ kind: id, classification: "verified", available: 1 });
		expect(await readFile(row?.path ?? "")).toEqual(id === "image" ? referencePng : video);
		expect((await job(id))?.save_due).toBeNull();
	}
	await reopen({ captureLimits });
	expect((await galleryStorage(installation).read("image"))?.bytes).toEqual(referencePng);
	const clip = await runtime?.gallery.openVideo("video");
	try {
		expect(await clip?.handle.readFile()).toEqual(video);
	} finally {
		await clip?.handle.close();
	}
	expect(reads).toEqual(["image", "video"]);
	expect(transfers.sort()).toEqual(["image", "video"]);
	expect(posts).toBe(0);
});

test("single capture returns transfer capacity before decoding and resumes after restart without a key", async () => {
	const verification = createSlots(1);
	const release = await verification.take(new AbortController().signal);
	try {
		runtime = open({ captureLimits, verification });
		await runtime.start();
		for (const id of ["a", "b", "c"]) {
			now += 1000;
			await insert(id);
			await runtime.jobs.refresh(id);
		}
		const store = originalStorage(installation);
		await until(async () => (await store.pending()).length === 3);
		expect((await store.pending()).map((item) => item.job_id)).toEqual(["a", "b", "c"]);
		expect(await job("a")).toMatchObject({ save_attempt: null, save_due: null, save_tries: 0 });
		await runtime.gallery.remove("b");
		await runtime.close();
		runtime = undefined;
		await providerStore(installation).remove("poyo");
		await installation.use((db) => db.run(sql`UPDATE image_job SET expires_at=${now - 1}`));
		await reopen({ captureLimits });
		expect(await retained("b")).toBeNull();
		expect(await retained("a")).toMatchObject({ classification: "verified" });
		expect(await retained("c")).toMatchObject({ classification: "verified" });
		expect(reads.sort()).toEqual(["a", "b", "c"]);
		expect(transfers.sort()).toEqual(["a", "b", "c"]);
	} finally {
		release();
	}
});

test("single capture keeps a complete unsupported format and does not retry the download", async () => {
	media = () => new Response(referenceGif);
	runtime = open({ captureLimits, backoff: [0, 0] });
	await runtime.start();
	await complete("image");
	expect(await retained("image")).toMatchObject({
		classification: "unsupported",
		reason: "format",
		available: 1,
	});
	expect(await runtime.gallery.get("image")).toBeNull();
	expect(await job("image")).toEqual({
		save_due: null,
		save_attempt: null,
		save_hold: null,
		save_tries: 0,
	});
	expect(transfers).toEqual(["image"]);
});

test("single capture preserves a damaged original through bounded retries and accepts only a verified replacement", async () => {
	const broken = referencePng.subarray(0, referencePng.length - 1);
	media = () => new Response(broken);
	runtime = open({ captureLimits, backoff: [0, 0] });
	await runtime.start();
	await complete("image");
	const before = await retained("image");
	expect(before).toMatchObject({ classification: "damaged", reason: "decode" });
	expect(await readFile(before?.path ?? "")).toEqual(broken);
	expect(await job("image")).toMatchObject({ save_hold: "failed", save_tries: 3, save_due: null });
	expect(transfers).toEqual(["image", "image", "image"]);
	expect(reads).toEqual(["image"]);
	media = () => new Response(referencePng);
	now += 60000;
	expect(await runtime.autoSave.retry("image")).toBe(true);
	await settle();
	const after = await retained("image");
	expect(after).toMatchObject({ classification: "verified" });
	expect(after?.revision).not.toBe(before?.revision);
	expect((await galleryStorage(installation).read("image"))?.bytes).toEqual(referencePng);
	expect(posts).toBe(0);
});

test("single capture keeps a clip beyond the signed duration without extending playback", async () => {
	media = () => new Response(retimeClip(video, 161, 20));
	runtime = open({ captureLimits });
	await runtime.start();
	await insertVideo("video-over", "h3-max", 15);
	await runtime.jobs.refresh("video-over");
	await settle();
	expect(await retained("video-over")).toMatchObject({
		classification: "unsupported",
		reason: "duration",
	});
	expect(await runtime.gallery.openVideo("video-over")).toBeNull();
	expect(transfers).toEqual(["video-over"]);
});

async function expectDiskHold() {
	expect(
		await installation.use((db) =>
			db.get(sql`SELECT save_hold,save_outcome FROM image_job WHERE id='image'`),
		),
	).toEqual({ save_hold: "failed", save_outcome: '{"reason":"disk"}' });
}

test("a full database at capture commit stops Save without spending another try", async () => {
	runtime = open({ captureLimits });
	await runtime.start();
	await installation.use((db) =>
		db.run(sql`CREATE TRIGGER full_capture BEFORE INSERT ON gallery_original
			BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`),
	);
	await complete("image");
	await expectDiskHold();
	expect(await job("image")).toMatchObject({ save_tries: 0, save_due: null });
	expect(transfers).toEqual(["image"]);
	expect(await retained("image")).toBeNull();
});

test("a full database rolling back preview publication leaves the verified original retryable", async () => {
	runtime = open({ captureLimits });
	await runtime.start();
	await installation.use((db) =>
		db.run(sql`CREATE TRIGGER full_preview BEFORE INSERT ON gallery_image
			BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END`),
	);
	await complete("image");
	expect(await retained("image")).toMatchObject({ classification: "verified" });
	expect(await summary("image")).toMatchObject({ diskFull: true, retryPreview: true });
	await installation.use((db) => db.run(sql`DROP TRIGGER full_preview`));
	expect(await runtime.autoSave.retryPreview("image")).toBe(true);
	await settle();
	expect(await runtime.gallery.get("image")).toMatchObject({ available: true });
	expect(transfers).toEqual(["image"]);
});

test("single capture stops on disk pressure and permits an explicit retry", async () => {
	runtime = open({ captureLimits, backoff: [0, 0] });
	await runtime.start();
	const stat = disk.statfsSync(directory, { bigint: true });
	{
		using _space = spyOn(disk, "statfsSync").mockReturnValue({
			...stat,
			bsize: 1n,
			bavail: 512n * 1024n * 1024n,
		});
		await complete("image");
	}
	expect(transfers).toEqual(["image"]);
	expect(await retained("image")).toBeNull();
	await expectDiskHold();
	now += 60000;
	expect(await runtime.autoSave.retry("image")).toBe(true);
	await settle();
	expect(await retained("image")).toMatchObject({ classification: "verified" });
});

test("single capture never applies another clip's verification to the restored original", async () => {
	const over = retimeClip(video, 161, 20);
	expect(over.length).toBe(video.length);
	media = () => new Response(over);
	runtime = open({ captureLimits });
	await runtime.start();
	await insertVideo("video-swap", "h3-max", 15);
	const { open: openFile } = fs;
	let swapped = false;
	{
		using _open = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
			if (
				!swapped &&
				String(path).includes("/original-") &&
				(await originalStorage(installation).pending()).length
			) {
				swapped = true;
				const held = join(directory, "held");
				await fs.rename(path, held);
				try {
					await writeFile(path, video);
					return await openFile(path, flags, mode);
				} finally {
					await fs.rename(held, path);
				}
			}
			return openFile(path, flags, mode);
		});
		await runtime.jobs.refresh("video-swap");
		await settle();
	}
	expect(swapped).toBe(true);
	expect(await runtime.gallery.get("video-swap")).toBeNull();
	now += 60000;
	runtime.autoSave.recheck();
	await settle();
	expect(await retained("video-swap")).toMatchObject({
		classification: "unsupported",
		reason: "duration",
		available: 1,
	});
	expect(transfers).toEqual(["video-swap"]);
});

test("single capture rechecks a new inode locally even when the clip bytes match", async () => {
	runtime = open({ captureLimits });
	await runtime.start();
	const { open: openFile } = fs;
	let replaced = false;
	{
		using _open = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
			const handle = await openFile(path, flags, mode);
			if (
				!replaced &&
				String(path).includes("/original-") &&
				(await originalStorage(installation).pending()).length
			) {
				const close = handle.close.bind(handle);
				handle.close = async () => {
					await close();
					const replacement = join(directory, "replacement");
					await writeFile(replacement, video);
					await fs.rename(replacement, path);
					replaced = true;
				};
			}
			return handle;
		});
		await complete("video");
	}
	expect(replaced).toBe(true);
	expect(await runtime.gallery.get("video")).toBeNull();
	expect(await retained("video")).toMatchObject({ classification: "pending" });
	now += 60000;
	runtime.autoSave.recheck();
	await settle();
	expect(await runtime.gallery.get("video")).toMatchObject({ available: true });
	expect(transfers).toEqual(["video"]);
});

async function rolledBackPreview() {
	runtime = open({ captureLimits });
	await runtime.start();
	const db = await installation.use(async (db) => db);
	const transaction = db.transaction.bind(db);
	{
		using _commit = spyOn(db, "transaction").mockImplementation((work, options) =>
			transaction(async (tx) => {
				const result = await work(tx);
				if (await tx.get(sql`SELECT 1 FROM gallery_image WHERE job_id='video'`)) tx.rollback();
				return result;
			}, options),
		);
		await complete("video");
	}
	expect(await runtime.gallery.get("video")).toBeNull();
	expect(await retained("video")).toMatchObject({ classification: "pending" });
	expect(await leftovers()).toHaveLength(1);
	return runtime;
}

test("Remove retires an uncommitted preview link before clearing the removal record", async () => {
	const { gallery } = await rolledBackPreview();
	const [link] = await leftovers();
	const remove = fs.rm;
	{
		using _busy = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (path === join(directory, link)) throw new Error("Busy preview");
			return remove(path, options);
		});
		await expect(gallery.removeOriginals("video", "remove")).rejects.toThrow("Busy preview");
	}
	expect(await gallery.pendingRemovals(["video"])).toEqual(["video"]);
	expect(await gallery.removeOriginals("video", "retry")).toBe(true);
	expect(await gallery.pendingRemovals(["video"])).toEqual([]);
	expect(await retained("video")).toBeNull();
	expect(await leftovers()).toEqual([]);
});

test("single capture publishes on the first retry after classification rolls back a linked preview", async () => {
	const { autoSave, gallery } = await rolledBackPreview();
	now += 60000;
	autoSave.recheck();
	await settle();
	expect(await retained("video")).toMatchObject({ classification: "verified" });
	expect(await gallery.get("video")).toMatchObject({ available: true });
	expect(transfers).toEqual(["video"]);
});

test("a changed capture cannot become a trusted Gallery video during publication", async () => {
	runtime = open({ captureLimits });
	await runtime.start();
	const link = fs.link;
	using _link = spyOn(fs, "link").mockImplementation(async (existing, path) => {
		if (String(path).includes("/gallery-")) {
			const replacement = join(directory, "replacement");
			await writeFile(replacement, Buffer.alloc(video.length));
			await fs.rename(replacement, existing);
		}
		await link(existing, path);
	});
	await complete("video");
	expect(await runtime.gallery.get("video")).toBeNull();
	expect(await leftovers()).toEqual([]);
});

test("single capture can classify another job while a local publication awaits retry", async () => {
	const verification = createSlots(1);
	const release = await verification.take(new AbortController().signal);
	try {
		runtime = open({ captureLimits, verification });
		await runtime.start();
		// The first preview link fails to sync. Queue A for verification before B can overtake it.
		using queued = spyOn(verification, "run");
		await insert("a");
		await runtime.jobs.refresh("a");
		await until(() => queued.mock.calls.length === 1);
		await insert("b");
		await runtime.jobs.refresh("b");
		const store = originalStorage(installation);
		await until(async () => (await store.pending()).length === 2);
		{
			const { link, open } = fs;
			let linked = false,
				failed = false;
			using _link = spyOn(fs, "link").mockImplementation(async (existing, path) => {
				await link(existing, path);
				if (String(path).includes("/gallery-")) linked = true;
			});
			using _open = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
				if (linked && !failed && path === directory) {
					failed = true;
					throw new Error("Cannot sync the preview directory");
				}
				return open(path, flags, mode);
			});
			release();
			await settle();
			expect(failed).toBe(true);
			expect(await retained("a")).toMatchObject({ classification: "pending" });
			expect(await retained("b")).toMatchObject({ classification: "verified" });
			expect(await leftovers()).toHaveLength(1);
		}
		now += 60000;
		runtime.autoSave.recheck();
		await settle();
		expect(await retained("a")).toMatchObject({ classification: "verified" });
		expect(transfers.sort()).toEqual(["a", "b"]);
	} finally {
		release();
	}
});

test("single capture aborts a stalled transfer after Remove without publishing any revision", async () => {
	let cancelled = false;
	media = () =>
		new Response(
			new ReadableStream<Uint8Array>({
				start(c) {
					c.enqueue(referencePng);
				},
				cancel() {
					cancelled = true;
				},
			}),
		);
	runtime = open({ captureLimits: { ...captureLimits, stallMs: 1500 } });
	await runtime.start();
	await insert("image");
	await runtime.jobs.refresh("image");
	await until(async () => (await readdir(directory)).some((name) => name.startsWith("capture-")));
	await createGallery(installation, { onRemovalCommitted: runtime.autoSave.discard }).remove(
		"image",
	);
	await until(() => cancelled, 600);
	await settle();
	expect(await retained("image")).toBeNull();
	expect(await job("image")).toMatchObject({ save_hold: "removed", save_tries: 0 });
	expect(await leftovers()).toEqual([]);
});

test("single capture rechecks the credential before committing bytes downloaded under the old key", async () => {
	const source = Promise.withResolvers<Response>();
	media = () => source.promise;
	runtime = open({ captureLimits });
	await runtime.start();
	await insert("image");
	await runtime.jobs.refresh("image");
	await until(() => transfers.length === 1);
	await providerStore(installation).save("poyo", "replacement", now, true, 1);
	source.resolve(new Response(referencePng));
	await settle();
	expect(await retained("image")).toBeNull();
	expect(await runtime.gallery.get("image")).toBeNull();
	expect(await job("image")).toMatchObject({ save_attempt: null, save_tries: 0 });
	expect(
		(await readdir(directory)).filter(
			(name) => name.startsWith("original-") || name.startsWith("capture-"),
		),
	).toEqual([]);
});

test("single capture holds a failed partial cleanup before the next image attempt", async () => {
	media = () =>
		new Response(referencePng, { headers: { "content-length": String(referencePng.length + 1) } });
	runtime = open({ captureLimits, backoff: [30_000, 120_000] });
	await runtime.start();
	const unlink = fs.rm;
	{
		using _remove = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (String(path).endsWith(".part")) throw new Error("busy");
			return unlink(path, options);
		});
		await complete("image");
		expect(transfers).toEqual(["image"]);
		expect(
			await installation.use((db) =>
				db.get(sql`SELECT bytes FROM gallery_staging WHERE job_id='image'`),
			),
		).toEqual({ bytes: captureLimits.bytes });
	}
	media = () => new Response(referencePng);
	now += 15_000;
	runtime.autoSave.recheck();
	await settle();
	expect(await job("image")).toMatchObject({ save_tries: 1, save_due: now + 15_000 });
	expect(transfers).toEqual(["image"]);
	now += 15_000;
	runtime.autoSave.recheck();
	await settle();
	expect(transfers).toEqual(["image", "image"]);
	expect(await retained("image")).toMatchObject({ classification: "verified" });
	expect((await readdir(directory)).some((name) => name.endsWith(".part"))).toBe(false);
});

test.each(["immediate", "partial", "clean", "close", "removed"])(
	"a quota failure retries only the local disk hold (%s)",
	async (scenario) => {
		let writes = 0;
		const partial = scenario === "partial" || scenario === "immediate";
		const failures = scenario === "immediate" ? 0 : scenario === "clean" ? 2 : 1;
		failSaveOutcome(() => ++writes <= failures);
		runtime = open({ captureLimits, backoff: [0, 0] });
		await runtime.start();
		const probe = await fs.open(directory, "r");
		const proto = Object.getPrototypeOf(probe) as typeof probe;
		await probe.close();
		const unlink = fs.rm;
		{
			using _write = spyOn(proto, "writeFile").mockRejectedValueOnce(
				Object.assign(new Error("quota"), { code: "EDQUOT" }),
			);
			using _remove = spyOn(fs, "rm").mockImplementation(async (path, options) => {
				if (partial && String(path).endsWith(".part")) throw new Error("busy");
				return unlink(path, options);
			});
			await complete("image");
			expect(runtimeEntry(installation).pendingDisk > 0n).toBe(partial);
			if (scenario === "immediate") await expectDiskHold();
		}
		if (scenario === "clean") {
			for (const elapsed of [15_000, 30_000, 45_000]) {
				now = start + elapsed;
				runtime.autoSave.recheck();
				await settle();
				expect(writes).toBe(elapsed < 30_000 ? 1 : 2);
				expect((await job("image"))?.save_attempt).toBeString();
			}
		}
		if (scenario === "removed") {
			await createGallery(installation, { onRemovalCommitted: runtime.autoSave.discard }).remove(
				"image",
			);
		}
		if (scenario === "close") await reopen({ captureLimits });
		else {
			now += 30_000;
			runtime.autoSave.recheck();
			await settle();
		}
		expect(runtimeEntry(installation).pendingDisk).toBe(0n);
		expect(transfers).toEqual(["image"]);
		expect(reads).toEqual(["image"]);
		if (scenario === "removed")
			expect(await job("image")).toMatchObject({ save_hold: "removed", save_tries: 0 });
		else await expectDiskHold();
		expect(writes).toBe(failures + 1);
	},
);

test.each(["pending", "removed"])(
	"a later quota error during cleanup respects a %s Save",
	async (state) => {
		media = () =>
			new Response(referencePng, {
				headers: { "content-length": String(referencePng.length + 1) },
			});
		runtime = open({ captureLimits });
		await runtime.start();
		const unlink = fs.rm;
		{
			let failure = new Error("busy");
			using _remove = spyOn(fs, "rm").mockImplementation(async (path, options) => {
				if (String(path).endsWith(".part")) throw failure;
				return unlink(path, options);
			});
			await complete("image");
			expect(runtimeEntry(installation).pendingDisk).toBe(1n);
			if (state === "removed") {
				await createGallery(installation, { onRemovalCommitted: runtime.autoSave.discard }).remove(
					"image",
				);
				await settle();
			}
			failure = Object.assign(new Error("quota"), { code: "EDQUOT" });
			runtime.autoSave.recheck();
			await settle();
			if (state === "pending") await expectDiskHold();
			failure = new Error("busy again");
			runtime.autoSave.recheck();
			await settle();
			expect(runtimeEntry(installation).pendingDisk).toBe(1n);
		}
		media = () => new Response(referencePng);
		now += 60_000;
		runtime.autoSave.recheck();
		await settle();
		expect(runtimeEntry(installation).pendingDisk).toBe(0n);
		expect(transfers).toEqual(["image"]);
		if (state === "removed") {
			expect(await job("image")).toMatchObject({ save_hold: "removed", save_tries: 0 });
			return;
		}
		await expectDiskHold();
		await reopen({ captureLimits });
		expect(reads).toEqual(["image"]);
		expect(transfers).toEqual(["image"]);
		expect(await runtime.autoSave.retry("image")).toBe(true);
		await settle();
		expect(transfers).toEqual(["image", "image"]);
		expect(await retained("image")).toMatchObject({ classification: "verified" });
	},
);

test("single capture and export charge the same pending original exactly once", async () => {
	runtime = open({ captureLimits });
	await runtime.start();
	await complete("first");
	let body!: ReadableStreamDefaultController<Uint8Array>;
	media = () =>
		new Response(
			new ReadableStream<Uint8Array>({
				start(controller) {
					body = controller;
				},
			}),
			{ headers: { "content-length": String(referencePng.length) } },
		);
	const stat = disk.statfsSync(directory, { bigint: true });
	const bytes = BigInt(referencePng.length);
	const exact = { ...stat, bsize: 1n, bavail: 512n * 1024n * 1024n + 2n * bytes };
	using available = spyOn(disk, "statfsSync").mockReturnValue(exact);
	await insert("second");
	await runtime.jobs.refresh("second");
	await until(() => runtimeEntry(installation).pendingDisk === bytes);
	const signal = new AbortController().signal;
	try {
		available.mockReturnValueOnce({ ...exact, bavail: exact.bavail - 1n });
		await expect(runtime.gallery.exportOriginal("first", signal)).rejects.toThrow("scratch full");
		const path = await runtime.gallery.exportOriginal("first", signal);
		expect(await readFile(path?.path ?? "")).toEqual(referencePng);
	} finally {
		body.enqueue(referencePng);
		body.close();
	}
	await settle();
	expect(await retained("second")).toMatchObject({ classification: "verified" });
	expect(runtimeEntry(installation).pendingDisk).toBe(0n);
});

test("single capture keeps streamed video above the preview cap without decoding or retrying", async () => {
	const bytes = 64 * 1024 * 1024 + 1;
	const block = Buffer.alloc(1024 * 1024);
	video.copy(block);
	let sent = 0;
	media = () =>
		new Response(
			new ReadableStream<Uint8Array>({
				pull(c) {
					if (sent === bytes) return c.close();
					const chunk = block.subarray(0, bytes - sent);
					c.enqueue(chunk);
					sent += chunk.length;
				},
			}),
			{ headers: { "content-type": "video/mp4" } },
		);
	runtime = open({ captureLimits: { ...captureLimits, bytes } });
	await runtime.start();
	await complete("video");
	expect(await retained("video")).toMatchObject({
		available: 1,
		size: bytes,
		classification: "unsupported",
		reason: "size",
	});
	expect(await runtime.gallery.openVideo("video")).toBeNull();
	expect(transfers).toEqual(["video"]);
	expect(await job("video")).toMatchObject({ save_hold: null, save_due: null });
});

test("a discarded unsupported replacement keeps the damaged primary's remaining tries", async () => {
	const broken = referencePng.subarray(0, referencePng.length - 1);
	media = () => new Response(transfers.length === 1 ? broken : referenceGif);
	runtime = open({ captureLimits, backoff: [0, 0] });
	await runtime.start();
	await complete("image");
	expect(await job("image")).toMatchObject({ save_tries: 3, save_hold: "failed", save_due: null });
	expect(transfers).toEqual(["image", "image", "image"]);
	const primary = await retained("image");
	expect(primary).toMatchObject({ classification: "damaged", reason: "decode" });
	expect(await readFile(primary?.path ?? "")).toEqual(broken);
	expect(await originalStorage(installation).pending()).toEqual([]);
});

test.each(["image", "video", "restart", "missing", "corrupt"])(
	"Download again repairs a missing Gallery link locally only with an intact original (%s)",
	async (mode) => {
		const id = mode === "video" ? "video" : "image";
		const local = mode !== "missing" && mode !== "corrupt";
		const verification = createSlots(1);
		runtime = open({ captureLimits, verification, backoff: [0, 0] });
		await runtime.start();
		await complete(id);
		const before = await retained(id);
		if (!before) throw new Error("Missing original");
		const [file] = await leftovers();
		await rm(join(directory, file));
		if (mode === "missing") await rm(before.path);
		if (mode === "corrupt") await writeFile(before.path, Buffer.alloc(before.size));
		expect(await runtime.gallery.get(id)).toMatchObject({ available: false });
		expect(await summary(id)).toMatchObject({ library: "unavailable", retryable: true });
		now += 60000;
		if (local)
			media = () =>
				new Response(null, { headers: { "content-length": String(captureLimits.bytes + 1) } });
		const release = mode === "restart" && (await verification.take(new AbortController().signal));
		try {
			expect(await runtime.autoSave.retry(id)).toBe(true);
			if (release) {
				await providerStore(installation).remove("poyo");
				await installation.use((db) => db.run(sql`UPDATE image_job SET expires_at=${now - 1}`));
				await reopen({ captureLimits });
			}
		} finally {
			if (release) release();
		}
		await settle();
		expect(await runtime.gallery.get(id)).toMatchObject({ available: true });
		expect(await summary(id)).toMatchObject({ library: "saved" });
		expect(await job(id)).toMatchObject({ save_hold: null, save_due: null, save_tries: 0 });
		expect(await readFile(join(directory, file))).toEqual(id === "video" ? video : referencePng);
		const after = await retained(id);
		expect(after).toMatchObject({ classification: "verified", available: 1 });
		expect(after?.revision === before.revision).toBe(local);
		expect(reads).toEqual(local ? [id] : [id, id]);
		expect(transfers).toEqual(reads);
		expect(posts).toBe(0);
	},
);

async function previewQuota(id: string, code = "ENOSPC") {
	runtime = open({ captureLimits, backoff: [0, 0] });
	await runtime.start();
	const link = fs.link;
	let attempts = 0;
	using _link = spyOn(fs, "link").mockImplementation(async (source, path) => {
		if (String(path).includes("/gallery-")) {
			attempts++;
			throw Object.assign(new Error("quota"), { code });
		}
		return link(source, path);
	});
	await complete(id);
	now += 60000;
	runtime.autoSave.recheck();
	await settle();
	expect(attempts).toBe(1);
	expect(await job(id)).toMatchObject({
		save_hold: "failed",
		save_tries: 0,
		save_due: null,
		save_attempt: null,
	});
	const current = await installation.use((db) =>
		db.get<{ save_outcome: string }>(sql`SELECT save_outcome FROM image_job WHERE id=${id}`),
	);
	expect(JSON.parse(current?.save_outcome ?? "null")).toEqual({ reason: "disk", preview: true });
	expect(await summary(id)).toMatchObject({ diskFull: true, retryPreview: true, retryable: false });
	expect(await runtime.jobs.needsCredential("poyo")).toBe(false);
	expect(await runtime.gallery.get(id)).toBeNull();
	const row = await retained(id);
	expect(row).toMatchObject({ available: 1, classification: "verified" });
	expect(await runtime.autoSave.retry(id)).toBe(false);
	return row;
}

test.each(["image", "video"])(
	"single preview quota keeps a verified %s available for local retry after key loss",
	async (id) => {
		const before = await previewQuota(id, id === "image" ? "ENOSPC" : "EDQUOT");
		await providerStore(installation).remove("poyo");
		const resumed = await reopen({ captureLimits });
		expect(await resumed.autoSave.retryPreview(id)).toBe(true);
		expect(await resumed.autoSave.retryPreview(id)).toBe(false);
		await settle();
		expect(await resumed.gallery.get(id)).toMatchObject({ available: true });
		expect((await retained(id))?.revision).toBe(before?.revision);
		expect(await job(id)).toMatchObject({ save_hold: null, save_due: null, save_tries: 0 });
		expect(reads).toEqual([id]);
		expect(transfers).toEqual([id]);
	},
);

test.each(["missing", "removed", "lost during retry"])(
	"single preview retry cannot restore a lost original (%s)",
	async (state) => {
		const before = await previewQuota("image");
		if (state === "removed") await runtime?.gallery.remove("image");
		else {
			await rm(before?.path ?? "");
			if (state === "lost during retry") {
				expect(await runtime?.autoSave.retryPreview("image")).toBe(true);
				await settle();
				expect(transfers).toEqual(["image"]);
			}
			expect((await retained("image"))?.available).toBe(0);
		}
		expect(await runtime?.autoSave.retryPreview("image")).toBe(false);
		const row = await installation.use((db) =>
			db.get(sql`SELECT save_hold, save_outcome FROM image_job WHERE id='image'`),
		);
		expect(row).toEqual({
			save_hold: state === "removed" ? "removed" : "failed",
			save_outcome: null,
		});
		expect(await runtime?.autoSave.retry("image")).toBe(true);
		await settle();
		expect(transfers).toEqual(["image", "image"]);
	},
);

test("single preview retry keeps the verified replacement after a key change", async () => {
	media = () => new Response(transfers.length === 1 ? referencePng.subarray(0, -1) : referencePng);
	const primary = await previewQuota("image");
	expect(await readFile(primary?.path ?? "")).toEqual(referencePng);
	await providerStore(installation).save("poyo", "replacement-key", now, true, 1);
	expect(await runtime?.autoSave.retryPreview("image")).toBe(true);
	await settle();
	expect((await retained("image"))?.revision).toBe(primary?.revision);
	expect((await galleryStorage(installation).read("image"))?.bytes).toEqual(referencePng);
	expect(reads).toEqual(["image"]);
	expect(transfers).toEqual(["image", "image"]);
});

test.each(["shutdown", "remove"])(
	"single preview retry stays local through %s during verification",
	async (action) => {
		await previewQuota("image");
		const verification = createSlots(1);
		const release = await verification.take(new AbortController().signal);
		try {
			const waiting = await reopen({ captureLimits, verification });
			expect(await waiting.autoSave.retryPreview("image")).toBe(true);
			await until(async () => (await originalStorage(installation).pending()).length === 1);
			if (action === "remove") {
				await createGallery(installation, { onRemovalCommitted: waiting.autoSave.discard }).remove(
					"image",
				);
				release();
				await settle();
				expect(await waiting.gallery.get("image")).toBeNull();
				expect(await retained("image")).toBeNull();
				expect(await job("image")).toMatchObject({ save_hold: "removed" });
			} else {
				const resumed = await reopen({ captureLimits });
				expect(await waiting.autoSave.retryPreview("image")).toBe(false);
				expect(await resumed.gallery.get("image")).toMatchObject({ available: true });
			}
			expect(reads).toEqual(["image"]);
			expect(transfers).toEqual(["image"]);
		} finally {
			release();
		}
	},
);

const exportBytes = BigInt(videoByteLimit + referencePng.length);

function exportSource() {
	if (!runtime) throw new Error("Missing runtime");
	return runtime.gallery.exportOriginal("source", new AbortController().signal);
}

test("a late image waits one byte short, then saves during export when a scratch claim releases", async () => {
	runtime = open();
	await runtime.start();
	await complete("source");
	const entry = runtimeEntry(installation);
	const pool = createScratchPool(installation);
	await pool.reclaim();
	const av = await pool.streamed();
	const image = await pool.scope("image");
	const exact = freeSpaceFloor + exportBytes + BigInt(standardProfile.bytes) + 9n;
	using _space = spyOn(disk, "statfsSync").mockReturnValue({
		...disk.statfsSync(directory, { bigint: true }),
		bsize: 1n,
		bavail: exact,
	});
	const streamed = av.reserve(1);
	const buffered = image.reserve(2);
	using physical = reserveDisk(installation, directory, 7);
	try {
		await pausedExport(exportSource, async () => {
			await complete("late");
			expect(transfers).toEqual(["source"]);
			expect(await job("late")).toMatchObject({ save_attempt: null, save_tries: 0, save_due: now });
			expect(entry.pendingDisk).toBe(exportBytes + 10n);
			media = () => {
				expect(entry.pendingDisk).toBe(exact - freeSpaceFloor);
				return new Response(referencePng);
			};
			streamed.release();
			await runtime?.autoSave.idle();
			expect((await summary("late"))?.library).toBe("saved");
			expect(entry.pendingDisk).toBe(exportBytes + 9n);
		});
	} finally {
		streamed.release();
		buffered.release();
		physical.release();
	}
	expect(entry.pendingDisk).toBe(0n);
	expect(posts).toBe(0);
});

test("removing a committed upload wakes a waiting Save during export", async () => {
	runtime = open();
	await runtime.start();
	await complete("source");
	const pool = createScratchPool(installation);
	await pool.reclaim();
	const scope = await pool.streamed();
	const stage = scope.reserve(1);
	const file = join(scope.directory, "staged");
	await writeFile(file, "x");
	stage.commit(1);
	const exact = {
		...disk.statfsSync(directory, { bigint: true }),
		bsize: 1n,
		bavail: freeSpaceFloor + exportBytes + BigInt(standardProfile.bytes),
	};
	using space = spyOn(disk, "statfsSync").mockReturnValue({ ...exact, bavail: exact.bavail - 1n });
	await pausedExport(exportSource, async () => {
		await complete("late");
		expect(await job("late")).toMatchObject({ save_attempt: null, save_tries: 0 });
		await rm(file);
		space.mockReturnValue(exact);
		stage.release();
		await runtime?.autoSave.idle();
		expect((await summary("late"))?.library).toBe("saved");
	});
});

test("back-to-back videos recheck the one allowance during export and resume on release", async () => {
	runtime = open();
	await runtime.start();
	await complete("source");
	const exact = {
		...disk.statfsSync(directory, { bigint: true }),
		bsize: 1n,
		bavail: freeSpaceFloor + exportBytes,
	};
	using space = spyOn(disk, "statfsSync").mockReturnValue(exact);
	await pausedExport(exportSource, async () => {
		await complete("video-one");
		expect((await summary("video-one"))?.library).toBe("saved");
		space.mockReturnValue({ ...exact, bavail: exact.bavail - BigInt(video.length) });
		now += 60_000;
		await complete("video-two");
		expect(await job("video-two")).toMatchObject({
			save_attempt: null,
			save_tries: 0,
			save_due: now,
		});
		expect(transfers).toEqual(["source", "video-one"]);
		expect(runtimeEntry(installation).pendingDisk).toBe(exportBytes);
	});
	await runtime.autoSave.idle();
	expect((await summary("video-two"))?.library).toBe("saved");
	expect(transfers).toEqual(["source", "video-one", "video-two"]);
	expect(reads).toEqual(transfers);
	expect(posts).toBe(0);
	expect(runtimeEntry(installation).pendingDisk).toBe(0n);
});

test("Remove leaves a running writer charged until it settles and releases room for the oldest waiter", async () => {
	runtime = open();
	await runtime.start();
	await complete("source");
	const entry = runtimeEntry(installation);
	const held = Promise.withResolvers<Response>();
	media = (id) => (id === "running" ? held.promise : new Response(referencePng));
	const exact = freeSpaceFloor + exportBytes + BigInt(standardProfile.bytes);
	using _space = spyOn(disk, "statfsSync").mockReturnValue({
		...disk.statfsSync(directory, { bigint: true }),
		bsize: 1n,
		bavail: exact,
	});
	await insert("running");
	await runtime.jobs.refresh("running");
	await until(() => transfers.includes("running"));
	try {
		await pausedExport(exportSource, async () => {
			expect(entry.pendingDisk).toBe(exact - freeSpaceFloor);
			await runtime?.gallery.remove("running");
			expect(entry.pendingDisk).toBe(exact - freeSpaceFloor);
			now += 60_000;
			await insert("waiting");
			await runtime?.jobs.refresh("waiting");
			await until(() => !!entry.onDiskRelease);
			expect(transfers).toEqual(["source", "running"]);
			held.resolve(new Response(referencePng));
			await runtime?.autoSave.idle();
			expect(await job("running")).toMatchObject({ save_hold: "removed", save_tries: 0 });
			expect((await summary("waiting"))?.library).toBe("saved");
			expect(entry.pendingDisk).toBe(exportBytes);
		});
	} finally {
		held.resolve(new Response(referencePng));
	}
	expect(entry.pendingDisk).toBe(0n);
});

test("a queued second export lets a blocked Save claim first without waiting for its transfer", async () => {
	runtime = open();
	await runtime.start();
	await complete("source");
	using _space = spyOn(disk, "statfsSync").mockReturnValue({
		...disk.statfsSync(directory, { bigint: true }),
		bsize: 1n,
		bavail: freeSpaceFloor + exportBytes,
	});
	const held = Promise.withResolvers<Response>();
	media = () => held.promise;
	let second: Promise<unknown> | undefined;
	try {
		await pausedExport(exportSource, async () => {
			await complete("waiting");
			expect(transfers).toEqual(["source"]);
			second = exportSource().catch((error) => error);
		});
		expect(await second).toBeInstanceOf(ScratchFull);
		await until(() => transfers.includes("waiting"));
		expect(runtimeEntry(installation).pendingDisk).toBe(0n);
	} finally {
		held.resolve(new Response(referencePng));
	}
	await runtime.autoSave.idle();
	expect((await summary("waiting"))?.library).toBe("saved");
});

test("a rolled-back legacy claim releases its export allowance and keeps the original retry", async () => {
	runtime = open();
	await runtime.start();
	await complete("source");
	const entry = runtimeEntry(installation);
	using _space = spyOn(disk, "statfsSync").mockReturnValue({
		...disk.statfsSync(directory, { bigint: true }),
		bsize: 1n,
		bavail: freeSpaceFloor + exportBytes + BigInt(standardProfile.bytes),
	});
	await pausedExport(exportSource, async () => {
		await insert("retry", "completed");
		await installation.use(async (db) => {
			await db.run(sql`UPDATE image_job SET save_due=${now},save_tries=1 WHERE id='retry'`);
			await db.run(sql`CREATE TRIGGER refuse_charge BEFORE UPDATE OF attempt ON gallery_staging
				WHEN NEW.attempt IS NOT NULL BEGIN SELECT RAISE(ABORT,'fixture refusal'); END`);
		});
		runtime?.autoSave.deliver("retry", { url: signed("retry"), fallback: null });
		await runtime?.autoSave.idle();
		expect(await job("retry")).toMatchObject({ save_tries: 1, save_due: now, save_attempt: null });
		expect(transfers).toEqual(["source"]);
		expect(entry.pendingDisk).toBe(exportBytes);
		await installation.use((db) => db.run(sql`DROP TRIGGER refuse_charge`));
		runtime?.autoSave.recheck();
		await runtime?.autoSave.idle();
		expect(transfers).toEqual(["source", "retry"]);
		expect((await summary("retry"))?.library).toBe("saved");
		expect(entry.pendingDisk).toBe(exportBytes);
	});
	expect(entry.pendingDisk).toBe(0n);
});
