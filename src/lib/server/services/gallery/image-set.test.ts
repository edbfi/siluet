import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import {
	chmod,
	type FileHandle,
	open,
	readdir,
	rename,
	rm,
	truncate,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import type { InstallationTransaction, StudioDatabase } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { klingPairSave } from "../queue/contract";
import { fileIdentity } from "./file-integrity";
import { createGallery } from "./gallery";
import { memberName } from "./image-set";
import { originalStorage } from "./original-storage";
import { galleryStorage } from "./storage";
import { UnsupportedGalleryFormat, UnsupportedGalleryImage } from "./verify-image";

const jobId = "1de7b3ff-83f4-4a46-8825-f4af84972a1e";
const setPositions = [1, 2] as const;
const png = { mime: "image/png", width: 2048, height: 2048 } as const;
const first = Buffer.from("first panel");
const second = Buffer.from("other panel");
const signal = new AbortController().signal;
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
let directory: string;
let install: RuntimeInstallation;
let gallery: ReturnType<typeof createGallery>;

beforeEach(async () => {
	directory = await createOwnerDirectory();
	install = await openRuntimeInstallation(directory);
	await providerStore(install).save("poyo", "fixture-key", 0, true, 0);
	await install.use((db) =>
		db.run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,operation,created_at,save_due)
		VALUES (${jobId},'binding','poyo',1,'{}','completed','kling-4.0-image','sequential-image-set',0,0)`),
	);
	gallery = createGallery(install);
});
afterEach(async () => {
	await install?.close();
	await rm(directory, { recursive: true, force: true });
});

const files = async () =>
	(await readdir(directory)).filter((name) => name.startsWith("gallery-set-"));
async function attempt() {
	const id = crypto.randomUUID();
	expect(await saveIntentStore(install).claim(jobId, id, 0)).toBeDefined();
	return galleryStorage(install).imageSetAttempt(jobId, id, klingPairSave);
}
async function expectPanel(position: 1 | 2 | undefined, bytes: Buffer) {
	const panel = await gallery.openImage(jobId, signal, position);
	try {
		expect(panel?.bytes).toEqual(bytes);
	} finally {
		panel?.release();
	}
}

test("one manifest publishes both verified members and invalidates the cover on second-member corruption", async () => {
	const save = await attempt();
	await save.stage(1, first, png);
	expect(await gallery.openImage(jobId, signal)).toBeNull();
	await save.stage(2, second, png);
	expect(await save.publish(2)).toBe("saved");
	await save.cleanup();
	expect(await files()).toHaveLength(2);
	expect(
		await install.use((db) =>
			db.all(sql`SELECT position,digest FROM gallery_member ORDER BY position`),
		),
	).toEqual([
		{ position: 1, digest: digest(first) },
		{ position: 2, digest: digest(second) },
	]);
	expect(await gallery.list()).toHaveLength(1);
	await expectPanel(undefined, first);
	await expectPanel(1, first);
	await expectPanel(2, second);
	expect(await gallery.exportOriginal(jobId, signal)).toBeNull();
	const exported = await gallery.exportOriginal(jobId, signal, 2);
	if (!exported) throw new Error("Missing exported panel.");
	expect(exported.path).toContain("-panel-2-");
	expect(await fs.readFile(exported.path)).toEqual(second);
	expect(await gallery.exportOriginal(jobId, signal, 3)).toBeNull();
	const panelTwo = (await files()).find((name) => name.endsWith("-2"));
	if (!panelTwo) throw new Error("Missing second panel.");
	await writeFile(join(directory, panelTwo), Buffer.alloc(second.length));
	expect(await gallery.openImage(jobId, signal, 1)).toBeNull();
	expect(await gallery.openImage(jobId, signal, 2)).toBeNull();
	expect(await gallery.openImage(jobId, signal)).toBeNull();
	expect((await gallery.get(jobId))?.available).toBe(false);
	expect(await gallery.remove(jobId)).toBe(true);
	expect(await files()).toEqual([]);
	expect(await install.use((db) => db.all(sql`SELECT * FROM gallery_member`))).toEqual([]);
});

test("set publication records the verified identity for new and recovered hard links", async () => {
	const token = crypto.randomUUID();
	await saveIntentStore(install).claim(jobId, token, 0);
	const originals = originalStorage(install);
	const save = galleryStorage(install).imageSetAttempt(jobId, token, klingPairSave);
	for (const position of setPositions) {
		const bytes = position === 1 ? first : second;
		const path = join(directory, `capture-${crypto.randomUUID()}.part`);
		await writeFile(path, bytes);
		const member = { position, size: bytes.length, digest: digest(bytes) };
		await originals.publish(
			{ jobId, position, attempt: token, kind: "image" },
			{ path, ...member },
		);
		const captured = await originals.get(jobId, position);
		if (!captured) throw new Error("Missing captured member.");
		await originals.classify(captured.revision, { classification: "verified" });
		// A crash after linking can leave a private file at both names.
		if (position === 2)
			await fs.link(captured.path, join(directory, memberName(jobId, token, position)));
		const source = await originals.get(jobId, position);
		if (!source) throw new Error("Missing verified member.");
		save.captured({ ...member, ...png, state: "saved", writingAttempt: token }, source);
	}
	expect(await save.publish(2)).toBe("saved");
	await save.cleanup();
	// Inspect the stored rows before a get() can rehash and repair stale identities.
	const rows = await originals.list(jobId);
	expect(rows).toHaveLength(2);
	for (const position of setPositions) {
		const row = rows[position - 1];
		const preview = join(directory, memberName(jobId, token, position));
		for (const path of [row.path, preview])
			expect(row.file_identity).toBe(fileIdentity(await fs.lstat(path, { bigint: true })));
	}
});

test("Remove fences a staged attempt and leaves no partial files", async () => {
	const save = await attempt();
	await save.stage(1, first, png);
	await gallery.remove(jobId);
	await save.stage(2, second, png);
	expect(await save.publish(2)).toBe("fenced");
	await save.cleanup();
	expect(await files()).toEqual([]);
	expect(await gallery.list()).toEqual([]);
});

async function stashedPair(storage: RuntimeInstallation = install, now = 0) {
	const id = crypto.randomUUID();
	const saves = saveIntentStore(install);
	expect(await saves.claim(jobId, id, now)).toBeDefined();
	const save = galleryStorage(storage).imageSetAttempt(jobId, id, klingPairSave);
	await save.stage(1, first, png);
	await save.stage(2, second, png);
	return { save, id, saves };
}

test("a failed first stage leaves no tile or files", async () => {
	const save = await attempt();
	try {
		await save.stage(1, first, png);
		await expect(save.stage(2, second, { ...png, mime: "image/jpeg" })).rejects.toThrow();
	} finally {
		await save.cleanup();
	}
	expect(await files()).toEqual([]);
	expect(await gallery.get(jobId)).toBeNull();
});

test("a JPEG staged into the PNG-only series is refused as a type, and an oversized PNG as a profile", async () => {
	const save = await attempt();
	try {
		await expect(save.stage(1, first, { ...png, mime: "image/jpeg" })).rejects.toBeInstanceOf(
			UnsupportedGalleryFormat,
		);
		const wide = save.stage(1, first, { ...png, width: 16_384 });
		await expect(wide).rejects.toBeInstanceOf(UnsupportedGalleryImage);
		await expect(wide).rejects.not.toBeInstanceOf(UnsupportedGalleryFormat);
	} finally {
		await save.cleanup();
	}
	expect(await files()).toEqual([]);
});

test("an error between the first rename and commit cannot publish, and its delayed cleanup leaves a later winner intact", async () => {
	const renamed = Promise.withResolvers<void>();
	const cleanupAllowed = Promise.withResolvers<void>();
	let intercept = true;
	const delayed: RuntimeInstallation = {
		...install,
		async use(work) {
			const operation = install.use(work);
			if (!intercept) return operation;
			intercept = false;
			try {
				return await operation;
			} catch (error) {
				renamed.resolve();
				await cleanupAllowed.promise;
				throw error;
			}
		},
	};
	const loser = await stashedPair(delayed);
	const secondPart = (await files()).find((name) => name.endsWith("-2.part"));
	if (!secondPart) throw new Error("Second stage missing.");
	await rm(join(directory, secondPart));
	const failing = loser.save.publish(2).finally(() => loser.save.cleanup());
	try {
		await renamed.promise;
		expect(await files()).toEqual([memberName(jobId, loser.id, 1)]);
		expect(await gallery.get(jobId)).toBeNull();
		await loser.saves.release(jobId, loser.id);
		const winner = await stashedPair();
		expect(await winner.save.publish(2)).toBe("saved");
		await winner.save.cleanup();
		cleanupAllowed.resolve();
		await expect(failing).rejects.toThrow();
		expect((await files()).sort()).toEqual(
			setPositions.map((position) => memberName(jobId, winner.id, position)),
		);
		await expectPanel(1, first);
		await expectPanel(2, second);
	} finally {
		cleanupAllowed.resolve();
		await failing.catch(() => {});
	}
});

function transactionFault(stage: "before" | "after") {
	let used = false;
	return {
		...install,
		use<T>(work: (db: StudioDatabase) => Promise<T>) {
			return install.use((db) =>
				work(
					new Proxy(db, {
						get(target, property, receiver) {
							if (property !== "transaction" || used)
								return Reflect.get(target, property, receiver);
							used = true;
							return async (run: (tx: InstallationTransaction) => Promise<T>) => {
								await db.transaction(
									async (tx) => {
										await run(tx);
										if (stage === "before") throw new Error("Commit interrupted.");
									},
									{ behavior: "immediate" },
								);
								throw new Error("Commit acknowledgement lost.");
							};
						},
					}),
				),
			);
		},
	} satisfies RuntimeInstallation;
}

test("failure after both renames but before commit rolls back the manifest and clears both paths", async () => {
	const { save } = await stashedPair(transactionFault("before"));
	await expect(save.publish(2)).rejects.toThrow("Commit interrupted");
	expect(await files()).toHaveLength(2);
	expect(await gallery.get(jobId)).toBeNull();
	await save.cleanup();
	expect(await files()).toEqual([]);
});

test("the committed manifest preserves both bytes if the publication returns an error", async () => {
	const { save, id } = await stashedPair(transactionFault("after"));
	expect(await save.publish(2)).toBe("saved");
	await save.cleanup();
	expect((await files()).sort()).toEqual(
		setPositions.map((position) => memberName(jobId, id, position)),
	);
	await expectPanel(undefined, first);
	await expectPanel(1, first);
	await expectPanel(2, second);
});

test.each(["before", "after"] as const)(
	"startup resolves cleanup when the database goes offline %s commit",
	async (stage) => {
		const faulty = transactionFault(stage);
		let offline = false;
		const interrupted: RuntimeInstallation = {
			...faulty,
			async use(work) {
				if (offline) throw new Error("Database unavailable.");
				try {
					return await faulty.use(work);
				} catch (error) {
					offline = true;
					throw error;
				}
			},
		};
		const { save, id } = await stashedPair(interrupted);
		const paths = setPositions.map((position) => memberName(jobId, id, position));
		await expect(save.publish(2)).rejects.toThrow(
			stage === "before" ? "Commit interrupted" : "Commit acknowledgement lost",
		);
		await save.cleanup();
		expect((await files()).sort()).toEqual(paths);

		await install.close();
		install = await openRuntimeInstallation(directory);
		gallery = createGallery(install);
		await gallery.recover();
		if (stage === "before") {
			expect(await files()).toEqual([]);
			expect(await gallery.get(jobId)).toBeNull();
		} else {
			expect((await files()).sort()).toEqual(paths);
			await expectPanel(1, first);
			await expectPanel(2, second);
		}
	},
);

test("key replacement fences the full pair before publication", async () => {
	const { save } = await stashedPair();
	await providerStore(install).save("poyo", "fixture-new-key", 0, true, 1);
	expect(await save.publish(2)).toBe("fenced");
	await save.cleanup();
	expect(await files()).toEqual([]);
	expect(await gallery.get(jobId)).toBeNull();
});

test("startup sweeps a crashed staged and renamed member, counts one try, then saves a whole retry", async () => {
	const { id } = await stashedPair();
	const path = join(directory, memberName(jobId, id, 1));
	await rename(`${path}.part`, path);
	await install.close();
	install = await openRuntimeInstallation(directory);
	gallery = createGallery(install);
	await gallery.recover();
	const saves = saveIntentStore(install);
	await saves.recoverCrashed(0, [0, 0]);
	expect(await files()).toEqual([]);
	expect(await gallery.get(jobId)).toBeNull();
	expect(
		await install.use((db) =>
			db.get(sql`SELECT save_tries, save_attempt FROM image_job WHERE id=${jobId}`),
		),
	).toEqual({ save_tries: 1, save_attempt: null });
	const retry = await stashedPair();
	expect(await retry.save.publish(2)).toBe("saved");
	await retry.save.cleanup();
	await expectPanel(1, first);
	await expectPanel(2, second);
});

test("a temporary filesystem read failure leaves the saved pair available", async () => {
	const { id, save } = await stashedPair();
	expect(await save.publish(2)).toBe("saved");
	await save.cleanup();
	const probe = await open(join(directory, memberName(jobId, id, 1)));
	const prototype = Object.getPrototypeOf(probe);
	await probe.close();
	const failure = Object.assign(new Error("Temporary filesystem error"), { code: "EIO" });
	const read = spyOn(prototype, "read").mockRejectedValueOnce(failure);
	try {
		await expect(gallery.openImage(jobId, signal)).rejects.toThrow("Temporary filesystem error");
	} finally {
		read.mockRestore();
	}
	await expectPanel(1, first);
	await expectPanel(2, second);
});

test.each(["open", "lstat"] as const)(
	"a temporary permission failure at %s leaves the saved pair available",
	async (operation) => {
		const { save } = await stashedPair();
		expect(await save.publish(2)).toBe("saved");
		await save.cleanup();
		const failure = Object.assign(new Error("Temporary permission failure"), { code: "EACCES" });
		const access = spyOn(fs, operation).mockRejectedValueOnce(failure);
		try {
			// A read opens the selected member; a HEAD lstat-checks every verified member.
			const check =
				operation === "open"
					? gallery.openImage(jobId, signal, 1)
					: gallery.headImage(jobId, signal);
			await expect(check).rejects.toThrow("Temporary permission failure");
		} finally {
			access.mockRestore();
		}
		expect((await gallery.get(jobId))?.available).toBe(true);
		await expectPanel(1, first);
		await expectPanel(2, second);
	},
);

async function changeDuringMemberCheck(
	path: string,
	operation: "read" | "close",
	change: () => Promise<void>,
) {
	const probe = await open(path);
	const prototype = Object.getPrototypeOf(probe) as FileHandle;
	await probe.close();
	const original = prototype[operation];
	return spyOn(prototype, operation).mockImplementationOnce(async function (
		this: FileHandle,
		...args: unknown[]
	) {
		await change();
		return Reflect.apply(original, this, args);
	});
}

test.each(["read", "close"] as const)(
	"a metadata change at %s refuses the current read and leaves the pair available",
	async (operation) => {
		const { id, save } = await stashedPair();
		expect(await save.publish(2)).toBe("saved");
		await save.cleanup();
		const path = join(directory, memberName(jobId, id, 1));
		const change = await changeDuringMemberCheck(path, operation, async () => {
			// Some filesystems give adjacent operations the same timestamp.
			await Bun.sleep(20);
			await chmod(path, 0o400);
		});
		try {
			await expect(gallery.openImage(jobId, signal, 1)).rejects.toThrow(
				"The saved image set changed during verification.",
			);
		} finally {
			change.mockRestore();
		}
		expect((await gallery.get(jobId))?.available).toBe(true);
		await expectPanel(1, first);
		await expectPanel(2, second);
	},
);

test("an early EOF during a size change leaves the saved pair available for another read", async () => {
	const { id, save } = await stashedPair();
	expect(await save.publish(2)).toBe("saved");
	await save.cleanup();
	const path = join(directory, memberName(jobId, id, 1));
	const change = await changeDuringMemberCheck(path, "read", () => truncate(path, 0));
	try {
		await expect(gallery.openImage(jobId, signal, 1)).rejects.toThrow(
			"The saved image set changed during verification.",
		);
	} finally {
		change.mockRestore();
	}
	await writeFile(path, first);
	expect((await gallery.get(jobId))?.available).toBe(true);
	await expectPanel(1, first);
	await expectPanel(2, second);
});

test.each([
	["removed", (path: string) => rm(path)],
	[
		"replaced",
		async (path: string) => {
			const replacement = join(directory, "replacement");
			await writeFile(replacement, Buffer.alloc(second.length));
			await rename(replacement, path);
		},
	],
	["resized", (path: string) => truncate(path, second.length - 1)],
] as const)(
	"a panel %s before the final path check makes the whole pair unavailable",
	async (_operation, invalidate) => {
		const { id, save } = await stashedPair();
		expect(await save.publish(2)).toBe("saved");
		await save.cleanup();
		const path = join(directory, memberName(jobId, id, 2));
		const change = await changeDuringMemberCheck(path, "close", () => invalidate(path));
		try {
			expect(await gallery.openImage(jobId, signal, 1)).toBeNull();
		} finally {
			change.mockRestore();
		}
		expect(
			await install.use((db) => db.get(sql`SELECT state FROM gallery_image WHERE job_id=${jobId}`)),
		).toEqual({ state: "unavailable" });
		expect(await gallery.openImage(jobId, signal, 2)).toBeNull();
	},
);

test("a socket replacing a saved panel invalidates the pair on the first private read", async () => {
	const { id, save } = await stashedPair();
	expect(await save.publish(2)).toBe("saved");
	await save.cleanup();
	// Bind under a short name because the final member name exceeds the Unix socket path limit.
	const path = join(directory, "s");
	const socket = Bun.listen({ unix: path, socket: { data() {} } });
	try {
		await rename(path, join(directory, memberName(jobId, id, 2)));
		expect(await gallery.openImage(jobId, signal, 1)).toBeNull();
		expect(
			await install.use((db) => db.get(sql`SELECT state FROM gallery_image WHERE job_id=${jobId}`)),
		).toEqual({ state: "unavailable" });
	} finally {
		socket.stop(true);
	}
});

test("a missing member makes both routes unavailable, and startup completes an interrupted Remove", async () => {
	const { save, id } = await stashedPair();
	expect(await save.publish(2)).toBe("saved");
	await save.cleanup();
	await rm(join(directory, memberName(jobId, id, 2)));
	expect(await gallery.headImage(jobId, signal)).toBeNull();
	expect(await gallery.openImage(jobId, signal, 1)).toBeNull();
	expect(await gallery.openImage(jobId, signal, 2)).toBeNull();
	await install.use((db) =>
		db.run(sql`UPDATE gallery_image SET state='deleting' WHERE job_id=${jobId}`),
	);
	await install.close();
	install = await openRuntimeInstallation(directory);
	gallery = createGallery(install);
	await gallery.recover();
	expect(await files()).toEqual([]);
	expect(await gallery.get(jobId)).toBeNull();
	expect(await install.use((db) => db.all(sql`SELECT * FROM gallery_member`))).toEqual([]);
});

test("a manual retry replaces an unavailable manifest and retires its whole attempt", async () => {
	const original = await stashedPair();
	expect(await original.save.publish(2)).toBe("saved");
	await original.save.cleanup();
	await rm(join(directory, memberName(jobId, original.id, 2)));
	expect(await gallery.openImage(jobId, signal)).toBeNull();
	expect(await original.saves.retry(jobId, 0, async () => false)).toBe(true);
	const token = crypto.randomUUID();
	expect(await original.saves.claim(jobId, token, 0)).toBeDefined();
	expect(await original.saves.defer(jobId, token, 30_000, 1)).toBe("done");
	expect(await original.saves.retry(jobId, 1, async () => false)).toBe(false);
	expect(await original.saves.pendingSaves(1)).toEqual([]);
	expect(await original.saves.pendingSaves(30_000)).toMatchObject([
		{ id: jobId, save_tries: 1, save_due: 30_000 },
	]);
	const winner = await stashedPair(install, 30_000);
	expect(await winner.save.publish(2)).toBe("saved");
	await winner.save.cleanup();
	expect((await files()).sort()).toEqual(
		setPositions.map((position) => memberName(jobId, winner.id, position)),
	);
	await expectPanel(1, first);
	await expectPanel(2, second);
});

test("a confirmed replacement with a lost commit reply retires the old pair before Remove", async () => {
	const original = await stashedPair();
	expect(await original.save.publish(2)).toBe("saved");
	await original.save.cleanup();
	await writeFile(join(directory, memberName(jobId, original.id, 2)), Buffer.alloc(second.length));
	expect(await gallery.openImage(jobId, signal)).toBeNull();
	expect(await original.saves.retry(jobId, 0, async () => false)).toBe(true);

	const replacement = await stashedPair(transactionFault("after"));
	expect(await replacement.save.publish(2)).toBe("saved");
	await replacement.save.cleanup();
	await expectPanel(1, first);
	await expectPanel(2, second);
	expect(await gallery.remove(jobId)).toBe(true);
	expect(await files()).toEqual([]);
});
