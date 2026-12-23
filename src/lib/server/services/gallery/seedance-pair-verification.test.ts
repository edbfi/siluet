import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { providerStore } from "../../db/provider-store";
import { completed } from "../../db/seedance-pair-staging.fixture";
import { png } from "../media-cleanup/original.fixture";
import { models } from "../queue/seedance-pair.fixture";
import { type DeliveryFixture, now, openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { pairVerification, seedancePairVerification } from "./pair-verification";
import { captured, frame, shortClip } from "./pair-verification.fixture";
import { createSlots } from "./slots";
import * as image from "./verify-image";

const clip = retimeClip(h264Aac(), 16, 2);
const edit = "moov/trak#0/edts/elst";
const signal = new AbortController().signal;
const states = (f: DeliveryFixture) =>
	f.db.use((db) =>
		db.all(sql`SELECT m.position,m.outcome,m.hold,m.tries,m.width,m.height,m.saved_at,m.duration_ms,
			m.revision,o.classification,o.available,o.reason FROM gallery_pair_member m
			JOIN gallery_original o ON o.job_id=m.job_id AND o.position=m.position ORDER BY m.position`),
	);

async function setup(f: DeliveryFixture, model = models[0]) {
	const h = await completed(f, model);
	const imageWriter = await h.take(h.pending[0]);
	const videoWriter = await h.take(h.pending[1]);
	const calls: string[] = [];
	const save = async (position: 1 | 2, body = position === 1 ? clip : frame) => {
		const writer = position === 1 ? videoWriter : imageWriter;
		const result = await h.tracker.capture(writer, {
			resolve: async () => "93.184.216.34",
			async request(url) {
				calls.push(url.pathname);
				return new Response(body);
			},
		});
		expect(result).toBe("saved");
	};
	const slots = createSlots(1);
	const enabled = () => h.controls.enabled;
	const verify = seedancePairVerification(f.db, enabled, h.clock, slots);
	const happyWan = pairVerification(f.db, enabled, h.clock, slots);
	const finish = async (position: 1 | 2) => {
		const row = (await verify.pending()).find((m) => m.position === position);
		if (!row) throw Error("Missing pending Seedance original");
		await verify.finish(row, signal);
	};
	return { h, calls, save, verify, happyWan, slots, finish };
}

test.each(models)(
	"%s verifies one capture while its sibling is claimed, then the other offline",
	async (model) => {
		await using f = await openDelivery();
		const { h, calls, save, verify, happyWan, finish } = await setup(f, model);
		const first = model === models[0] ? 2 : 1;
		const next = first === 1 ? 2 : 1;
		await save(first);
		expect(await happyWan.pending()).toBeEmpty();
		const pending = await verify.pending();
		expect(pending.map((row) => row.position)).toEqual([first]);
		await expect(happyWan.finish(pending[0], signal)).rejects.toThrow("Stale pair original");
		const firstTime = h.clock();
		await verify.finish(pending[0], signal);
		expect(await states(f)).toMatchObject([
			{ position: first, outcome: "saved", saved_at: firstTime },
		]);

		await save(next);
		await providerStore(f.db).remove("toapis");
		await f.db.use(async (db) => {
			await db.run(sql`DELETE FROM provider_inventory`);
			await db.run(sql`UPDATE image_job SET pause_reason='authorization'`);
		});
		h.controls.time = now + 300_001;
		await finish(next);
		const store = originalStorage(f.db);
		const originals = await store.list(h.row.id);
		expect(originals).toHaveLength(2);
		for (const { position, digest, path } of originals) {
			const body = position === 1 ? clip : frame;
			expect(digest).toBe(createHash("sha256").update(body).digest("hex"));
			expect(await fs.readFile(path)).toEqual(body);
		}
		const saved = (position: 1 | 2) => ({
			position,
			outcome: "saved",
			classification: "verified",
			tries: 0,
			revision: originals[position - 1].revision,
			saved_at: position === first ? firstTime : h.clock(),
		});
		expect(await states(f)).toMatchObject([
			{ ...saved(1), width: 96, height: 64, duration_ms: 16_000 },
			{ ...saved(2), width: 16, height: 8, duration_ms: null },
		]);
		expect(await verify.pending()).toBeEmpty();
		expect(await store.pending()).toBeEmpty();
		expect(await h.slots()).toBeEmpty();
		expect(await f.db.use((db) => db.all(sql`SELECT * FROM gallery_image`))).toBeEmpty();
		expect(calls).toEqual(first === 1 ? ["/clip", "/frame"] : ["/frame", "/clip"]);
		expect(h.controls.posts).toBe(1);
		expect(h.controls.reads).toHaveLength(1);
	},
);

test("Seedance cannot scan or finish a HappyWan capture", async () => {
	await using f = await openDelivery();
	const { h, save, verify, slots } = await captured(f);
	try {
		await save(1);
		const [row] = await verify().pending();
		const seedance = seedancePairVerification(
			f.db,
			() => true,
			() => now,
			slots,
		);
		expect(await seedance.pending()).toBeEmpty();
		await expect(seedance.finish(row, signal)).rejects.toThrow("Stale pair original");
		expect(await verify().pending()).toEqual([row]);
	} finally {
		await h.jobs.close();
	}
});

test.each([
	[
		"16 seconds plus one tick",
		1,
		setField(clip, edit, 8, payload(clip, edit).readUInt32BE(8) + 1),
		"duration",
	],
	["HappyWan wide video", 1, shortClip, "dimensions"],
	["PNG", 2, png(), "profile"],
] as const)(
	"retains unsupported %s and verifies its sibling",
	async (_, position, body, reason) => {
		await using f = await openDelivery();
		const { h, save, finish } = await setup(f, models[position - 1]);
		const sibling = position === 1 ? 2 : 1;
		await save(position, body);
		await save(sibling);
		await finish(position);
		await finish(sibling);
		const results = await states(f);
		expect(results[position - 1]).toMatchObject({
			outcome: "unsupported",
			classification: "unsupported",
			reason,
			available: 1,
			hold: null,
			tries: 0,
			revision: null,
			saved_at: null,
		});
		expect(results[sibling - 1]).toMatchObject({ outcome: "saved", classification: "verified" });
		const originals = await originalStorage(f.db).list(h.row.id);
		expect(await fs.readFile(originals[position - 1].path)).toEqual(body);
		expect(await h.slots()).toBeEmpty();
	},
);

test("a truncated delivery spends one try and a missing local frame spends none", async () => {
	await using f = await openDelivery();
	const truncated = clip.subarray(0, -1);
	const { h, save, finish, verify } = await setup(f, models[1]);
	await save(1, truncated);
	await save(2);
	const [video, still] = await originalStorage(f.db).list(h.row.id);
	await fs.rm(still.path);
	await finish(1);
	await finish(2);
	expect(await states(f)).toMatchObject([
		{
			outcome: "damaged",
			classification: "damaged",
			reason: "container",
			available: 1,
			hold: "failed",
			tries: 1,
			revision: null,
		},
		{ outcome: "unavailable", available: 0, hold: null, tries: 0, revision: null },
	]);
	expect(await fs.readFile(video.path)).toEqual(truncated);
	expect(await h.slots()).toBeEmpty();
	expect(await verify.pending()).toBeEmpty();
});

test("a broken task seal blocks a pending decode and withdrawal during decode leaves it pending", async () => {
	await using f = await openDelivery();
	const { h, save, verify, slots, finish } = await setup(f);
	await save(2);
	const [row] = await verify.pending();
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET contract=json_set(contract,'$.taskSeal','invalid')`),
	);
	const decode = image.verifyPositionedImage;
	{
		using decoder = spyOn(image, "verifyPositionedImage").mockImplementation(async (...args) => {
			expect(slots.held()).toBe(1);
			h.controls.enabled = false;
			return decode(...args);
		});
		expect(await verify.pending()).toBeEmpty();
		await expect(verify.finish(row, signal)).rejects.toThrow("Stale pair original");
		expect(decoder).not.toHaveBeenCalled();
		await f.db.use((db) => db.run(sql`UPDATE image_job SET contract=${h.row.contract}`));
		await expect(finish(2)).rejects.toThrow("Pair verification stopped");
		expect(decoder).toHaveBeenCalledTimes(1);
	}
	expect(slots.held()).toBe(0);
	h.controls.enabled = true;
	expect(await verify.pending()).toEqual([row]);
	await finish(2);
	expect(await states(f)).toMatchObject([{ outcome: "saved", classification: "verified" }]);
});

test("a seal change at publication rolls back the original classification", async () => {
	await using f = await openDelivery();
	const { save, verify, finish } = await setup(f, models[1]);
	await save(1);
	const pending = await verify.pending();
	await f.db.use((db) =>
		db.run(sql`CREATE TRIGGER stop_save AFTER UPDATE OF outcome ON gallery_pair_member
        BEGIN UPDATE image_job SET contract=json_set(contract,'$.seal','invalid'); END`),
	);
	await expect(finish(1)).rejects.toThrow("Pair availability was not recorded");
	expect(await verify.pending()).toEqual(pending);
	await f.db.use((db) => db.run(sql`DROP TRIGGER stop_save`));
	await finish(1);
	expect(await states(f)).toMatchObject([{ outcome: "saved", classification: "verified" }]);
});
