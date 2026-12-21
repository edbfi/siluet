// Ordered sets of N > 2 with gaps, manifest revisions and the read cache (multi-output image
// sets spec, "Result, Save and Gallery" and its acceptance list).
import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { type FileHandle, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { GET as thumbnail } from "../../../../routes/gallery/[jobId]/thumbnail/+server";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { createGallery } from "./gallery";
import { memberName } from "./image-set";
import { galleryStorage } from "./storage";

/** Gallery paths sit under the installation's realpath (macOS adds /private), so compare names. */
function sameFile(path: unknown, expected: string) {
	return typeof path === "string" && basename(path) === basename(expected);
}

const jobId = "7a0c2f4e-5b1d-4c3e-9f80-2d6a1b3c4e5f";
const three = orderedSetSave(3, ["image/png", "image/jpeg"], "standard");
const bytes = [Buffer.from("member one"), Buffer.from("member two"), Buffer.from("member six")];
const info = { mime: "image/png", width: 640, height: 480 };
const signal = new AbortController().signal;
let directory: string;
let install: RuntimeInstallation;
let gallery: ReturnType<typeof createGallery>;

async function openStudio() {
	install = await openRuntimeInstallation(directory);
	gallery = createGallery(install);
}

beforeEach(async () => {
	directory = await createOwnerDirectory();
	await openStudio();
	await providerStore(install).save("poyo", "fixture-key", 0, true, 0);
	await install.use((db) =>
		db.run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,operation,created_at,save_due)
		VALUES (${jobId},'binding','poyo',1,'{}','completed','fixture-model','text-to-image',0,0)`),
	);
});
afterEach(async () => {
	await install?.close();
	await rm(directory, { recursive: true, force: true });
});

const files = async () =>
	(await readdir(directory)).filter((name) => name.startsWith("gallery-set-")).sort();
const members = () =>
	install.use((db) =>
		db.all(sql`SELECT position,state,reason,writing_attempt AS writing FROM gallery_member
			ORDER BY position`),
	);
async function read(position?: number) {
	const image = await gallery.openImage(jobId, signal, position);
	image?.release();
	return image?.bytes ?? null;
}
async function restart() {
	await install.close();
	await openStudio();
	await gallery.recover();
}

/** Automatic Save's first revision: positions 1 and 2 saved, position 3 as given. */
async function firstRevision(third: "undelivered" | "unavailable" = "unavailable") {
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(jobId, token, 0)).toBeDefined();
	const save = galleryStorage(install).imageSetAttempt(jobId, token, three);
	await save.stage(1, bytes[0], info);
	await save.stage(2, bytes[1], { ...info, mime: "image/jpeg" });
	save.settle(
		third === "undelivered"
			? { position: 3, state: "undelivered", reason: "undelivered" }
			: { position: 3, state: "unavailable", reason: "transfer" },
	);
	expect(await save.publish(third === "undelivered" ? 2 : 3)).toBe("saved");
	await save.cleanup();
	return token;
}

/** Retry missing positions against `revision`, staging position 3. */
async function missingRetry(revision: string) {
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claimMissing(jobId, token, 0)).toBeDefined();
	const storage = galleryStorage(install);
	const save = storage.missingAttempt(jobId, token, three, revision);
	for (const member of await storage.setMembers(jobId, revision))
		if (member.state === "saved") save.carry(member);
	return { token, save };
}

test("a short delivery publishes 2 of 3 with distinct counts, and a gap reads as no image", async () => {
	const token = await firstRevision("undelivered");
	expect(await gallery.get(jobId)).toMatchObject({
		available: true,
		mime: "image/png",
		set: { requested: 3, delivered: 2, saved: 2 },
		members: [
			{ position: 1, state: "saved", mime: "image/png", size: bytes[0].length },
			{ position: 2, state: "saved", mime: "image/jpeg" },
			{ position: 3, state: "undelivered", reason: "undelivered" },
		],
	});
	expect(await files()).toEqual(
		[1, 2].map((position) => memberName(jobId, token, position)).sort(),
	);
	expect(await read()).toEqual(bytes[0]);
	expect(await read(2)).toEqual(bytes[1]);
	expect(await read(3)).toBeNull();
	expect(await read(4)).toBeNull();
	// A gap is not damage: the set stays available.
	expect((await gallery.get(jobId))?.available).toBe(true);
});

test("the cover is the first saved member when position 1 was refused", async () => {
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(jobId, token, 0)).toBeDefined();
	const save = galleryStorage(install).imageSetAttempt(jobId, token, three);
	save.settle({ position: 1, state: "refused", reason: "decode" });
	await save.stage(2, bytes[1], { ...info, mime: "image/jpeg", width: 800 });
	save.settle({ position: 3, state: "failed", reason: "provider" });
	expect(await save.publish(3)).toBe("saved");
	await save.cleanup();
	expect(await gallery.get(jobId)).toMatchObject({
		mime: "image/jpeg",
		width: 800,
		set: { requested: 3, delivered: 3, saved: 1 },
	});
	expect(await read()).toEqual(bytes[1]);
	expect(await gallery.headImage(jobId, signal)).toEqual({
		mime: "image/jpeg",
		size: bytes[1].length,
	});
});

test("stage refuses a member outside the contract's types or the profile", async () => {
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(jobId, token, 0)).toBeDefined();
	const save = galleryStorage(install).imageSetAttempt(jobId, token, three);
	try {
		await expect(save.stage(1, bytes[0], { ...info, mime: "image/webp" })).rejects.toThrow(
			"unsupported-image",
		);
		await expect(save.stage(1, bytes[0], { ...info, width: 16_385 })).rejects.toThrow(
			"unsupported-image",
		);
		await expect(save.stage(4, bytes[0], info)).rejects.toThrow("position");
		await expect(save.publish(3)).rejects.toThrow("incomplete");
	} finally {
		await save.cleanup();
	}
	expect(await files()).toEqual([]);
});

test("a staging write that fails after exclusive creation leaves no partial file", async () => {
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(jobId, token, 0)).toBeDefined();
	const save = galleryStorage(install).imageSetAttempt(jobId, token, three);
	const probe = await open(join(directory, "probe"), "w");
	const prototype = Object.getPrototypeOf(probe) as FileHandle;
	await probe.close();
	await rm(join(directory, "probe"));
	const original = prototype.writeFile;
	const full = spyOn(prototype, "writeFile").mockImplementationOnce(async function (
		this: FileHandle,
	) {
		await Reflect.apply(original, this, ["partial"]);
		throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
	});
	try {
		await expect(save.stage(1, bytes[0], info)).rejects.toThrow("ENOSPC");
	} finally {
		full.mockRestore();
		await save.cleanup();
	}
	expect(await files()).toEqual([]);
});

test.each(["publication", "export"] as const)(
	"a member verified by %s is checked on sibling reads",
	async (via) => {
		const token = await firstRevision();
		if (via === "export") {
			await restart();
			expect((await gallery.exportOriginal(jobId, signal, 2))?.path).toBeString();
		}
		const path = join(directory, memberName(jobId, token, 2));
		await Bun.sleep(20);
		await writeFile(path, Buffer.alloc(bytes[1].length));
		expect(await read(1)).toBeNull();
		expect(await read(2)).toBeNull();
		expect(await read()).toBeNull();
		expect((await gallery.get(jobId))?.available).toBe(false);
	},
);

test("after a restart the same rewrite is caught on that member's first serve", async () => {
	const token = await firstRevision();
	await restart();
	const path = join(directory, memberName(jobId, token, 2));
	await writeFile(path, Buffer.alloc(bytes[1].length));
	// The cache is empty, so member 1 verifies alone.
	expect(await read(1)).toEqual(bytes[0]);
	expect(await read(2)).toBeNull();
	expect(await read(1)).toBeNull();
	expect((await gallery.get(jobId))?.available).toBe(false);
});

test("after restart a cover cannot confirm a missing uncached member", async () => {
	const token = await firstRevision();
	await restart();
	expect(await read()).toEqual(bytes[0]);
	await rm(join(directory, memberName(jobId, token, 2)));
	expect(await gallery.headImage(jobId, signal)).toBeNull();
	expect((await gallery.get(jobId))?.available).toBe(false);
});

function preview(retained?: string) {
	const origin = new URL("http://localhost");
	const request = new Request(origin, {
		headers: retained ? { "x-siluet-revision": retained } : {},
	});
	return thumbnail({
		locals: { studio: { gallery, origin } },
		params: { jobId },
		request,
	} as never);
}

test.each([true, false])(
	"a missing-position retry during a thumbnail read returns the new cover (retained %p)",
	async (retained) => {
		const token = crypto.randomUUID();
		expect(await saveIntentStore(install).claim(jobId, token, 0)).toBeDefined();
		const initial = galleryStorage(install).imageSetAttempt(jobId, token, three);
		initial.settle({ position: 1, state: "unavailable", reason: "transfer" });
		await initial.stage(2, bytes[1], info);
		await initial.stage(3, bytes[2], info);
		expect(await initial.publish(3)).toBe("saved");
		await initial.cleanup();
		const original = await galleryStorage(install).imageRevision(jobId);
		if (!original) throw new Error("Missing image set");
		const { save } = await missingRetry(token);
		await save.stage(1, referencePng, info);
		// Publish a new cover while the old revision is checking its other member.
		const stat = fs.lstat;
		const paused = spyOn(fs, "lstat").mockImplementationOnce((async (
			...args: Parameters<typeof fs.lstat>
		) => {
			expect(await save.publish(3)).toBe("saved");
			await save.cleanup();
			return Reflect.apply(stat, fs, args);
		}) as typeof fs.lstat);
		const response = await Promise.resolve(
			preview(retained ? original.revision : undefined),
		).finally(() => paused.mockRestore());
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("image/webp");
		const replacement = await galleryStorage(install).imageRevision(jobId);
		if (!replacement) throw new Error("Missing replacement");
		expect(response.headers.get("x-siluet-revision")).toBe(replacement.revision);
	},
);

test("retained set checks together leave a reader for an original", async () => {
	await firstRevision();
	const retained = await galleryStorage(install).imageRevision(jobId);
	if (!retained) throw new Error("Missing image set");
	const stat = fs.lstat;
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const paused = spyOn(fs, "lstat").mockImplementation((async (
		...args: Parameters<typeof fs.lstat>
	) => {
		started.resolve();
		await release.promise;
		return Reflect.apply(stat, fs, args);
	}) as typeof fs.lstat);
	const first = preview(retained.revision);
	await started.promise;
	const second = preview(retained.revision);
	try {
		// Give the second check a turn, then request an original that needs no filesystem I/O.
		await Bun.sleep(30);
		const original = gallery.openImage(jobId, signal, 3);
		expect(await Promise.race([original, Bun.sleep(1000)])).toBeNull();
	} finally {
		paused.mockRestore();
		release.resolve();
		for (const result of await Promise.all([first, second])) expect(result.status).toBe(204);
	}
});

test("two first reads after a restart both record the members they verified", async () => {
	const token = await firstRevision();
	await restart();
	// The read of member 2 waits at its first check while a read of member 1 finishes first.
	const second = join(directory, memberName(jobId, token, 2));
	const original = fs.lstat;
	const started = Promise.withResolvers<void>();
	const proceed = Promise.withResolvers<void>();
	const paused = spyOn(fs, "lstat").mockImplementation((async (
		...args: Parameters<typeof fs.lstat>
	) => {
		if (sameFile(args[0], second)) {
			started.resolve();
			await proceed.promise;
		}
		return Reflect.apply(original, fs, args);
	}) as typeof fs.lstat);
	try {
		const reading = read(2);
		await started.promise;
		expect(await read(1)).toEqual(bytes[0]);
		proceed.resolve();
		expect(await reading).toEqual(bytes[1]);
	} finally {
		proceed.resolve();
		paused.mockRestore();
	}
	// A same-size rewrite of member 2 is caught by a read of the cover.
	await Bun.sleep(20);
	await writeFile(second, Buffer.alloc(bytes[1].length));
	expect(await read()).toBeNull();
	expect((await gallery.get(jobId))?.available).toBe(false);
});

test("a HEAD of a cached member reads no bytes until its identity changes", async () => {
	const token = await firstRevision();
	const probe = await open(join(directory, memberName(jobId, token, 1)));
	const prototype = Object.getPrototypeOf(probe) as FileHandle;
	await probe.close();
	const reads = spyOn(prototype, "read");
	try {
		expect(await gallery.headImage(jobId, signal, 2)).toEqual({
			mime: "image/jpeg",
			size: bytes[1].length,
		});
		expect(reads).not.toHaveBeenCalled();
		await Bun.sleep(20);
		await writeFile(join(directory, memberName(jobId, token, 1)), bytes[0]);
		expect(await gallery.headImage(jobId, signal, 2)).not.toBeNull();
		expect(reads).toHaveBeenCalled();
	} finally {
		reads.mockRestore();
	}
});

test("Remove concurrent with a read serves nothing and evicts the set", async () => {
	const token = await firstRevision();
	await restart();
	const probe = await open(join(directory, memberName(jobId, token, 1)));
	const prototype = Object.getPrototypeOf(probe) as FileHandle;
	await probe.close();
	const original = prototype.read;
	const started = Promise.withResolvers<void>();
	const proceed = Promise.withResolvers<void>();
	const paused = spyOn(prototype, "read").mockImplementationOnce(async function (
		this: FileHandle,
		...args: unknown[]
	) {
		started.resolve();
		await proceed.promise;
		return Reflect.apply(original, this, args);
	});
	try {
		const reading = gallery.openImage(jobId, signal, 1).catch(() => null);
		await started.promise;
		const removing = gallery.remove(jobId);
		proceed.resolve();
		const image = await reading;
		image?.release();
		expect(image).toBeNull();
		expect(await removing).toBe(true);
	} finally {
		paused.mockRestore();
	}
	expect(await files()).toEqual([]);
	expect(await gallery.get(jobId)).toBeNull();
});

test("a delayed read of a retired revision keeps the replacement's verified cache", async () => {
	const first = await firstRevision();
	// The stale read of member 1 lstat-checks cached member 2 first; that check waits.
	const retired = join(directory, memberName(jobId, first, 2));
	const original = fs.lstat;
	const started = Promise.withResolvers<void>();
	const proceed = Promise.withResolvers<void>();
	const paused = spyOn(fs, "lstat").mockImplementation((async (
		...args: Parameters<typeof fs.lstat>
	) => {
		if (sameFile(args[0], retired)) {
			started.resolve();
			await proceed.promise;
		}
		return Reflect.apply(original, fs, args);
	}) as typeof fs.lstat);
	let token: string;
	try {
		const stale = gallery.openImage(jobId, signal, 1).catch(() => null);
		await started.promise;
		// Remove, then Download again publishes a whole new revision and seeds its cache.
		expect(await gallery.remove(jobId)).toBe(true);
		expect(await saveIntentStore(install).retry(jobId, 1, async () => false)).toBe(true);
		token = crypto.randomUUID();
		expect(await saveIntentStore(install).claim(jobId, token, 1)).toBeDefined();
		const replacement = galleryStorage(install).imageSetAttempt(jobId, token, three);
		for (const [index, data] of bytes.entries()) await replacement.stage(index + 1, data, info);
		expect(await replacement.publish(3)).toBe("saved");
		await replacement.cleanup();
		proceed.resolve();
		const image = await stale;
		image?.release();
		expect(image).toBeNull();
	} finally {
		paused.mockRestore();
	}
	// A same-size rewrite of member 2 is still caught by a read of the cover.
	await Bun.sleep(20);
	await writeFile(join(directory, memberName(jobId, token, 2)), Buffer.alloc(bytes[1].length));
	expect(await read()).toBeNull();
	expect((await gallery.get(jobId))?.available).toBe(false);
});

test("Retry missing positions carries members forward into a mixed-attempt revision", async () => {
	const first = await firstRevision();
	const { token, save } = await missingRetry(first);
	await save.stage(3, bytes[2], info);
	expect(await save.publish(3)).toBe("saved");
	await save.cleanup();
	expect(await members()).toEqual([
		{ position: 1, state: "saved", reason: null, writing: first },
		{ position: 2, state: "saved", reason: null, writing: first },
		{ position: 3, state: "saved", reason: null, writing: token },
	]);
	expect(await gallery.get(jobId)).toMatchObject({ set: { requested: 3, saved: 3 } });
	expect(await files()).toEqual(
		[memberName(jobId, first, 1), memberName(jobId, first, 2), memberName(jobId, token, 3)].sort(),
	);
	// Startup reconciliation keeps every file the mixed revision names.
	await restart();
	for (const [index, expected] of bytes.entries()) expect(await read(index + 1)).toEqual(expected);
	expect(await files()).toHaveLength(3);
	// Whole-set Remove unlinks both attempts' files.
	expect(await gallery.remove(jobId)).toBe(true);
	expect(await files()).toEqual([]);
});

test("a replacement revision retires only the files it no longer names", async () => {
	const first = await firstRevision();
	const missing = await missingRetry(first);
	await missing.save.stage(3, bytes[2], info);
	expect(await missing.save.publish(3)).toBe("saved");
	await missing.save.cleanup();
	// Damage member 3, then Retry download replaces the whole set.
	await writeFile(join(directory, memberName(jobId, missing.token, 3)), Buffer.alloc(10));
	expect(await read(3)).toBeNull();
	expect(await saveIntentStore(install).retry(jobId, 1, async () => false)).toBe(true);
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(jobId, token, 1)).toBeDefined();
	const replacement = galleryStorage(install).imageSetAttempt(jobId, token, three);
	for (const [index, data] of bytes.entries()) await replacement.stage(index + 1, data, info);
	expect(await replacement.publish(3)).toBe("saved");
	await replacement.cleanup();
	expect(await files()).toEqual(
		[1, 2, 3].map((position) => memberName(jobId, token, position)).sort(),
	);
	for (const [index, expected] of bytes.entries()) expect(await read(index + 1)).toEqual(expected);
});

test("retry C committing before retry B's cleanup keeps B's carried file", async () => {
	// The first revision saves position 1; positions 2 and 3 stay unavailable.
	const first = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(jobId, first, 0)).toBeDefined();
	const save = galleryStorage(install).imageSetAttempt(jobId, first, three);
	await save.stage(1, bytes[0], info);
	for (const position of [2, 3])
		save.settle({ position, state: "unavailable", reason: "transfer" });
	expect(await save.publish(3)).toBe("saved");
	await save.cleanup();
	// B saves position 3; its cleanup waits.
	const b = await missingRetry(first);
	b.save.settle({ position: 2, state: "unavailable", reason: "transfer" });
	await b.save.stage(3, bytes[2], info);
	expect(await b.save.publish(3)).toBe("saved");
	// C carries B's file forward and commits first.
	const c = await missingRetry(b.token);
	await c.save.stage(2, bytes[1], info);
	expect(await c.save.publish(3)).toBe("saved");
	await c.save.cleanup();
	await b.save.cleanup();
	expect(await members()).toEqual([
		{ position: 1, state: "saved", reason: null, writing: first },
		{ position: 2, state: "saved", reason: null, writing: c.token },
		{ position: 3, state: "saved", reason: null, writing: b.token },
	]);
	expect(await files()).toEqual(
		[
			memberName(jobId, first, 1),
			memberName(jobId, c.token, 2),
			memberName(jobId, b.token, 3),
		].sort(),
	);
	for (const [index, expected] of bytes.entries()) expect(await read(index + 1)).toEqual(expected);
});

test("a missing-position retry that loses its fence leaves the revision and deletes only its files", async () => {
	const first = await firstRevision();
	const stale = await missingRetry(first);
	await stale.save.stage(3, bytes[2], info);
	// Another revision commits first.
	await install.use((db) =>
		db.run(sql`UPDATE gallery_image SET set_attempt=${crypto.randomUUID()} WHERE job_id=${jobId}`),
	);
	expect(await stale.save.publish(3)).toBe("fenced");
	await stale.save.cleanup();
	await install.use((db) =>
		db.run(sql`UPDATE gallery_image SET set_attempt=${first} WHERE job_id=${jobId}`),
	);
	expect(await files()).toEqual(
		[1, 2].map((position) => memberName(jobId, first, position)).sort(),
	);
	expect(await read(1)).toEqual(bytes[0]);
});

test("N = 3: ambiguous commit keeps every member, a lost fence and a crash leave no files", async () => {
	// Ambiguous commit: the transaction commits, then the reply is lost.
	const token = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(jobId, token, 0)).toBeDefined();
	let failReply = true;
	const lossy: RuntimeInstallation = {
		...install,
		async use(work) {
			const result = await install.use(work);
			if (failReply && String(work).includes("transaction")) {
				failReply = false;
				throw new Error("Commit reply lost");
			}
			return result;
		},
	};
	const save = galleryStorage(lossy).imageSetAttempt(jobId, token, three);
	for (const [index, data] of bytes.entries()) await save.stage(index + 1, data, info);
	expect(await save.publish(3)).toBe("saved");
	await save.cleanup();
	expect(await files()).toHaveLength(3);
	for (const [index, expected] of bytes.entries()) expect(await read(index + 1)).toEqual(expected);

	// Lost fence: Remove holds the job before publication.
	expect(await gallery.remove(jobId)).toBe(true);
	await install.use((db) => db.run(sql`UPDATE image_job SET save_hold=NULL, save_due=0`));
	const fenced = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(jobId, fenced, 0)).toBeDefined();
	const loser = galleryStorage(install).imageSetAttempt(jobId, fenced, three);
	for (const [index, data] of bytes.entries()) await loser.stage(index + 1, data, info);
	await install.use((db) => db.run(sql`UPDATE image_job SET save_attempt=NULL`));
	expect(await loser.publish(3)).toBe("fenced");
	await loser.cleanup();
	expect(await files()).toEqual([]);

	// Crash after two renames: startup sweeps staged and unindexed final files.
	const crashed = crypto.randomUUID();
	for (const position of [1, 2])
		await writeFile(join(directory, `${memberName(jobId, crashed, position)}.part`), "x");
	await rename(
		join(directory, `${memberName(jobId, crashed, 1)}.part`),
		join(directory, memberName(jobId, crashed, 1)),
	);
	await restart();
	expect(await files()).toEqual([]);
});

test("Retry missing positions keeps the set's saved time and place in Gallery", async () => {
	try {
		setSystemTime(new Date(1_000_000));
		const first = await firstRevision();
		expect(await gallery.get(jobId)).toMatchObject({ savedAt: 1_000_000 });
		setSystemTime(new Date(2_000_000));
		const { save } = await missingRetry(first);
		await save.stage(3, bytes[2], info);
		expect(await save.publish(3)).toBe("saved");
		await save.cleanup();
		expect(await gallery.get(jobId)).toMatchObject({
			savedAt: 1_000_000,
			set: { requested: 3, saved: 3 },
		});
	} finally {
		setSystemTime();
	}
});

test.each(["mode", "replacement", "replacement after rehash"])(
	"a cached sibling change (%s) during export leaves the set retryable",
	async (change) => {
		const token = await firstRevision();
		await read(2);
		const sibling = join(directory, memberName(jobId, token, 2));
		await Bun.sleep(20);
		if (change === "replacement after rehash") await fs.chmod(sibling, 0o400);
		const stat = fs.lstat;
		let count = 0;
		using _paused = spyOn(fs, "lstat").mockImplementation((async (
			...args: Parameters<typeof fs.lstat>
		) => {
			if (sameFile(args[0], sibling) && ++count === 2) {
				if (change === "mode") await fs.chmod(sibling, 0o400);
				else {
					const replacement = join(directory, "replacement");
					await writeFile(replacement, bytes[1]);
					await rename(replacement, sibling);
				}
			}
			return Reflect.apply(stat, fs, args);
		}) as typeof fs.lstat);
		await expect(gallery.exportOriginal(jobId, signal, 1)).rejects.toThrow(
			"changed during verification",
		);
		expect((await gallery.exportOriginal(jobId, signal, 1))?.path).toBeString();
		expect(await read(2)).toEqual(bytes[1]);
	},
);

test("a pair marker hides a committed set but keeps its files through recovery", async () => {
	const token = await firstRevision();
	const storage = galleryStorage(install);
	const source = await storage.exportSource(jobId, signal, 1);
	if (!source) throw new Error("Missing export");
	await install.use((db) =>
		db.run(sql`UPDATE image_job SET binding='original-shared-pair-damaged' WHERE id=${jobId}`),
	);
	expect(await storage.setHeader(jobId)).toBeUndefined();
	await source.unavailable();
	await restart();
	expect(await read(1)).toBeNull();
	await install.use((db) => db.run(sql`UPDATE image_job SET binding='binding' WHERE id=${jobId}`));
	expect((await galleryStorage(install).setHeader(jobId))?.setAttempt).toBe(token);
	expect(await read(1)).toEqual(bytes[0]);
});
