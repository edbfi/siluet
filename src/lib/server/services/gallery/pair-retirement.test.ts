import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { deliveryRevision } from "../../db/delivery-revision";
import { originalName, originalRecords } from "../../db/gallery-original";
import { stagingWriters } from "../../db/gallery-staging";
import { setup } from "../jobs/pair-handoff.fixture";
import { capture } from "../queue/contracts/original-delivery";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";

test("ordinary startup and replacement cleanup preserve an unbound pair tombstone, even after losing both markers", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	await h.refresh();
	const revision = "c".repeat(32);
	const path = join(f.db.directory, originalName(revision));
	await writeFile(path, "retiring");
	await f.db.use(async (db) => {
		await db.run(sql`INSERT INTO gallery_original_removal VALUES(${h.id},${revision})`);
		await db.run(sql`UPDATE image_job SET binding='lost',contract=NULL WHERE id=${h.id}`);
	});
	await h.jobs.close();
	await f.restart();
	await originalStorage(f.db).retryRetired(h.id);
	await originalRecords(f.db).finishRemoval(revision);
	expect(
		await f.db.use((db) => db.all(sql`SELECT revision FROM gallery_original_removal`)),
	).toEqual([{ revision }]);
	expect(await readFile(path, "utf8")).toBe("retiring");
});

const charges = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(
			sql`SELECT m.position,m.outcome,m.tries,s.bytes,s.attempt,json_extract(m.details,'$.retirement.revision') AS retiring FROM gallery_pair_member m LEFT JOIN gallery_staging s ON m.job_id=s.job_id AND m.position=s.media_position ORDER BY m.position`,
		),
	);

async function retiredFrame(f: DeliveryFixture) {
	const h = await setup(f);
	await h.refresh();
	const frame = await h.claim(2);
	expect(
		await h.jobs.capturePair?.(frame, {
			resolve: async () => "93.184.216.34",
			request: async () => new Response(new Uint8Array([255, 216, 1])),
		}),
	).toBe("saved");
	const [prior] = await originalStorage(f.db).list(h.id);
	const token = crypto.randomUUID();
	const digest = createHash("sha256").update("rejected").digest("hex");
	const revision = deliveryRevision(frame.job, token, 2, digest);
	const path = join(f.db.directory, originalName(revision));
	await writeFile(path, "rejected");
	const retirement = {
		kind: "rejected",
		revision,
		attempt: token,
		digest,
		position: 2,
		generation: 1,
		role: "image",
		survivor: prior.revision,
		token,
		rank: 3,
	};
	await f.db.use(async (db) => {
		await db.run(sql`UPDATE gallery_original SET classification='damaged',reason='decode'`);
		await db.run(
			sql`UPDATE gallery_pair_member SET outcome='damaged',tries=2,hold='failed',details=${JSON.stringify({ retryUntil: h.controls.expiry, retirement })} WHERE position=2`,
		);
		await db.run(sql`INSERT INTO gallery_original_removal VALUES(${h.id},${revision})`);
		await db.run(
			sql`INSERT INTO gallery_staging(position,job_id,media_position,attempt,bytes) VALUES(3,${h.id},2,${token},${capture.bytes})`,
		);
	});
	return { h, retirement, path, prior };
}

test("a rejected candidate costs staging but no growth, keeps the sibling claimable and must sync again after unlink", async () => {
	await using f = await openDelivery();
	const { h, retirement, path, prior } = await retiredFrame(f);
	expect(await readFile(path, "utf8")).toBe("rejected");
	expect(await f.db.use(stagingWriters)).toBeEmpty();
	const store = originalStorage(f.db);
	const open = fs.open;
	{
		using _busy = spyOn(fs, "open").mockImplementation(async (p, ...args) => {
			if (p === f.db.directory) throw Error("sync busy");
			return open(p, ...args);
		});
		for (let pass = 0; pass < 2; pass++) {
			await store.recover(() => true);
			expect(await Bun.file(path).exists()).toBe(false);
			expect((await charges(f))[1]).toMatchObject({
				attempt: retirement.token,
				bytes: capture.bytes,
				tries: 2,
				retiring: retirement.revision,
			});
		}
	}
	const clip = await h.claim(1);
	expect(await h.saves.releasePairStaged(clip)).toBe(true);
	await h.jobs.close();
	await f.restart();
	await originalStorage(f.db).recover(() => true);
	expect((await charges(f))[1]).toMatchObject({
		attempt: null,
		bytes: null,
		tries: 2,
		retiring: null,
	});
	expect(await Bun.file(prior.path).exists()).toBe(true);
});

test("a crossed retirement does not authorize an unlink or release a physical reservation", async () => {
	await using f = await openDelivery();
	const { h, retirement, path, prior } = await retiredFrame(f);
	for (const invalid of [{ role: "video" }, { attempt: prior.writing_attempt }, { rank: 2 }]) {
		await f.db.use((db) =>
			db.run(
				sql`UPDATE gallery_pair_member SET details=${JSON.stringify({ retryUntil: h.controls.expiry, retirement: { ...retirement, ...invalid } })} WHERE position=2`,
			),
		);
		await originalStorage(f.db).recover(() => true);
		expect(await f.db.use(stagingWriters)).toEqual([
			{ attempt: retirement.token, bytes: capture.bytes },
		]);
		expect(await Bun.file(path).exists()).toBe(true);
	}
	await h.jobs.close();
});
