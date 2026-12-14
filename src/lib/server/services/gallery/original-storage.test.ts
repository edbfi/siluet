import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { captureOriginal } from "./capture";
import { createGallery } from "./gallery";
import { originalStorage } from "./original-storage";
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

async function failNextSync() {
	const probe = await fs.open(db.directory, "r");
	const proto = Object.getPrototypeOf(probe) as typeof probe;
	await probe.close();
	return spyOn(proto, "sync").mockRejectedValueOnce(new Error("disk"));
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
	expect(await gallery.remove(id)).toBe(true);
	expect(await originals()).toEqual([]);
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
