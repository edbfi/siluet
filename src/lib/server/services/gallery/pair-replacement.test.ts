import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { originalName } from "../../db/gallery-original";
import { stagingWriters } from "../../db/gallery-staging";
import { reopenedPairs } from "../../db/pair-recovery";
import { pairRemoval } from "../../db/pair-removal";
import { completedRemoval, pendingRemoval } from "../../db/pair-removal-receipt";
import { pairRetirements } from "../../db/pair-retirement";
import { providerKeyFilename, TemporaryProviderKeyError } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { setup } from "../jobs/pair-handoff.fixture";
import { jpeg } from "../media-cleanup/original.fixture";
import { capture } from "../queue/contracts/original-delivery";
import { fileIdentity } from "./file-integrity";
import { createGallery } from "./gallery";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { pairVerification } from "./pair-verification";
import { createSlots } from "./slots";

const frame = await jpeg();
const transport = (bytes: Buffer) => ({
	resolve: async () => "93.184.216.34",
	request: async () => new Response(new Uint8Array(bytes)),
});
const state = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.get(
			sql`SELECT m.outcome,m.due,m.tries,m.hold,m.revision,m.attempt,json_extract(m.details,'$.retryUntil') AS cutoff,s.bytes,s.attempt AS charged FROM gallery_pair_member m LEFT JOIN gallery_staging s ON m.position=s.media_position AND s.job_id=m.job_id WHERE m.position=2`,
		),
	);

async function replacement(f: DeliveryFixture) {
	const h = await setup(f);
	const { controls } = h;
	await h.refresh();
	expect(await h.jobs.capturePair?.(await h.claim(2), transport(frame.subarray(0, -2)))).toBe(
		"saved",
	);
	const [prior] = await originalStorage(f.db).list(h.id);
	const local = pairVerification(
		f.db,
		() => controls.enabled,
		() => controls.time,
		createSlots(1),
	);
	await local.finish((await local.pending())[0], new AbortController().signal);
	await f.db.use(async (db) => {
		await db.run(
			sql`UPDATE gallery_pair_member SET due=${controls.time + 30000},hold=NULL,details=${JSON.stringify({ retryUntil: controls.expiry, previousRevision: prior.revision })} WHERE position=2`,
		);
		await db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES(${h.id},2)`);
	});
	await h.reopen();
	await h.jobs.recoverPair?.(h.id);
	controls.time += 15000;
	const claim = () => h.claim(2, (n) => n === 2, prior.revision);
	return { h, prior, claim };
}

test("a recovery without the replacement frame keeps the shorter deadline on the damaged prior", async () => {
	await using f = await openDelivery();
	const { h } = await replacement(f);
	await h.reopen();
	h.controls.expiry -= 60000;
	h.controls.item = { url: h.controls.item.url };
	await h.jobs.recoverPair?.(h.id);
	expect(await state(f)).toMatchObject({
		outcome: "damaged",
		hold: "failed",
		due: null,
		bytes: null,
		cutoff: h.controls.expiry,
	});
	await h.jobs.close();
});

test("a replacement binds the prior through claim, capture and release and leaves one exact logical charge", async () => {
	await using f = await openDelivery();
	const { h, prior, claim } = await replacement(f);
	await expect(h.claim(2, (n) => n === 2)).rejects.toThrow("missing claim");
	const writer = await claim();
	expect(writer.previousRevision).toBe(prior.revision);
	expect(await h.saves.releasePairStaged({ ...writer, previousRevision: "a".repeat(32) })).toBe(
		false,
	);
	expect(await h.jobs.capturePair?.(writer, transport(frame))).toBe("saved");
	expect(await h.saves.releasePairStaged(writer)).toBe(false);
	const [candidate] = await pairVerification(
		f.db,
		() => true,
		() => h.controls.time,
		createSlots(1),
	).pending();
	expect((await reopenedPairs(f.db)).find((m) => m.position === 2)?.revision).toBe(
		candidate.revision,
	);
	expect(await state(f)).toMatchObject({
		outcome: "damaged",
		hold: null,
		due: null,
		attempt: null,
		tries: 1,
		bytes: capture.bytes,
		charged: writer.token,
		cutoff: h.controls.expiry,
	});
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	expect(
		await f.db.use((db) =>
			db.all(sql`SELECT revision FROM gallery_original WHERE job_id=${h.id} AND position=2`),
		),
	).toHaveLength(2);
	await h.jobs.close();
});

test("interrupted replacement settles once before reconciling its missing prior, without losing the sibling", async () => {
	await using f = await openDelivery();
	const { h, prior, claim } = await replacement(f);
	const writer = await claim();
	await rm(prior.path);
	await originalStorage(f.db).pendingPairs(() => true);
	expect((await originalStorage(f.db).list(h.id))[0].available).toBe(1);
	expect(await state(f)).toMatchObject({ attempt: writer.token });
	expect(await h.reopen()).toBe(1);
	expect(await state(f)).toMatchObject({
		outcome: "unavailable",
		tries: 2,
		attempt: null,
		due: null,
		hold: null,
		bytes: null,
	});
	await h.jobs.recoverPair?.(h.id);
	const sibling = await h.claim(1);
	expect(await h.saves.releasePairStaged(sibling)).toBe(true);
	await h.jobs.close();
});

test.each([
	"promotion",
	"lost prior",
	"lost candidate",
	"both lost",
	"damaged survivor",
	"lost key",
	"unsupported",
	"damaged",
] as const)("replacement decision and charged retirement after %s", async (kind) => {
	await using f = await openDelivery();
	const { h, prior, claim } = await replacement(f);
	const writer = await claim();
	const bytes =
		kind === "unsupported"
			? await jpeg({ orientation: 6 })
			: kind === "damaged" || kind === "damaged survivor"
				? frame.subarray(0, -2)
				: frame;
	expect(await h.jobs.capturePair?.(writer, transport(bytes))).toBe("saved");
	const local = pairVerification(
		f.db,
		() => true,
		() => h.controls.time,
		createSlots(1),
		h.jobs.pairWorker?.readableReplacement,
	);
	const [row] = await local.pending();
	expect(row?.member.candidate?.writing_attempt).toBe(writer.token);
	const finish = () => local.finish(row, new AbortController().signal);
	if (kind === "damaged") await fs.utimes(prior.path, new Date(1), new Date(1));
	if (kind === "lost key") await rm(join(f.db.directory, providerKeyFilename));
	if (kind === "lost prior") await providerStore(f.db).remove("toapis");
	if (kind === "lost prior" || kind === "both lost" || kind === "damaged survivor")
		await rm(prior.path);
	if (kind === "lost candidate" || kind === "both lost")
		await rm(join(f.db.directory, originalName(row.revision)));
	if (kind === "promotion") {
		await f.db.use((db) =>
			db.run(
				sql`CREATE TRIGGER stop_promote AFTER UPDATE OF candidate ON gallery_original BEGIN SELECT RAISE(ABORT,'rollback'); END`,
			),
		);
		await expect(finish()).rejects.toThrow();
		expect(await local.pending()).toEqual([row]);
		await f.db.use((db) => db.run(sql`DROP TRIGGER stop_promote`));
	}
	{
		using stats = kind === "promotion" ? spyOn(fs, "lstat") : undefined;
		await finish();
		if (stats) {
			const inspected = stats.mock.calls.map(([path]) => path);
			expect(inspected).toContain(join(f.db.directory, originalName(row.revision)));
			expect(inspected).not.toContain(prior.path);
		}
	}
	if (kind === "damaged") {
		const [restored] = await originalStorage(f.db).list(h.id);
		expect(restored.revision).toBe(prior.revision);
		expect(restored.file_identity).not.toBe(prior.file_identity);
	}
	const saved = kind === "promotion" || kind === "lost prior";
	const promoted = saved || kind === "damaged survivor";
	const retired = pairRetirements(f.db, () => true);
	if (kind === "promotion") {
		const [pending] = await retired.pending();
		await f.db.use((db) =>
			db.run(
				sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at) VALUES(${h.id},'deleting','image/jpeg',1,1,1,'x',1)`,
			),
		);
		expect(await retired.pending()).toBeEmpty();
		let unlinked = false;
		await expect(
			retired.finish(
				pending,
				async () => {
					unlinked = true;
				},
				{ unchanged: async () => true },
			),
		).rejects.toThrow("Stale pair retirement");
		expect(unlinked).toBeFalse();
		await f.db.use((db) => db.run(sql`DELETE FROM gallery_image WHERE job_id=${h.id}`));
	}
	expect((await retired.pending()).map((r) => r.retirement)).toMatchObject([
		{
			kind: promoted ? "promoted" : "rejected",
			revision: promoted ? prior.revision : row.revision,
			survivor: promoted ? row.revision : prior.revision,
			token: writer.token,
		},
	]);
	expect(await h.saves.pairCleanupCharges()).toBeEmpty();
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	const outcome = {
		outcome: saved ? "saved" : kind === "both lost" ? "unavailable" : "damaged",
		hold: saved || kind === "both lost" ? null : "failed",
		revision: saved ? row.revision : null,
		tries: kind === "damaged" || kind === "damaged survivor" ? 2 : 1,
		cutoff: h.controls.expiry,
	};
	expect(await state(f)).toMatchObject({ ...outcome, bytes: capture.bytes });
	await h.reopen();
	expect(await state(f)).toMatchObject({ ...outcome, bytes: null });
	expect(await pairRetirements(f.db, () => true).pending()).toBeEmpty();
	await h.jobs.close();
});

test.each(["restored prior", "lost prior", "post-write recheck"])(
	"temporary replacement key failure during %s",
	async (kind) => {
		await using f = await openDelivery();
		const { h, prior, claim } = await replacement(f);
		expect(await h.jobs.capturePair?.(await claim(), transport(frame))).toBe("saved");
		let checks = 0;
		const local = pairVerification(
			f.db,
			() => true,
			() => h.controls.time,
			createSlots(1),
			async () => {
				if (++checks === 1 && kind === "post-write recheck") return true;
				throw new TemporaryProviderKeyError();
			},
		);
		const [row] = await local.pending();
		const before = await state(f);
		if (kind === "restored prior") await fs.utimes(prior.path, new Date(1), new Date(1));
		if (kind === "lost prior") await rm(prior.path);
		const retired = pairRetirements(f.db, () => true);
		const finish = local.finish(row, new AbortController().signal);
		if (kind === "lost prior") {
			await finish;
			expect(checks).toBe(1);
			expect(await state(f)).toMatchObject({
				outcome: "saved",
				revision: row.revision,
				bytes: capture.bytes,
			});
			expect((await retired.pending()).map((r) => r.retirement.kind)).toEqual(["promoted"]);
		} else {
			await expect(finish).rejects.toBeInstanceOf(TemporaryProviderKeyError);
			expect(checks).toBe(2);
			expect(await state(f)).toEqual(before);
			expect(await retired.pending()).toBeEmpty();
			const [pending] = await local.pending();
			if (kind === "restored prior") {
				expect(pending.member.file_identity).not.toBe(row.member.file_identity);
				expect(pending.member.file_identity).toBe(
					fileIdentity(await fs.lstat(prior.path, { bigint: true })),
				);
				expect(pending.member.candidate).toEqual(row.member.candidate);
			} else expect(pending).toEqual(row);
		}
		await h.jobs.close();
	},
);

test.each([
	["missing checker", "Missing pair replacement authority check"],
	["withdrawn key", "Pair availability was not recorded"],
	["invalid clock", "Invalid local Save time"],
] as const)("promotion rolls back on %s", async (kind, error) => {
	await using f = await openDelivery();
	const { h, claim } = await replacement(f);
	expect(await h.jobs.capturePair?.(await claim(), transport(frame))).toBe("saved");
	let checks = 0;
	const local = pairVerification(
		f.db,
		() => true,
		() => (kind === "invalid clock" ? NaN : h.controls.time),
		createSlots(1),
		kind === "missing checker" ? undefined : async () => kind !== "withdrawn key" || ++checks === 1,
	);
	const [row] = await local.pending();
	await expect(local.finish(row, new AbortController().signal)).rejects.toThrow(error);
	if (kind === "withdrawn key") expect(checks).toBe(2);
	expect(await local.pending()).toEqual([row]);
	expect(await pairRetirements(f.db, () => true).pending()).toBeEmpty();
	await h.jobs.close();
});

test.each([true, false])(
	"export pinned to damaged prior follows only its own revision through candidate retirement (promote %s)",
	async (promote) => {
		await using f = await openDelivery();
		const { h, prior, claim } = await replacement(f);
		const signal = new AbortController().signal;
		const g = createGallery(f.db, {
			offlinePair: h.jobs.pairWorker && { ...h.jobs.pairWorker, now: () => h.controls.time },
		});
		const ref = { position: 2, revision: prior.revision } as const;
		const status = async () => (await g.pairDetail?.(h.id, signal))?.jobs[1];
		const damaged = { ...ref, size: prior.size, status: "damaged", reason: "decode" } as const;
		expect(await status()).toEqual({ ...damaged, replacement: "queued" });
		const local = pairVerification(
			f.db,
			() => true,
			() => h.controls.time,
			createSlots(1),
			h.jobs.pairWorker?.readableReplacement,
		);
		const open = fs.open;
		let candidate = "";
		using _pause = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
			const file = await open(path, ...args);
			if (args[0] === "wx" && String(path).includes("/exports/.siluet-")) {
				const writer = await claim();
				expect(await status()).toEqual({ ...damaged, replacement: "active" });
				await h.jobs.capturePair?.(writer, transport(promote ? frame : frame.subarray(0, -2)));
				const [row] = await local.pending();
				candidate = row.revision;
				expect(await status()).toEqual({ ...damaged, replacement: "active" });
				if (promote) expect(await g.openPairMedia?.(h.id, 2, candidate, true, signal)).toBeNull();
				expect(
					await g.downloadCapture(h.id, { position: 2, revision: candidate }, signal),
				).toBeNull();
				await local.finish(row, signal);
				expect(await status()).toEqual(
					promote
						? {
								position: 2,
								revision: candidate,
								size: frame.length,
								status: "verified",
							}
						: damaged,
				);
				if (promote)
					expect((await g.openPairMedia?.(h.id, 2, candidate, true, signal))?.kind).toBe("head");
			}
			return file;
		});
		const result = await g.exportOriginal(h.id, signal, ref);
		expect(candidate).not.toBe("");
		const retired = promote ? ref : { position: 2, revision: candidate };
		expect(await g.downloadCapture(h.id, retired, signal)).toBeNull();
		expect(await g.exportOriginal(h.id, signal, retired)).toBeNull();
		if (promote) expect(result).toBeNull();
		else {
			if (!result) throw Error("Unchanged prior unavailable");
			expect(await fs.readFile(result.path)).toEqual(frame.subarray(0, -2));
		}
		await h.jobs.close();
	},
);

test("delivery defers loss while a replacement is active and withdraws its waiting rank after release", async () => {
	await using f = await openDelivery();
	const { h, prior, claim } = await replacement(f);
	const signal = new AbortController().signal;
	const g = createGallery(f.db, {
		offlinePair: h.jobs.pairWorker && { ...h.jobs.pairWorker, now: () => h.controls.time },
	});
	const ref = { position: 2, revision: prior.revision };
	const writer = await claim();
	await rm(prior.path);
	const frameDetail = async () => (await g.pairDetail?.(h.id, signal))?.jobs[1];
	expect(await frameDetail()).toEqual({ position: 2, status: "changed" });
	expect(await g.exportOriginal(h.id, signal, ref)).toBeNull();
	expect(await state(f)).toMatchObject({ attempt: writer.token, outcome: "damaged" });
	expect(await h.saves.releasePairStaged(writer)).toBe(true);
	expect(await g.exportOriginal(h.id, signal, ref)).toBeNull();
	expect(await frameDetail()).toEqual({ position: 2, status: "unavailable" });
	expect(await state(f)).toMatchObject({
		outcome: "unavailable",
		bytes: null,
		due: null,
		hold: null,
	});
	await h.jobs.close();
});

test.each(["candidate", "promoted", "rejected"] as const)(
	"joint removal adopts the %s charge without a second disk reservation",
	async (kind) => {
		await using f = await openDelivery();
		const { h, prior, claim } = await replacement(f);
		const writer = await claim();
		expect(await h.jobs.capturePair?.(writer, transport(frame))).toBe("saved");
		const local = pairVerification(
			f.db,
			() => true,
			() => h.controls.time,
			createSlots(1),
			h.jobs.pairWorker?.readableReplacement,
		);
		const [row] = await local.pending();
		if (kind === "rejected") await providerStore(f.db).remove("toapis");
		if (kind !== "candidate") await local.finish(row, new AbortController().signal);
		const removal = pairRemoval(f.db, () => true);
		const fence = (revision: string) => removal.fence(h.id, 2, revision, "remove-both", () => {});
		const selected = kind === "promoted" ? row.revision : prior.revision;
		expect(await fence(selected === row.revision ? prior.revision : row.revision)).toBeFalsy();
		expect(await fence(selected)).toBeTruthy();
		expect(await f.db.use(stagingWriters)).toBeEmpty();
		const charge = async () =>
			f.db.use((db) =>
				db.all(sql`SELECT media_position,bytes,attempt FROM gallery_staging WHERE job_id=${h.id}`),
			);
		const held = [{ media_position: 2, attempt: writer.token, bytes: capture.bytes }];
		expect(await charge()).toEqual(held);
		const store = originalStorage(f.db).jointRemoval(() => true);
		if (kind === "candidate") {
			using _unlink = spyOn(fs, "rm").mockRejectedValueOnce(Error("busy"));
			await expect(store.finish(h.id)).rejects.toThrow("busy");
			expect(await charge()).toEqual(held);
			using _sync = spyOn(fs, "open").mockRejectedValueOnce(Error("sync"));
			await expect(store.finish(h.id)).rejects.toThrow("sync");
			expect(await charge()).toEqual(held);
		}
		expect(await f.db.use((db) => pendingRemoval(db, h.id))).toBeTruthy();
		expect(await store.finish(h.id)).toBe("complete");
		expect(await Bun.file(prior.path).exists()).toBeFalse();
		expect(await Bun.file(join(f.db.directory, originalName(row.revision))).exists()).toBeFalse();
		expect(await f.db.use((db) => completedRemoval(db, h.id))).toBeTruthy();
		expect(await charge()).toBeEmpty();
		expect(await removal.fence(h.id, 2, selected, "retry", () => {})).toBeFalsy();
		await h.jobs.close();
	},
);

test.each(["promotion", "lost key", "both lost"])(
	"startup preserves a displaced frame that could be the last copy after %s",
	async (kind) => {
		await using f = await openDelivery();
		const { h, prior, claim } = await replacement(f);
		try {
			expect(await h.jobs.capturePair?.(await claim(), transport(frame))).toBe("saved");
			const local = pairVerification(
				f.db,
				() => true,
				() => h.controls.time,
				createSlots(1),
				h.jobs.pairWorker?.readableReplacement,
			);
			const [candidate] = await local.pending();
			const path = join(f.db.directory, originalName(candidate.revision));
			if (kind === "lost key") await rm(join(f.db.directory, providerKeyFilename));
			if (kind === "both lost") {
				await rm(prior.path);
				await rm(path);
			}
			await local.finish(candidate, new AbortController().signal);
			const before = await state(f);
			const promoted = kind === "promotion";
			const survivor = promoted ? path : prior.path;
			const displaced = promoted ? prior.path : path;
			const damaged = frame.subarray(0, -2);
			if (kind === "both lost") await fs.writeFile(displaced, frame);
			else await rm(survivor);
			await h.reopen();
			expect(await state(f)).toEqual(before);
			expect(await fs.readFile(displaced)).toEqual(promoted ? damaged : frame);
			if (kind === "both lost") {
				await fs.writeFile(displaced, "changed");
			} else {
				await fs.writeFile(survivor, promoted ? frame : damaged);
			}
			await originalStorage(f.db).recover(() => true);
			expect((await state(f))?.bytes).toBeNull();
			expect(await Bun.file(displaced).exists()).toBeFalse();
			if (kind !== "both lost") {
				const [file] = await originalStorage(f.db).list(h.id);
				expect(file.file_identity).toBe(fileIdentity(await fs.lstat(survivor, { bigint: true })));
			}
		} finally {
			await h.jobs.close();
		}
	},
);
