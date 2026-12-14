import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { layerOperation } from "../../../shared/gallery/positioned-layers";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { selectedJobs } from "../jobs/job-snapshot";
import { summarizeJob } from "../jobs/summary";
import { createAutoSave } from "./auto-save";
import { originalStorage } from "./original-storage";
import { originalPath } from "./reads/files";
import { galleryStorage } from "./storage";

const now = 1_800_000_000_000;
let installation: RuntimeInstallation;
const run = (statement: ReturnType<typeof sql>) => installation.use((db) => db.run(statement));
const job = async () => {
	const current = await imageJobStore(installation).get("job");
	if (!current) throw new Error("Missing job.");
	return current;
};

beforeEach(async () => {
	installation = await openRuntimeInstallation(await createOwnerDirectory());
	await providerStore(installation).save("poyo", "fixture-key", now, true, 0);
	await run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,submission_recorded_at,task_id,save_due)
		VALUES ('job','job','poyo',1,'{}','completed','seedream-5.5',${now},${now + 120_000},${now},'task',${now})`);
});
afterEach(async () => {
	await installation.close();
	await rm(installation.directory, { recursive: true, force: true });
});

async function capture(
	previousRevision?: string,
	bytes: Buffer = Buffer.from("original"),
	kind: "image" | "video" = "image",
) {
	const storage = originalStorage(installation);
	const attempt = crypto.randomUUID();
	expect(await saveIntentStore(installation).claim("job", attempt, now)).toBeDefined();
	const path = join(installation.directory, `capture-${attempt}.part`);
	await writeFile(path, bytes, { mode: 0o600 });
	expect(
		await storage.publish(
			{ jobId: "job", attempt, position: 1, kind, single: true, previousRevision },
			{ path, size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") },
		),
	).toBe("saved");
	const [pending] = await storage.pending();
	return pending;
}

test.each([
	["image", "key removal"],
	["video", "expiry"],
] as const)(
	"Retry preview restores a lost %s Gallery link locally after %s",
	async (kind, reason) => {
		if (kind === "video") await run(sql`UPDATE image_job SET model='h3-max',video_terms='[]'`);
		const bytes = kind === "image" ? referencePng : h264Aac();
		const original = await capture(undefined, bytes, kind);
		const store = providerStore(installation);
		const gallery = galleryStorage(installation);
		let calls = 0;
		const unexpected = async (): Promise<never> => {
			calls++;
			throw new Error("Unexpected provider call");
		};
		const worker = createAutoSave(installation, {
			now: () => now,
			readability: store.jobReadability,
			readForSave: unexpected,
			transport: { resolve: unexpected, request: unexpected },
			captureLimits: { bytes: 1024 * 1024, headersMs: 5000, stallMs: 5000, totalMs: 10000 },
		});
		try {
			worker.start();
			await worker.idle();
			const path = originalPath(installation.directory, "job");
			await rm(path);
			expect(await gallery.get("job")).toMatchObject({ available: false });
			if (reason === "key removal") await store.remove("poyo");
			else await run(sql`UPDATE image_job SET expires_at=${now}`);
			const readable = await store.jobReadability();
			const [summary] = await installation.use((db) => selectedJobs(db, ["job"], readable, now));
			expect(summary).toMatchObject({ library: "unavailable", retryable: false });
			expect(await worker.retry("job")).toBe(false);
			expect(summary).toMatchObject({ retryPreview: true, previewRevision: original.revision });
			expect(await worker.retryPreview("job", summary.previewRevision)).toBe(true);
			await worker.idle();
			expect(await fs.readFile(path)).toEqual(bytes);
			expect(await originalStorage(installation).get("job", 1)).toMatchObject({
				revision: original.revision,
				classification: "verified",
			});
			expect(await worker.retryPreview("job", original.revision)).toBe(false);
			expect(calls).toBe(0);
		} finally {
			await worker.close();
		}
	},
);

test.each(["digest", "revision", "removed", "scheduled", "retirement"])(
	"local preview refuses a stale or unsafe repair (%s)",
	async (state) => {
		const original = await capture();
		await originalStorage(installation).classify(original.revision, { classification: "verified" });
		const digest = state === "digest" ? "f".repeat(64) : original.digest;
		await run(sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
			VALUES ('job','unavailable','image/png',1,1,${original.size},${digest},1)`);
		if (state === "removed") await run(sql`UPDATE image_job SET save_hold='removed'`);
		if (state === "scheduled") await run(sql`UPDATE image_job SET save_due=${now}`);
		const [summary] = await installation.use((db) => selectedJobs(db, ["job"], () => false, now));
		if (state !== "revision" && state !== "retirement")
			expect(summary.retryPreview).toBeUndefined();
		const revision = state === "revision" ? "0".repeat(32) : original.revision;
		let retired = false;
		const retire = async () => {
			retired = true;
			return false;
		};
		expect(await saveIntentStore(installation).retryPreview("job", now, retire, revision)).toBe(
			false,
		);
		expect(retired).toBe(state === "retirement");
		expect(await installation.use((db) => db.get(sql`SELECT state FROM gallery_image`))).toEqual({
			state: "unavailable",
		});
		expect(await originalStorage(installation).pending()).toEqual([]);
	},
);

test.each(["classification", "recovery"])(
	"loss during %s offers an explicit Retry download",
	async (step) => {
		const storage = originalStorage(installation);
		const primary = await capture();
		if (step === "classification") {
			await rm(primary.path);
			expect(await storage.classify(primary.revision, { classification: "verified" })).toBe(false);
		} else {
			await writeFile(primary.path, "corrupt!");
			await storage.recover();
		}
		expect(await storage.get("job", 1)).toMatchObject({ available: 0 });
		const lost = await job();
		expect(lost).toMatchObject({
			save_hold: "failed",
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		});
		expect(summarizeJob(lost, true, now)).toMatchObject({ library: "failed", retryable: true });
		expect(await saveIntentStore(installation).retry("job", now, async () => false)).toBe(true);
		const replacement = await capture(primary.revision);
		expect(await storage.classify(replacement.revision, { classification: "verified" })).toBe(true);
	},
);

test.each([
	["recovery", "prior", null],
	["recovery", "candidate", null],
	["recovery", "neither", "failed"],
	["classification", "neither", "failed"],
	["classification", "damaged prior", "failed"],
] as const)(
	"%s checks which copy survives before offering a retry (%s)",
	async (step, survivor, hold) => {
		const storage = originalStorage(installation);
		const prior = await capture();
		await storage.classify(
			prior.revision,
			survivor === "damaged prior"
				? { classification: "damaged", reason: "decode" }
				: { classification: "unsupported", reason: "format" },
		);
		await run(sql`UPDATE image_job SET save_due=${now} WHERE id='job'`);
		const candidate = await capture(prior.revision);
		if (survivor === "neither" || survivor === "candidate") await rm(prior.path);
		if (survivor !== "candidate") await rm(candidate.path);
		if (step === "classification") {
			expect(await storage.classify(candidate.revision, { classification: "verified" })).toBe(
				false,
			);
		} else await storage.recover();
		expect((await job()).save_hold).toBe(hold);
		if (survivor === "candidate")
			expect(await storage.classify(candidate.revision, { classification: "verified" })).toBe(true);
	},
);

test("a verified replacement does not read the file it retires", async () => {
	const storage = originalStorage(installation);
	const prior = await capture();
	await storage.classify(prior.revision, { classification: "unsupported", reason: "format" });
	await run(sql`UPDATE image_job SET save_due=${now} WHERE id='job'`);
	const candidate = await capture(prior.revision);
	using stats = spyOn(fs, "lstat");
	expect(await storage.classify(candidate.revision, { classification: "verified" })).toBe(true);
	expect(stats.mock.calls.map(([path]) => path)).not.toContain(prior.path);
	expect((await storage.get("job", 1))?.revision).toBe(candidate.revision);
});

test.each(["missing", "intact", "corrupt"])(
	"Retry follows the prior copy when a verified candidate disappears after hashing (%s)",
	async (state) => {
		const storage = originalStorage(installation);
		const prior = await capture();
		await storage.classify(prior.revision, { classification: "unsupported", reason: "format" });
		await run(sql`UPDATE image_job SET save_due=${now} WHERE id='job'`);
		const candidate = await capture(prior.revision);
		if (state === "missing") await rm(prior.path);
		if (state === "corrupt") await writeFile(prior.path, "corrupt!");
		const open = fs.open;
		let priorReads = 0;
		using _open = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
			const file = await open(path, flags, mode);
			if (path === prior.path) priorReads++;
			if (path === candidate.path) {
				const close = file.close.bind(file);
				spyOn(file, "close").mockImplementationOnce(async () => {
					await close();
					await rm(candidate.path);
				});
			}
			return file;
		});
		if (state === "missing") {
			const stat = fs.lstat;
			using _stat = spyOn(fs, "lstat").mockImplementation((async (path, options) => {
				if (path === prior.path)
					throw Object.assign(new Error("Transient read failure"), { code: "EIO" });
				return stat(path, options);
			}) as typeof fs.lstat);
			await expect(
				storage.classify(candidate.revision, { classification: "verified" }),
			).rejects.toThrow("Transient read failure");
			expect(await storage.pending()).toEqual([candidate]);
		}
		expect(await storage.classify(candidate.revision, { classification: "verified" })).toBe(false);
		expect(summarizeJob(await job(), true, now).retryable).toBe(state !== "intact");
		expect(priorReads).toBe(state === "corrupt" ? 1 : 0);
	},
);

test.each(["set", "layers", "removed", "scheduled", "saved"])(
	"losing a copy preserves the existing state (%s)",
	async (state) => {
		const primary = await capture();
		if (state === "set")
			await run(
				sql`UPDATE image_job SET contract=${JSON.stringify({ save: orderedSetSave(2, ["image/png"], "standard") })}`,
			);
		if (state === "layers") await run(sql`UPDATE image_job SET operation=${layerOperation}`);
		if (state === "removed") await run(sql`UPDATE image_job SET save_hold='removed'`);
		if (state === "scheduled") await run(sql`UPDATE image_job SET save_due=${now}`);
		if (state === "saved")
			await run(sql`INSERT INTO gallery_image (job_id,state,mime,width,height,size,digest,saved_at)
			VALUES ('job','saved','image/png',1,1,1,'d',1)`);
		await rm(primary.path);
		await originalStorage(installation).get("job", 1);
		expect((await job()).save_hold).toBe(state === "removed" ? "removed" : null);
	},
);
