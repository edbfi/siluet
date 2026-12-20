import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { providerStore } from "../../db/provider-store";
import { setup } from "../jobs/pair-handoff.fixture";
import { jpeg } from "../media-cleanup/original.fixture";
import { type DeliveryFixture, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { pairVerification } from "./pair-verification";
import { createSlots } from "./slots";
import * as image from "./verify-image";

const second = await fs.readFile(
	join(import.meta.dir, "../../../../../tests/fixtures/video/text-frames/2206x946-24.mp4"),
);
const clip = retimeClip(second, 46);
const frame = await jpeg();
const states = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(
			sql`SELECT m.position,m.outcome,m.hold,m.tries,m.width,m.height,m.saved_at,m.duration_ms,m.revision,o.revision AS original,o.classification,o.available,o.reason FROM gallery_pair_member m LEFT JOIN gallery_original o ON o.job_id=m.job_id AND o.position=m.position ORDER BY m.position`,
		),
	);
async function captured(f: DeliveryFixture, video = clip, still = frame) {
	const h = await setup(f);
	await h.refresh();
	const writers = [await h.claim(2), await h.claim(1)];
	const save = async (position: 1 | 2) =>
		expect(
			await h.jobs.capturePair?.(writers[2 - position], {
				resolve: async () => "93.184.216.34",
				request: async () => new Response(position === 1 ? video : still),
			}),
		).toBe("saved");
	const slots = createSlots(1);
	const verify = () =>
		pairVerification(
			f.db,
			() => h.controls.enabled,
			() => h.controls.time,
			slots,
		);
	const finish = async (position: 1 | 2) => {
		const local = verify();
		const row = (await local.pending()).find((m) => m.position === position);
		if (!row) throw Error("missing pending original");
		await local.finish(row, new AbortController().signal);
	};
	return { h, slots, save, verify, finish };
}

test.each([1, 2] as const)(
	"publish position %d while its sibling is claimed, then finish the other without a key after expiry",
	async (first) => {
		await using f = await openDelivery();
		const { h, save, finish, verify } = await captured(
			f,
			first === 1 ? retimeClip(second, 2007, 1000) : clip,
		);
		const next = first === 1 ? 2 : 1;
		await save(first);
		await finish(first);
		expect((await states(f))[first - 1]).toMatchObject({
			outcome: "saved",
			classification: "verified",
		});
		await save(next);
		await providerStore(f.db).remove("toapis");
		await f.db.use(async (db) => {
			await db.run(sql`DELETE FROM provider_inventory`);
			await db.run(sql`UPDATE image_job SET pause_reason='authorization'`);
		});
		h.controls.time = h.controls.expiry + 1;
		expect(await h.reopen()).toBe(0);
		expect((await verify().pending()).map((m) => m.position)).toEqual([next]);
		await finish(next);
		const [video, still] = await originalStorage(f.db).list(h.id);
		expect(await states(f)).toMatchObject([
			{
				outcome: "saved",
				revision: video.revision,
				width: 2206,
				height: 946,
				duration_ms: first === 1 ? 2007 : 46000,
				hold: null,
			},
			{
				outcome: "saved",
				revision: still.revision,
				width: 16,
				height: 8,
				duration_ms: null,
				hold: null,
			},
		]);
		expect(await verify().pending()).toBeEmpty();
		expect(await f.db.use((db) => db.all(sql`SELECT * FROM gallery_image`))).toBeEmpty();
		expect(h.controls.reads).toBe(1);
		await h.jobs.close();
	},
);

test("rotation is a local profile refusal and truncated video spends one damage try without a retry", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(
		f,
		clip.subarray(0, -1),
		await jpeg({ orientation: 6 }),
	);
	await save(1);
	await save(2);
	await finish(2);
	await finish(1);
	expect(await states(f)).toMatchObject([
		{ outcome: "damaged", hold: "failed", reason: "container", tries: 1, revision: null },
		{ outcome: "unsupported", hold: null, reason: "profile", tries: 0, revision: null },
	]);
	const [video] = await originalStorage(f.db).list(h.id);
	await fs.rm(video.path);
	await h.reopen();
	expect((await states(f))[0]).toMatchObject({
		outcome: "unavailable",
		hold: null,
		available: 0,
		tries: 1,
	});
	await h.jobs.close();
});

test("reopen reidentifies a restored primary and clears a lost publication permanently", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(2);
	await save(1);
	await finish(1);
	await finish(2);
	const [video, still] = await originalStorage(f.db).list(h.id);
	await fs.rm(video.path);
	await fs.writeFile(video.path, clip);
	await fs.writeFile(still.path, Buffer.alloc(frame.length));
	await h.reopen();
	const [restored] = await originalStorage(f.db).list(h.id);
	expect(restored.file_identity).not.toBe(video.file_identity);
	expect(await states(f)).toMatchObject([
		{ outcome: "saved", revision: video.revision },
		{
			outcome: "unavailable",
			hold: null,
			revision: null,
			width: null,
			height: null,
			saved_at: null,
			duration_ms: null,
			available: 0,
		},
	]);
	await fs.writeFile(still.path, frame);
	await h.reopen();
	expect((await states(f))[1]).toMatchObject({ outcome: "unavailable", available: 0 });
	await h.jobs.close();
});

test("a failed publication rolls back classification, and a changed file during decode is retried locally", async () => {
	await using f = await openDelivery();
	const { h, save, finish, slots } = await captured(f);
	await save(2);
	await f.db.use((db) =>
		db.run(
			sql`CREATE TRIGGER stop_save BEFORE UPDATE OF outcome ON gallery_pair_member BEGIN SELECT RAISE(IGNORE); END`,
		),
	);
	await expect(finish(2)).rejects.toThrow();
	await f.db.use((db) => db.run(sql`DROP TRIGGER stop_save`));
	{
		using _timeout = spyOn(image, "verifyPositionedImage").mockRejectedValueOnce(
			Error("timeout: 11% complete"),
		);
		await expect(finish(2)).rejects.toThrow("timeout");
		expect(slots.held()).toBe(0);
	}
	const [still] = await originalStorage(f.db).list(h.id);
	const decode = image.verifyPositionedImage;
	{
		using _replace = spyOn(image, "verifyPositionedImage").mockImplementation(async (...args) => {
			expect(slots.held()).toBe(1);
			await fs.writeFile(still.path, frame);
			return decode(...args);
		});
		await expect(finish(2)).rejects.toThrow();
	}
	expect((await states(f))[1]).toMatchObject({
		outcome: "captured",
		classification: "pending",
		tries: 0,
	});
	await finish(2);
	expect((await states(f))[1]).toMatchObject({
		outcome: "saved",
		classification: "verified",
		tries: 0,
	});
	await h.jobs.close();
});

test("a stale published sibling revision stops a pending decode before access, and withdrawal during decode fences the write", async () => {
	await using f = await openDelivery();
	const { h, save, finish, verify } = await captured(f);
	await save(1);
	await save(2);
	await finish(1);
	const [row] = await verify().pending();
	const [video] = await originalStorage(f.db).list(h.id);
	await f.db.use((db) =>
		db.run(
			sql`UPDATE gallery_pair_member SET revision=NULL,width=NULL,height=NULL,saved_at=NULL,duration_ms=NULL WHERE position=1`,
		),
	);
	const decode = image.verifyPositionedImage;
	using decoder = spyOn(image, "verifyPositionedImage").mockImplementation(async (...args) => {
		h.controls.enabled = false;
		return decode(...args);
	});
	expect(await verify().pending()).toBeEmpty();
	await expect(verify().finish(row, new AbortController().signal)).rejects.toThrow();
	expect(decoder).not.toHaveBeenCalled();
	await f.db.use((db) =>
		db.run(
			sql`UPDATE gallery_pair_member SET revision=${video.revision},width=2206,height=946,saved_at=${h.controls.time},duration_ms=46000 WHERE position=1`,
		),
	);
	await expect(finish(2)).rejects.toThrow();
	expect(decoder).toHaveBeenCalledTimes(1);
	expect((await states(f))[1]).toMatchObject({
		outcome: "captured",
		classification: "pending",
		tries: 0,
	});
	await h.jobs.close();
});
