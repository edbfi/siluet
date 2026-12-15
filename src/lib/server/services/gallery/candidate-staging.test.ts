import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import { readFile, rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { klingSetKey } from "../../../shared/gallery/kling-image-set";
import { galleryStagingStore } from "../../db/gallery-staging";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { freeSpaceFloor } from "../media-staging/disk-space";
import { imageJobContract } from "../queue/contract";
import { videoByteLimit } from "../video-media/limits";
import * as video from "../video-media/verify-video";
import { createAutoSave } from "./auto-save";
import { createGallery } from "./gallery";
import { memberPath } from "./image-set";
import { originalStorage } from "./original-storage";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";

let installation: RuntimeInstallation;
let worker: ReturnType<typeof createAutoSave>;
let time: number;
const broken = referencePng.subarray(0, -1);
const transfers: string[] = [];

function open(
	body: Buffer<ArrayBuffer>,
	verification = createSlots(1),
	scanned?: () => void,
	{ stagingBytes = 100, bytes = 100 } = {},
) {
	return createAutoSave(installation, {
		now: () => time,
		verification,
		stagingBytes,
		captureLimits: { bytes, headersMs: 5000, stallMs: 5000, totalMs: 10000 },
		readability: async () => () => {
			scanned?.();
			return true;
		},
		readForSave: async (id) => ({
			kind: "delivered",
			delivery:
				id === "set"
					? { set: [1, 2].map((n) => ({ url: `https://cdn.example.net/${n}` })) }
					: { url: `https://cdn.example.net/${id}`, fallback: null },
		}),
		transport: {
			resolve: async () => "93.184.216.34",
			request: async (target) => {
				transfers.push(target.pathname);
				return new Response(body);
			},
		},
	});
}

beforeEach(async () => {
	time = 1_800_000_000_000;
	installation = await openRuntimeInstallation(await createOwnerDirectory());
	await providerStore(installation).save("poyo", "fixture-key", time, true, 0);
	transfers.length = 0;
});

async function damagedSingles() {
	for (const id of ["a", "b"])
		await installation.use((db) =>
			db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,created_at,save_due,submission_recorded_at,task_id)
				VALUES (${id},${id},'poyo',1,'{}','completed','seedream-5.5',${time},${time},${time},${id})`),
		);
	worker = open(broken);
	worker.start();
	await worker.idle();
	await worker.close();
	transfers.length = 0;
	time += 30000;
}

afterEach(async () => {
	await worker?.close();
	await installation.close();
	await rm(installation.directory, { recursive: true, force: true });
});

async function restart() {
	await worker.close();
	await installation.close();
	installation = await openRuntimeInstallation(installation.directory);
	await createGallery(installation).recover();
	await saveIntentStore(installation).recoverCrashed(time);
}

const charges = () => galleryStagingStore(installation).charged();

test("a private replacement waiting for verification keeps its staging charge across restart", async () => {
	await damagedSingles();
	for (const restarted of [false, true]) {
		if (restarted) {
			await restart();
			// Before Save starts, only the copy and legacy video need new space.
			const prior = await originalStorage(installation).get("a", 1);
			if (!prior) throw new Error("Missing primary");
			using _space = spyOn(disk, "statfsSync").mockReturnValue({
				...disk.statfsSync(installation.directory, { bigint: true }),
				bsize: 1n,
				bavail: freeSpaceFloor + BigInt(videoByteLimit + prior.size),
			});
			const exported = await createGallery(installation).exportOriginal(
				"a",
				new AbortController().signal,
				{ position: 1, revision: prior.revision },
			);
			expect(await readFile(exported?.path ?? "")).toEqual(broken);
		}
		const verification = createSlots(1);
		const release = await verification.take(new AbortController().signal);
		try {
			const originals = originalStorage(installation);
			const scanned = Promise.withResolvers<void>();
			// Admission checks readability after reconciling the previous transfer.
			using checking = spyOn(verification, "run");
			worker = open(Buffer.alloc(98), verification, () => {
				if (checking.mock.calls.length) scanned.resolve();
			});
			worker.start();
			await scanned.promise;
			expect(await charges()).toMatchObject([{ job_id: "a", bytes: 100 }]);
			expect(await originals.pending()).toMatchObject([{ job_id: "a", size: 98, candidate: 1 }]);
			expect(await readFile((await originals.get("a", 1))?.path ?? "")).toEqual(broken);
			expect(transfers).toEqual(["/a"]);
			if (!restarted) {
				await worker.close();
				expect(await charges()).toMatchObject([{ job_id: "a", bytes: 100 }]);
			}
		} finally {
			release();
		}
	}
	await worker.idle();
	expect(transfers).toEqual(["/a", "/b"]);
	expect(await charges()).toEqual([]);
});

test.each(["rejected", "promoted"])(
	"a %s replacement keeps its charge until retirement succeeds",
	async (outcome) => {
		await damagedSingles();
		const remove = fs.rm;
		const originals = originalStorage(installation);
		const original = await originals.get("a", 1);
		const promoted = outcome === "promoted";
		{
			using _remove = spyOn(fs, "rm").mockImplementation(async (path, options) => {
				if (String(path).includes("/original-")) throw new Error("busy");
				return remove(path, options);
			});
			worker = open(promoted ? referencePng : Buffer.alloc(98));
			worker.start();
			await worker.idle();
			expect(await charges()).toMatchObject([{ job_id: "a", bytes: 100 }]);
			expect(transfers).toEqual(["/a"]);
			expect((await originals.get("a", 1))?.classification).toBe(promoted ? "verified" : "damaged");
			expect(await readFile(original?.path ?? "")).toEqual(broken);
		}
		time += 30000;
		worker.recheck();
		await worker.idle();
		expect(transfers).toEqual(["/a", "/b"]);
		expect(await charges()).toEqual([]);
		expect(await Bun.file(original?.path ?? "").exists()).toBe(!promoted);
	},
);

async function insertSet() {
	const contract = imageJobContract(klingSetKey, null, undefined, undefined, 2);
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job
			(id,binding,provider,revision,quote,state,model,operation,created_at,save_due,contract,
				task_id,submission_recorded_at)
			VALUES ('set','set','poyo',1,'{}','completed',${klingSetKey.model},${klingSetKey.operation},
				${time},${time},${contract},'task',${time})`),
	);
}

test("Retry missing stays visible through local verification and restart until publication", async () => {
	await insertSet();
	const verification = createSlots(1);
	worker = open(referencePng, verification);
	worker.deliver("set", { set: [{ url: "https://cdn.example.net/1" }, { url: null }] });
	worker.start();
	await worker.idle();
	expect(transfers).toEqual(["/1"]);
	const release = await verification.take(new AbortController().signal);
	try {
		using checking = spyOn(verification, "run");
		expect(await worker.retryMissing("set")).toBe(true);
		while (!checking.mock.calls.length) await Bun.sleep(1);
		expect(await worker.missingRetries()).toEqual(new Set(["set"]));
		await restart();
		worker = open(referencePng);
		expect(await worker.missingRetries()).toEqual(new Set(["set"]));
	} finally {
		release();
	}
	worker.start();
	await worker.idle();
	expect(await worker.missingRetries()).toEqual(new Set());
	expect((await createGallery(installation).get("set"))?.set?.saved).toBe(2);
	expect(transfers).toEqual(["/1", "/2"]);
});

test("stale Download again cannot interrupt local verification of a set replacement", async () => {
	await insertSet();
	const verification = createSlots(1);
	worker = open(referencePng, verification);
	worker.start();
	await worker.idle();

	const storage = galleryStorage(installation);
	const header = await storage.setHeader("set");
	const file = await originalStorage(installation).get("set", 1);
	if (!header || !file) throw new Error("Missing the first capture.");
	await rm(file.path);
	await rm(
		memberPath(installation.directory, "set", { writingAttempt: header.setAttempt, position: 1 }),
	);
	expect(await storage.read("set", undefined, 1)).toBeNull();

	const release = await verification.take(new AbortController().signal);
	try {
		using checking = spyOn(verification, "run");
		expect(await worker.retry("set")).toBe(true);
		while (!checking.mock.calls.length) await Bun.sleep(1);
		expect(await worker.retry("set")).toBe(false);
	} finally {
		release();
	}
	await worker.idle();
	expect((await createGallery(installation).get("set"))?.set?.saved).toBe(2);
	expect(await charges()).toEqual([]);
	expect(transfers).toEqual(["/1", "/2", "/1"]);
});

test("serial first captures share one allowance but pending set replacements each need space", async () => {
	await insertSet();
	worker = open(broken);
	worker.start();
	await worker.idle();
	await worker.close();
	expect(transfers).toEqual(["/1", "/2"]);
	time += 30000;
	const verification = createSlots(1);
	const release = await verification.take(new AbortController().signal);
	try {
		const originals = originalStorage(installation);
		worker = open(Buffer.alloc(98), verification, undefined, { stagingBytes: 200 });
		worker.start();
		while ((await originals.pending()).length < 2) await Bun.sleep(1);
		expect(await worker.missingRetries()).toEqual(new Set());
		await worker.close();
		expect(await originals.pending()).toMatchObject([
			{ position: 1, candidate: 1, size: 98 },
			{ position: 2, candidate: 1, size: 98 },
		]);
		expect(await charges()).toMatchObject([{ job_id: "set", bytes: 200 }]);
	} finally {
		release();
	}
});

test("video replacements share one durable staging allowance through classification and restart", async () => {
	const clip = h264Aac();
	const bytes = clip.byteLength;
	const openVideo = (body = clip) =>
		open(body, undefined, undefined, { bytes, stagingBytes: bytes });
	for (const id of ["a", "b", "c"])
		await installation.use((db) =>
			db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,created_at,save_due,submission_recorded_at,task_id,video_terms)
				VALUES (${id},${id},'poyo',1,'{}','completed','h3-max',${time},${time},${time},${id},'[]')`),
		);
	worker = openVideo(clip.subarray(0, -1));
	worker.start();
	await worker.idle();
	await worker.close();
	expect(transfers).toEqual(["/a", "/b", "/c"]);
	transfers.length = 0;
	time += 30000;

	const release = Promise.withResolvers<void>();
	const checking = Promise.withResolvers<void>();
	const read = video.readVideoFile;
	{
		using _check = spyOn(video, "readVideoFile").mockImplementation(async (...args) => {
			checking.resolve();
			await release.promise;
			return read(...args);
		});
		worker = openVideo();
		worker.start();
		try {
			await checking.promise;
			expect(await charges()).toMatchObject([{ job_id: "a", bytes }]);
			expect(await originalStorage(installation).pending()).toMatchObject([
				{ job_id: "a", size: bytes, kind: "video", candidate: 1 },
			]);
		} finally {
			const closing = worker.close();
			release.resolve();
			await closing;
		}
	}
	await restart();
	expect(await charges()).toMatchObject([{ job_id: "a", bytes }]);
	expect(transfers).toEqual(["/a"]);
	worker = openVideo();
	worker.start();
	await worker.idle();
	expect(transfers).toEqual(["/a", "/b", "/c"]);
	expect(await createGallery(installation).list()).toHaveLength(3);
	expect(await charges()).toEqual([]);
});
