import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { markedFile } from "../../../../../tests/fixtures/local-image";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { CaptureCleanupFailed, captureDiskFull, captureOriginal } from "./capture";
import { deliverCapture } from "./export-route";
import { createGallery } from "./gallery";
import { originalStorage, seedancePairPublisher } from "./original-storage";
import { galleryStorage } from "./storage";
import { verifyImage } from "./verify-image";

let db: RuntimeInstallation;
let store: ReturnType<typeof originalStorage>;
const id = "a48cfffb-d661-4184-acc1-dcb80de26d5f";
const originals = async () =>
	(await fs.readdir(db.directory))
		.filter((name) => name.startsWith("original-") || name.startsWith("capture-"))
		.sort();
async function capture(bytes = referencePng) {
	const path = join(db.directory, `capture-${crypto.randomUUID()}.part`);
	await fs.writeFile(path, bytes, { mode: 0o600 });
	return { path, size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") };
}
async function claim() {
	const attempt = crypto.randomUUID();
	expect(await saveIntentStore(db).claim(id, attempt, 0)).toBeDefined();
	return { jobId: id, position: 1, attempt, kind: "image" } as const;
}
beforeEach(async () => {
	db = await openRuntimeInstallation(await createOwnerDirectory());
	store = originalStorage(db);
	await providerStore(db).save("poyo", "fixture-key", Date.now(), true, 0);
	await db.use((client) =>
		client.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,save_due)
			VALUES (${id},${id},'poyo',1,'{}','completed','seedream-5.5',0,120000,0)`),
	);
});
afterEach(async () => {
	await db.close();
	await fs.rm(db.directory, { recursive: true, force: true });
});

test("incomplete positions survive restart and key removal without a preview or another transfer", async () => {
	const current = await claim();
	for (const position of [3, 1])
		expect(await store.publish({ ...current, position }, await capture())).toBe("saved");
	await db.close();
	db = await openRuntimeInstallation(db.directory);
	store = originalStorage(db);
	await createGallery(db).recover();
	await providerStore(db).remove("poyo");
	const retained = await store.list(id);
	expect(retained.map((r) => r.position)).toEqual([1, 3]);
	expect(await store.pending()).toHaveLength(2);
	expect(await createGallery(db).list()).toEqual([]);
	for (const row of retained) {
		expect(row).toMatchObject({
			kind: "image",
			writing_attempt: current.attempt,
			classification: "pending",
			reason: null,
			available: 1,
			size: referencePng.length,
		});
		expect(await fs.readFile(row.path)).toEqual(referencePng);
		expect(
			await store.classify(row.revision, { classification: "unsupported", reason: "format" }),
		).toBe(true);
	}
	expect(await store.pending()).toEqual([]);
	expect(await store.get(id, 3)).toMatchObject({ classification: "unsupported", reason: "format" });
	expect(await createGallery(db).remove(id)).toBe(true);
	expect(await store.list(id)).toEqual([]);
	expect(await originals()).toEqual([]);
	expect(
		await db.use((client) =>
			client.get(sql`SELECT save_hold,save_attempt FROM image_job WHERE id=${id}`),
		),
	).toEqual({ save_hold: "removed", save_attempt: null });
});

test("the Seedance pair publisher rejects an ordinary claim and discards its file", async () => {
	const current = await claim();
	// @ts-expect-error An ordinary claim has no pair writer.
	expect(await seedancePairPublisher(db)(current, await capture())).toBe("fenced");
	expect(await originals()).toEqual([]);
	expect(await store.publish(current, await capture())).toBe("saved");
});

test("key changes, lost claims and wrong families fence an incoming original", async () => {
	const old = await claim();
	expect(await store.publish({ ...old, kind: "video" }, await capture())).toBe("fenced");
	await saveIntentStore(db).release(id, old.attempt);
	const live = await claim();
	expect(await store.publish(old, await capture())).toBe("fenced");
	await providerStore(db).save("poyo", "new-key", Date.now(), true, 1);
	expect(await store.publish(live, await capture())).toBe("fenced");
	expect(await store.list(id)).toEqual([]);
	expect(await originals()).toEqual([]);
});

test("a retry can retire an available revision only after the replacement verifies", async () => {
	const first = await claim();
	expect(await store.publish(first, await capture())).toBe("saved");
	const [before] = await store.list(id);
	expect(
		await store.classify(before.revision, { classification: "damaged", reason: "decode" }),
	).toBe(true);
	await saveIntentStore(db).release(id, first.attempt);
	const next = await claim();
	const replacement = { ...next, previousRevision: before.revision };
	expect(await store.publish(next, await capture())).toBe("fenced");
	expect(await store.publish(replacement, await capture())).toBe("saved");
	const [bad] = await store.pending();
	expect(
		await store.classify(bad.revision, { classification: "unsupported", reason: "codec" }),
	).toBe(false);
	expect(await store.get(id, 1)).toEqual({
		...before,
		classification: "damaged",
		reason: "decode",
	});
	expect(await originals()).toHaveLength(1);
	expect(await store.publish(replacement, await capture())).toBe("saved");
	const [good] = await store.pending();
	expect(await store.get(id, 1)).toMatchObject({ revision: before.revision });
	expect(await store.classify(good.revision, { classification: "verified" })).toBe(true);
	expect(await removals()).toEqual([]);
	expect(await store.classify(before.revision, { classification: "verified" })).toBe(false);
	expect(await store.publish(replacement, await capture())).toBe("fenced");
	expect(await store.get(id, 1)).toMatchObject({
		revision: good.revision,
		classification: "verified",
	});
	expect(await originals()).toHaveLength(1);
	await createGallery(db).remove(id);
	expect(await store.publish(next, await capture())).toBe("fenced");
	expect(await originals()).toEqual([]);
});

async function retry() {
	const first = await claim();
	expect(await store.publish(first, await capture())).toBe("saved");
	const [prior] = await store.pending();
	expect(await store.classify(prior.revision, { classification: "verified" })).toBe(true);
	await saveIntentStore(db).release(id, first.attempt);
	const replacement = { ...(await claim()), previousRevision: prior.revision };
	expect(await store.publish(replacement, await capture())).toBe("saved");
	const [candidate] = await store.pending();
	return { prior, candidate, replacement };
}

test.each([
	{ classification: "verified" },
	{ classification: "unsupported", reason: "format" },
	{ classification: "damaged", reason: "decode" },
] as const)("an intact %o retry replaces a missing or corrupted original", async (outcome) => {
	const { prior, candidate } = await retry();
	if (outcome.classification === "damaged") {
		await fs.writeFile(prior.path, Buffer.alloc(prior.size));
	} else {
		// The prior file can vanish before recovery or while verification is running.
		if (outcome.classification === "unsupported") await fs.unlink(prior.path);
		await db.close();
		db = await openRuntimeInstallation(db.directory);
		store = originalStorage(db);
		await createGallery(db).recover();
		await providerStore(db).remove("poyo");
		if (outcome.classification === "verified") await fs.unlink(prior.path);
	}
	expect(await store.classify(candidate.revision, outcome)).toBe(true);
	expect(await store.get(id, 1)).toMatchObject({
		...outcome,
		revision: candidate.revision,
		available: 1,
	});
	expect(await fs.readFile(candidate.path)).toEqual(referencePng);
	expect(await store.pending()).toEqual([]);
});

test("a changed retry cannot replace a missing original", async () => {
	const { prior, candidate } = await retry();
	await fs.unlink(prior.path);
	expect(await store.get(id, 1)).toMatchObject({ available: 0 });
	await fs.writeFile(candidate.path, Buffer.alloc(candidate.size));
	expect(await store.classify(candidate.revision, { classification: "verified" })).toBe(false);
	expect(await store.get(id, 1)).toMatchObject({ revision: prior.revision, available: 0 });
	expect(await originals()).toEqual([]);
});

const removals = () =>
	db.use((client) =>
		client.all(sql`SELECT revision FROM gallery_original_removal WHERE job_id=${id}`),
	);

test.each(["rejected", "superseded"] as const)(
	"Remove retries the failed unlink of a %s revision without restarting",
	async (caseName) => {
		const { prior, candidate } = await retry();
		const rejected = caseName === "rejected";
		{
			using _fail = spyOn(fs, "rm").mockRejectedValueOnce(new Error("busy"));
			await expect(
				store.classify(
					candidate.revision,
					rejected
						? { classification: "damaged", reason: "decode" }
						: { classification: "verified" },
				),
			).rejects.toThrow("busy");
		}
		expect(await store.get(id, 1)).toMatchObject({
			revision: rejected ? prior.revision : candidate.revision,
		});
		expect(await originals()).toHaveLength(2);
		expect(await createGallery(db).remove(id)).toBe(true);
		expect(await originals()).toEqual([]);
		expect(await removals()).toEqual([]);
	},
);

async function failNextSync(error = new Error("disk")) {
	const probe = await fs.open(db.directory, "r");
	const proto = Object.getPrototypeOf(probe) as typeof probe;
	await probe.close();
	return spyOn(proto, "sync").mockRejectedValueOnce(error);
}

test("a superseded revision stays recorded until its directory sync succeeds", async () => {
	const { prior, candidate } = await retry();
	{
		using _fail = await failNextSync();
		await expect(
			store.classify(candidate.revision, { classification: "verified" }),
		).rejects.toThrow("disk");
	}
	expect(await originals()).toHaveLength(1);
	expect(await removals()).toEqual([{ revision: prior.revision }]);
	expect(await createGallery(db).remove(id)).toBe(true);
	expect(await removals()).toEqual([]);
});

// Seed the two private files before installing the pair metadata. The ordinary
// writer cannot publish either position once any evidence of the pair exists.
async function pairCaptures(evidence: "binding" | "contract" | "members") {
	const current = await claim();
	const video = h264Aac();
	const frame = (await markedFile("jpeg")).buffer;
	expect(await store.publish(current, await capture(video))).toBe("saved");
	expect(await store.publish({ ...current, position: 2 }, await capture(frame))).toBe("saved");
	const attempt = crypto.randomUUID();
	const binding = `original-shared-pair-v1:${"a".repeat(64)}`;
	await db.use(async (tx) => {
		await tx.run(sql`UPDATE image_job SET provider='toapis',model='happywan',operation='text-to-video',
			binding=${binding},task_id='task',submission_recorded_at=0,video_terms='[]',save_attempt=NULL,
			save_claimed_at=NULL,save_due=NULL WHERE id=${id}`);
		await tx.run(sql`UPDATE gallery_original SET kind='video',classification='verified'
			WHERE job_id=${id} AND position=1`);
		if (evidence === "members") {
			await tx.run(sql`INSERT INTO gallery_pair_member
				(job_id,position,generation,outcome,revision,width,height,duration_ms,saved_at)
				SELECT job_id,position,1,'saved',revision,96,64,2000,1 FROM gallery_original
				WHERE job_id=${id} AND position=1`);
			await tx.run(sql`INSERT INTO gallery_pair_member(job_id,position,generation,due,attempt,claimed_at)
				VALUES (${id},2,1,1,${attempt},1)`);
		}
		if (evidence !== "binding") {
			const contract =
				evidence === "contract" ? '{"delivery":{"kind":"video-and-last-frame"}}' : null;
			await tx.run(
				sql`UPDATE image_job SET binding='stripped',contract=${contract} WHERE id=${id}`,
			);
		}
	});
	const [clip, jpeg] = await store.list(id);
	return { clip, jpeg, video, frame, attempt };
}

test.each(["binding", "contract", "members"] as const)(
	"ordinary Remove preserves both originals with only pair %s as evidence",
	async (evidence) => {
		const { clip, jpeg, video, frame, attempt } = await pairCaptures(evidence);
		const gallery = createGallery(db, {
			onRemovalCommitted: async () => {
				throw new Error("Ordinary Remove cancelled a pair.");
			},
		});
		expect(await gallery.removeOriginals(id, "remove")).toBeFalse();
		expect(await gallery.remove(id)).toBeFalse();
		expect(await removals()).toBeEmpty();
		expect(
			await db.use((tx) => tx.get(sql`SELECT save_hold FROM image_job WHERE id=${id}`)),
		).toEqual({ save_hold: null });
		await gallery.recover();
		expect(await store.list(id)).toEqual([clip, jpeg]);
		expect(await fs.readFile(clip.path)).toEqual(video);
		expect(await fs.readFile(jpeg.path)).toEqual(frame);
		if (evidence === "members")
			expect(
				await db.use((tx) =>
					tx.all(sql`SELECT revision,attempt FROM gallery_pair_member ORDER BY position`),
				),
			).toEqual([
				{ revision: clip.revision, attempt: null },
				{ revision: null, attempt },
			]);
	},
);

test.each(["missing", "removed"])(
	"ordinary recovery leaves %s pair files to pair reconciliation",
	async (condition) => {
		const { clip, jpeg, frame } = await pairCaptures("members");
		if (condition === "missing") await fs.unlink(clip.path);
		else await db.use((tx) => tx.run(sql`UPDATE image_job SET save_hold='removed' WHERE id=${id}`));
		await createGallery(db).recover();
		expect(await store.list(id)).toEqual([clip, jpeg]);
		expect(await fs.readFile(jpeg.path)).toEqual(frame);
		expect(
			await db.use((tx) =>
				tx.get(sql`SELECT revision FROM gallery_pair_member WHERE job_id=${id} AND position=1`),
			),
		).toEqual({ revision: clip.revision });
	},
);

test("retrying Remove finishes a failed unlink even without a preview", async () => {
	const current = await claim();
	await store.publish(current, await capture());
	const gallery = createGallery(db);
	{
		using _fail = spyOn(fs, "rm").mockRejectedValueOnce(new Error("busy"));
		await expect(gallery.remove(id)).rejects.toThrow("busy");
	}
	expect(await store.list(id)).toEqual([]);
	expect(await originals()).toHaveLength(1);
	// Another tab can still have Download again on screen.
	const rearm = () => saveIntentStore(db).retry(id, 1, async () => true);
	expect(await rearm()).toBe(false);
	// Another tab can still submit its original confirmation.
	expect(await gallery.removeOriginals(id, "remove")).toBe(true);
	expect(await originals()).toEqual([]);
	expect(await rearm()).toBe(true);
});

const shortage = (code: "ENOSPC" | "EDQUOT") => Object.assign(new Error(db.directory), { code });

async function cleanupFailure(publication: Promise<unknown>) {
	const failure = await publication.catch((error: unknown) => error);
	if (!(failure instanceof CaptureCleanupFailed)) throw new Error("Missing cleanup handle.");
	expect(captureDiskFull(failure)).toBe(true);
	expect(failure.cause).toBeUndefined();
	expect(String(failure) + JSON.stringify(failure)).not.toContain(db.directory);
	return failure;
}

test("a full disk before linking retains only the private attempt until cleanup succeeds", async () => {
	const current = await claim();
	const receipt = await capture();
	let failure: CaptureCleanupFailed;
	{
		using _link = spyOn(fs, "link").mockRejectedValueOnce(shortage("ENOSPC"));
		using _remove = spyOn(fs, "rm").mockRejectedValue(new Error(db.directory));
		failure = await cleanupFailure(store.publish(current, receipt));
		await cleanupFailure(failure.retry());
		expect(await originals()).toHaveLength(1);
	}
	await Promise.all([failure.retry(), failure.retry()]);
	expect(await originals()).toEqual([]);
	await fs.writeFile(receipt.path, "another attempt");
	await failure.retry();
	expect(await fs.readFile(receipt.path, "utf8")).toBe("another attempt");
});

test.each(["publication", "cleanup"])(
	"a quota failure during %s survives two failed unlinks after linking",
	async (phase) => {
		const current = await claim();
		const receipt = await capture();
		let failure: CaptureCleanupFailed;
		{
			const busy = new Error("busy");
			const quota = shortage("EDQUOT");
			using _remove = spyOn(fs, "rm")
				.mockRejectedValueOnce(phase === "publication" ? quota : busy)
				.mockRejectedValueOnce(phase === "cleanup" ? quota : busy)
				.mockRejectedValue(busy);
			failure = await cleanupFailure(store.publish(current, receipt));
			expect(await originals()).toHaveLength(2);
		}
		await failure.retry();
		expect(await originals()).toEqual([]);
		expect(await store.list(id)).toEqual([]);
	},
);

test("a failed directory sync and revision cleanup never reclaim a reused attempt name", async () => {
	const current = await claim();
	const receipt = await capture();
	let failure: CaptureCleanupFailed;
	{
		using _sync = await failNextSync(shortage("ENOSPC"));
		const remove = fs.rm;
		using _remove = spyOn(fs, "rm").mockImplementation(async (path, options) => {
			if (String(path).includes("/original-")) throw new Error("busy");
			await remove(path, options);
		});
		failure = await cleanupFailure(store.publish(current, receipt));
		expect(await originals()).toHaveLength(1);
	}
	await fs.writeFile(receipt.path, "new owner");
	await failure.retry();
	expect(await fs.readFile(receipt.path, "utf8")).toBe("new owner");
	expect(await originals()).toHaveLength(1);
});

test("cleanup rechecks a lost publication reply before retiring a committed revision", async () => {
	const current = await claim();
	const receipt = await capture();
	let calls = 0;
	const uncertain = originalStorage({
		...db,
		async use(work) {
			if (++calls === 2) throw new Error("temporarily unreadable");
			const result = await db.use(work);
			if (calls === 1) throw shortage("EDQUOT");
			return result;
		},
	});
	const failure = await cleanupFailure(uncertain.publish(current, receipt));
	await failure.retry();
	const [row] = await store.list(id);
	expect(await fs.readFile(row.path)).toEqual(referencePng);
	expect(await originals()).toHaveLength(1);
});

test("a fenced publication retries a failed retirement without deleting a reused revision", async () => {
	const current = await claim();
	const receipt = await capture();
	const path = receipt.path.replace(
		/capture-([\da-f-]+)\.part$/,
		(_, uuid: string) => `original-${uuid.replaceAll("-", "")}`,
	);
	let failure: CaptureCleanupFailed;
	{
		const probe = await fs.open(db.directory);
		const proto = Object.getPrototypeOf(probe) as typeof probe;
		await probe.close();
		using _sync = spyOn(proto, "sync")
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(shortage("ENOSPC"));
		failure = await cleanupFailure(store.publish({ ...current, kind: "video" }, receipt));
	}
	expect(await originals()).toEqual([]);
	await fs.writeFile(path, "another revision");
	await failure.retry();
	expect(await fs.readFile(path, "utf8")).toBe("another revision");
	await fs.writeFile(receipt.path, referencePng);
	await expect(store.publish(current, receipt)).rejects.toMatchObject({ code: "EEXIST" });
	expect(await fs.readFile(path, "utf8")).toBe("another revision");
	expect(await originals()).toHaveLength(1);
});

test("a failed attempt unlink after linking retires both private names", async () => {
	const current = await claim();
	const receipt = await capture();
	using _fail = spyOn(fs, "rm").mockRejectedValueOnce(new Error("busy"));
	await expect(store.publish(current, receipt)).rejects.toThrow("busy");
	expect(await originals()).toEqual([]);
});

test("a corrupt transfer, sync failure or compromised file never produces a usable original", async () => {
	const current = await claim();
	const wrong = await capture();
	await fs.writeFile(wrong.path, Buffer.alloc(wrong.size));
	await expect(store.publish(current, wrong)).rejects.toThrow();
	const ready = await capture();
	{
		using _fail = await failNextSync();
		await expect(store.publish(current, ready)).rejects.toThrow();
	}
	expect(await originals()).toEqual([]);
	expect(await store.get(id, 1)).toBeNull();
	expect(await store.publish(current, await capture())).toBe("saved");
	const [row] = await store.pending();
	await fs.writeFile(row.path, Buffer.alloc(row.size));
	expect(await store.classify(row.revision, { classification: "verified" })).toBe(false);
	expect(await store.get(id, 1)).toMatchObject({ available: 0 });
	expect(await store.pending()).toEqual([]);
});

test("recovery retires unowned attempts and files but keeps unavailable metadata and unrelated files", async () => {
	const current = await claim();
	await store.publish(current, await capture());
	const [row] = await store.pending();
	await fs.unlink(row.path);
	await capture();
	await fs.writeFile(join(db.directory, `original-${"a".repeat(32)}`), "orphan");
	await fs.writeFile(join(db.directory, "original-owner"), "untouched");
	await createGallery(db).recover();
	expect(await store.pending()).toEqual([]);
	expect(await store.get(id, 1)).toMatchObject({ available: 0 });
	expect(await originals()).toEqual(["original-owner"]);
});

test("a stale replacement after restart cannot overwrite a verified original", async () => {
	const { prior: good, replacement } = await retry();
	expect(await store.publish(replacement, await capture())).toBe("fenced");
	await db.close();
	db = await openRuntimeInstallation(db.directory);
	store = originalStorage(db);
	await createGallery(db).recover();
	const [waiting] = await store.pending();
	await providerStore(db).save("poyo", "replacement", Date.now(), true, 1);
	expect(await store.classify(waiting.revision, { classification: "verified" })).toBe(false);
	expect(await store.get(id, 1)).toMatchObject({
		revision: good.revision,
		classification: "verified",
	});
	expect(await fs.readFile(good.path)).toEqual(referencePng);
	expect(await originals()).toHaveLength(1);
});

test("publishing a link rejects changed bytes even if size and modification time match", async () => {
	await store.publish(await claim(), await capture());
	const [row] = await store.pending();
	const time = new Date(1700000000000);
	await fs.utimes(row.path, time, time);
	const link = fs.link;
	using _change = spyOn(fs, "link").mockImplementationOnce(async (from, to) => {
		await link(from, to);
		await fs.writeFile(to, Buffer.alloc(row.size));
		await fs.utimes(to, time, time);
	});
	const info = await verifyImage(referencePng);
	const gallery = galleryStorage(db);
	await expect(
		store.classify(row.revision, { classification: "verified" }, (tx, _, signature) =>
			gallery.publishCaptured(tx, row, signature, info),
		),
	).rejects.toThrow("The captured file changed.");
	expect(await createGallery(db).get(id)).toBeNull();
	expect(await store.get(id, 1)).toMatchObject({ available: 0 });
});

test("capture and preview have independent records and one durable Remove", async () => {
	const current = await claim();
	await store.publish(current, await capture());
	const gallery = galleryStorage(db);
	expect(
		await gallery.publish(id, current.attempt, referencePng, await verifyImage(referencePng)),
	).toBe("saved");
	const [row] = await store.pending();
	expect(await store.classify(row.revision, { classification: "verified" })).toBe(true);
	await fs.writeFile(row.path, Buffer.alloc(row.size));
	expect(await store.get(id, 1)).toMatchObject({ available: 0 });
	expect((await gallery.read(id))?.bytes).toEqual(referencePng);
	const interrupted = createGallery(db, {
		onRemovalCommitted: async () => {
			throw new Error("interrupted");
		},
	});
	await expect(interrupted.remove(id)).rejects.toThrow("interrupted");
	expect(await store.list(id)).toEqual([]);
	await createGallery(db).recover();
	expect(await originals()).toEqual([]);
	expect(await gallery.get(id)).toBeNull();
});

test("streamed video hands off one private revision with a constrained classification", async () => {
	await db.use((client) =>
		client.run(sql`UPDATE image_job SET video_terms='[]',model='h3-max' WHERE id=${id}`),
	);
	const receipt = await captureOriginal(
		db,
		{ kind: "video", url: "https://delivery.example.org/clip", fallback: null },
		{ resolve: async () => "93.184.216.34", request: async () => new Response(h264Aac()) },
		new AbortController().signal,
		{ bytes: 1024 * 1024, headersMs: 5000, stallMs: 5000, totalMs: 10000 },
	);
	expect(await store.publish({ ...(await claim()), kind: "video" }, receipt)).toBe("saved");
	const [row] = await store.pending();
	expect(row).toMatchObject({
		kind: "video",
		position: 1,
		size: receipt.size,
		digest: receipt.digest,
	});
	expect(await fs.readFile(row.path)).toEqual(h264Aac());
	expect((await fs.stat(row.path)).mode & 0o777).toBe(0o600);
	for (const invalid of [
		"position=2",
		"size=0",
		"digest='abc'",
		"classification='damaged'",
		"classification='unsupported',reason='https://private'",
		"classification='verified',candidate=1",
	]) {
		await expect(
			db.use((client) => client.run(sql.raw(`UPDATE gallery_original SET ${invalid}`)).execute()),
		).rejects.toThrow();
	}
	expect(
		await store.classify(row.revision, { classification: "unsupported", reason: "duration" }),
	).toBe(true);
});

test("Jobs lists only public capture metadata in position order, without publishing an incomplete set", async () => {
	const current = await claim();
	for (const position of [3, 1])
		expect(await store.publish({ ...current, position }, await capture())).toBe("saved");
	const gallery = createGallery(db);
	const rows = await store.list(id);
	await store.classify(rows[0].revision, { classification: "unsupported", reason: "format" });
	expect(await gallery.originals([])).toEqual([]);
	expect(await gallery.originals(["other"])).toEqual([]);
	expect(await gallery.originals([id, "other", id])).toEqual(
		[1, 3].map((position, i) => ({
			jobId: id,
			position,
			revision: rows[i].revision,
			kind: "image",
			size: referencePng.length,
			classification: i ? "pending" : "unsupported",
			reason: i ? null : "format",
			available: true,
		})),
	);
	expect(await gallery.get(id)).toBeNull();
});

const origin = new URL("http://studio.test/");
function delivery(
	gallery: ReturnType<typeof createGallery>,
	revision: string,
	method = "GET",
	position = "1",
	options: RequestInit = {},
	search = "",
) {
	const url = new URL(`/jobs/${id}/original/${position}/${revision}${search}`, origin);
	return deliverCapture(
		{ gallery, origin },
		{ jobId: id, revision, position },
		url,
		new Request(url, { method, ...options }),
	);
}

test("unpreviewable captures export and download offline as exact, inert attachments, never as inline Gallery media", async () => {
	const bytes = Buffer.concat([Buffer.alloc(131072, 91), Buffer.from("<svg onload='alert()'/>")]);
	const current = await claim();
	expect(await store.publish({ ...current, position: 3 }, await capture(bytes))).toBe("saved");
	const [row] = await store.list(id);
	await store.classify(row.revision, { classification: "unsupported", reason: "format" });
	await db.close();
	db = await openRuntimeInstallation(db.directory);
	const gallery = createGallery(db);
	await gallery.recover();
	await providerStore(db).remove("poyo");
	expect(await gallery.openImage(id, new AbortController().signal, 3)).toBeNull();
	expect(await gallery.exportOriginal(id, new AbortController().signal, 3)).toBeNull();
	const response = await delivery(gallery, row.revision, "GET", "3");
	expect(response.status).toBe(200);
	expect(response.headers.get("content-disposition")).toBe(
		'attachment; filename="siluet-original-a48cfffb-3.bin"',
	);
	expect(response.headers.get("content-type")).toBe("application/octet-stream");
	expect(response.headers.get("x-content-type-options")).toBe("nosniff");
	expect(response.headers.get("content-security-policy")).toContain("sandbox");
	expect(response.headers.get("cache-control")).toBe("private, no-store");
	expect(response.headers.get("x-siluet-length")).toBe(String(bytes.length));
	expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
	const result = await delivery(gallery, row.revision, "POST", "3");
	expect(result.status).toBe(200);
	const { path } = await result.json();
	expect(path.startsWith(join(db.directory, "exports", "siluet-original-a48cfffb-3-"))).toBe(true);
	expect(path.endsWith(".bin")).toBe(true);
	expect(await gallery.remove(id)).toBe(true);
	expect(await fs.readFile(path)).toEqual(bytes);
	for (const method of ["GET", "POST"])
		expect((await delivery(gallery, row.revision, method, "3")).status).toBe(404);
});

test.each(["binding", "contract", "members"] as const)(
	"Jobs hides both captures and refuses delivery with only pair %s as evidence",
	async (evidence) => {
		const { clip, jpeg } = await pairCaptures(evidence);
		if (evidence === "members")
			await db.use((tx) =>
				tx.run(sql`DELETE FROM gallery_pair_member WHERE job_id=${id} AND position=2`),
			);
		const gallery = createGallery(db);
		expect(await gallery.originals([id])).toBeEmpty();
		for (const { revision, position } of [clip, jpeg])
			for (const method of ["GET", "POST"])
				expect((await delivery(gallery, revision, method, String(position))).status).toBe(404);
	},
);

test("Jobs refuses foreign, caller-named, missing, stale and changed captures", async () => {
	await store.publish(await claim(), await capture());
	const [row] = await store.list(id);
	const gallery = createGallery(db);
	for (const method of ["GET", "POST"]) {
		await expect(
			delivery(gallery, row.revision, method, "1", { headers: { origin: "http://other.test" } }),
		).rejects.toMatchObject({ status: 403 });
		expect((await delivery(gallery, row.revision, method, "1", {}, "?file=elsewhere")).status).toBe(
			400,
		);
		for (const position of ["2", "01", "0", "101", "1e0"])
			expect((await delivery(gallery, row.revision, method, position)).status).toBe(404);
		expect((await delivery(gallery, "a".repeat(32), method)).status).toBe(404);
	}
	expect((await delivery(gallery, row.revision, "POST", "1", { body: "/etc/path" })).status).toBe(
		400,
	);
	await fs.writeFile(row.path, Buffer.alloc(row.size));
	for (const method of ["POST", "GET"])
		expect((await delivery(gallery, row.revision, method)).status).toBe(404);
	expect(await gallery.originals([id])).toMatchObject([{ available: false }]);
});

test.each(["remove on flush", "change on flush", "change on write"])(
	"private export refuses %s and reconciles Jobs",
	async (action) => {
		await store.publish(await claim(), await capture());
		const [row] = await store.list(id);
		const gallery = createGallery(db);
		const probe = await fs.open(db.directory);
		const proto = Object.getPrototypeOf(probe) as typeof probe;
		await probe.close();
		const step = action === "change on write" ? "writeFile" : "sync";
		const original = proto[step];
		using _step = spyOn(proto, step).mockImplementationOnce(async function (
			this: typeof probe,
			...args: Parameters<typeof original>
		) {
			await Reflect.apply(original, this, args);
			if (action === "remove on flush") await gallery.remove(id);
			else await fs.writeFile(row.path, Buffer.alloc(row.size));
		});
		expect((await delivery(gallery, row.revision, "POST")).status).toBe(404);
		expect(await fs.readdir(join(db.directory, "exports"))).toEqual([]);
		expect(await gallery.originals([id])).toMatchObject(
			action === "remove on flush" ? [] : [{ revision: row.revision, available: false }],
		);
	},
);

test("Jobs refuses a same-size replacement before the first attachment chunk", async () => {
	await store.publish(await claim(), await capture(Buffer.alloc(131072, 71)));
	const [row] = await store.list(id);
	const gallery = createGallery(db);
	const open = fs.open;
	using _open = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
		if (path === row.path) {
			const replacement = await capture(Buffer.alloc(row.size, 88));
			await fs.rename(replacement.path, row.path);
		}
		return open(path, flags, mode);
	});
	const reader = (await delivery(gallery, row.revision)).body?.getReader();
	if (!reader) throw new Error("Missing reader.");
	try {
		await expect(reader.read().then((chunk) => chunk.value?.length)).rejects.toThrow();
	} finally {
		await reader.cancel().catch(() => {});
	}
});

test("Jobs checks the whole digest before sending any attachment bytes", async () => {
	await store.publish(await claim(), await capture(Buffer.alloc(131072, 71)));
	const [row] = await store.list(id);
	await db.use((tx) =>
		tx.run(
			sql`UPDATE gallery_original SET digest=${"a".repeat(64)} WHERE revision=${row.revision}`,
		),
	);
	const reader = (await delivery(createGallery(db), row.revision)).body?.getReader();
	if (!reader) throw new Error("Missing reader.");
	await expect(reader.read().then((chunk) => chunk.value?.length)).rejects.toThrow();
	expect((await store.get(id, 1))?.available).toBe(0);
});

test.each([
	["remove", 205000],
	["pair marker", 205000],
	["change", 205000],
	["change", 131072],
	["abort", 205000],
] as const)("Jobs stops at the next chunk after %s (%i bytes)", async (action, size) => {
	await store.publish(await claim(), await capture(Buffer.alloc(size, 71)));
	const [row] = await store.list(id);
	const gallery = createGallery(db);
	const abort = new AbortController();
	const response = await delivery(gallery, row.revision, "GET", "1", { signal: abort.signal });
	const reader = response.body?.getReader();
	if (!reader) throw new Error("Missing reader.");
	expect((await reader.read()).value?.length).toBe(65536);
	if (action === "remove") await gallery.remove(id);
	else if (action === "pair marker")
		await db.use((tx) =>
			tx.run(sql`UPDATE image_job SET binding='original-shared-pair-v1:damaged' WHERE id=${id}`),
		);
	else if (action === "change") await fs.writeFile(row.path, Buffer.alloc(row.size));
	else abort.abort();
	await expect(reader.read().then((chunk) => chunk.value?.length)).rejects.toThrow();
	expect(await gallery.originals([id])).toMatchObject(
		action === "remove" || action === "pair marker"
			? []
			: [{ revision: row.revision, available: action === "abort" }],
	);
});

test("a replacement candidate stays private and promotion stops the old attachment at the next chunk", async () => {
	const previous = await claim();
	await store.publish(previous, await capture(Buffer.alloc(205000, 71)));
	const [old] = await store.list(id);
	await store.classify(old.revision, { classification: "damaged", reason: "decode" });
	await saveIntentStore(db).release(id, previous.attempt);
	await store.publish({ ...(await claim()), previousRevision: old.revision }, await capture());
	const [next] = await store.pending();
	const gallery = createGallery(db);
	expect(await gallery.originals([id])).toMatchObject([
		{ revision: old.revision, classification: "damaged" },
	]);
	expect((await delivery(gallery, next.revision)).status).toBe(404);
	const reader = (await delivery(gallery, old.revision)).body?.getReader();
	if (!reader) throw new Error("Missing reader.");
	expect((await reader.read()).value?.length).toBe(65536);
	expect(await store.classify(next.revision, { classification: "verified" })).toBe(true);
	await expect(reader.read().then((chunk) => chunk.value?.length)).rejects.toThrow();
	expect(await gallery.originals([id])).toMatchObject([
		{ revision: next.revision, available: true },
	]);
	expect((await delivery(gallery, old.revision, "POST")).status).toBe(404);
	expect(Buffer.from(await (await delivery(gallery, next.revision)).arrayBuffer())).toEqual(
		referencePng,
	);
});

test("paused Jobs downloads share both original reads and release them on cancellation and abort", async () => {
	const bytes = Buffer.alloc(150000, 61);
	await store.publish(await claim(), await capture(bytes));
	const [row] = await store.list(id);
	const gallery = createGallery(db);
	const abort = new AbortController();
	const a = await delivery(gallery, row.revision, "GET", "1", { signal: abort.signal });
	const b = await delivery(gallery, row.revision);
	const waiting = new AbortController();
	const queued = delivery(gallery, row.revision, "GET", "1", { signal: waiting.signal });
	waiting.abort();
	expect((await queued).status).toBe(503);
	abort.abort();
	await expect(a.arrayBuffer()).rejects.toThrow();
	await b.body?.cancel();
	for (const r of await Promise.all([
		delivery(gallery, row.revision),
		delivery(gallery, row.revision),
	]))
		expect(Buffer.from(await r.arrayBuffer())).toEqual(bytes);
	expect((await store.get(id, 1))?.available).toBe(1);
});

test("Remove while the last checked chunk waits for the reader prevents a complete download", async () => {
	await store.publish(await claim(), await capture());
	const [row] = await store.list(id);
	const gallery = createGallery(db);
	const response = await delivery(gallery, row.revision);
	await gallery.remove(id);
	await expect(response.arrayBuffer()).rejects.toThrow();
});
