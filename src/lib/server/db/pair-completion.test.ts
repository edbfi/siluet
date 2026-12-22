import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import {
	type DeliveryFixture,
	now,
	openDelivery,
} from "../services/gallery/original-delivery.fixture";
import { refreshOfflinePair } from "../services/jobs/pair-status";
import { queryHolds } from "../services/jobs/query-holds";
import { completedPair, pairFiles } from "../services/queue/happywan-pair.fixture";
import { imageJobStore } from "./image-job-store";
import { blockWanRedirects, resultLinkStore } from "./job-result-links";
import { blockExclusionWrites } from "./job-result-links.fixture";
import { firstPairWork } from "./pair-completion";
import { sweepWanDisclosures, wanDisclosureHeld } from "./wan-disclosures";

async function completion(f: DeliveryFixture) {
	const { id } = await completedPair(f.db);
	await f.db.use(async (db) => {
		await db.run(
			sql`INSERT INTO provider_inventory VALUES ('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`,
		);
		await db.run(sql`UPDATE image_job SET state='waiting', completion_seen=0 WHERE id=${id}`);
	});
	let time = now;
	const holdQuery = queryHolds();
	const enabled = () => true;
	const clock = () => time;
	const job = async () => {
		const row = await imageJobStore(f.db).get(id);
		if (!row) throw Error("No fixture");
		return row;
	};
	return {
		id,
		job,
		async refresh(item: Record<string, unknown> | null, deadline?: number) {
			time += 15000;
			return refreshOfflinePair(
				f.db,
				await job(),
				(task) =>
					Response.json({
						id: task,
						object: "generation.task",
						model: "happywan",
						status: "completed",
						billing: { status: "settled", credits: "5" },
						expires_at: deadline === undefined ? undefined : deadline / 1000,
						result: { type: "video", data: item ? [item] : [] },
					}),
				enabled,
				clock,
				() => 0,
				holdQuery,
				{ since: time, readable: async () => true },
			);
		},
		pending: async (at: number) => {
			const work = await f.db.use((db) => db.transaction((tx) => firstPairWork(tx, id, at)));
			return work?.members.filter((m) => m.due !== null).map((m) => m.position);
		},
		members: () =>
			f.db.use((db) =>
				db.all(
					sql`SELECT position,outcome,hold, due IS NOT NULL AS pending, json_extract(details,'$.reason') AS reason FROM gallery_pair_member ORDER BY position`,
				),
			),
		ranks: () =>
			f.db.use((db) => db.all(sql`SELECT media_position FROM gallery_staging ORDER BY position`)),
		links: () =>
			f.db.use(
				async (db) =>
					(await resultLinkStore(f.db, clock, enabled).metadata(db, [id])).get(id) ?? [],
			),
	};
}
const { url, last_frame_url } = pairFiles;
test.each(["expiry", "cutoff", "cutoff and job marker"])(
	"completion survives rejected link storage across restart (%s)",
	async (mode) => {
		await using f = await openDelivery();
		const h = await completion(f);
		await f.db.use(async (db) => {
			if (mode !== "cutoff")
				await db.run(
					sql`CREATE TEMP TRIGGER reject_expiry BEFORE UPDATE OF link_expires_at ON image_job BEGIN SELECT RAISE(ABORT,'disk full'); END`,
				);
			if (mode !== "expiry") {
				await db.run(
					sql`CREATE TEMP TRIGGER reject_link BEFORE INSERT ON job_result_link BEGIN SELECT RAISE(ABORT,'disk full'); END`,
				);
				await db.run(
					sql`CREATE TEMP TRIGGER reject_cutoff BEFORE INSERT ON job_result_cutoff BEGIN SELECT RAISE(ABORT,'disk full'); END`,
				);
			}
		});
		await h.refresh({ url, last_frame_url }, now + 60000);
		await f.restart();
		const job = await h.job();
		expect(job).toMatchObject({ state: "completed", completion_seen: 1, expires_at: now + 60000 });
		expect(JSON.parse(job.billing ?? "null")).toMatchObject({ credits: "5", status: "settled" });
		expect(await h.ranks()).toEqual([{ media_position: 2 }, { media_position: 1 }]);
		const deadlines = async () =>
			(await h.links()).filter((link) => link.state === "available").map((link) => link.deadline);
		const expected = mode === "expiry" ? [now + 60000, now + 60000] : [];
		expect(await deadlines()).toEqual(expected);
		await h.refresh({ url, last_frame_url }, now + 120000);
		expect(await deadlines()).toEqual(expected);
	},
);

test.each([
	["absent frame", { url }, "pending", "missing", [1], null, "not-returned"],
	["invalid frame", { url, last_frame_url: null }, "pending", "failed", [1], null, "invalid-link"],
	[
		"invalid clip",
		{ url: "invalid", last_frame_url },
		"failed",
		"pending",
		[2],
		"invalid-link",
		null,
	],
	[
		"container",
		{ url, format: "mov", last_frame_url },
		"unsupported",
		"pending",
		[2],
		"container",
		null,
	],
	["no items", null, "unsupported", "unsupported", [], "result", "result"],
	["expired", { url, last_frame_url }, "failed", "failed", [], "expired", "expired"],
] as const)(
	"first pair completion: %s",
	async (mode, item, video, frame, pending, videoReason, frameReason) => {
		await using f = await openDelivery();
		const h = await completion(f);
		await h.refresh(item, mode === "expired" ? now + 15000 : undefined);
		const members = await h.members();
		expect(members).toMatchObject([
			{ position: 1, outcome: video, reason: videoReason },
			{ position: 2, outcome: frame, reason: frameReason },
		]);
		expect(await h.ranks()).toEqual(pending.map((media_position) => ({ media_position })));
		expect(JSON.parse((await h.job()).billing ?? "null")).toMatchObject({
			status: "settled",
			credits: "5",
		});
		await f.restart();
		const recover = () => h.pending(now + 30000);
		expect(await recover()).toEqual(mode === "expired" ? undefined : [...pending]);
		await h.refresh({ url, last_frame_url });
		expect(await h.members()).toEqual(members);
		expect(await h.ranks()).toEqual(pending.map((media_position) => ({ media_position })));
		if (mode === "absent frame") {
			expect((await h.links()).filter((link) => link.state === "available")).toHaveLength(2);
			await f.db.use((db) =>
				db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${h.id},2)`),
			);
			expect(await recover()).toBeUndefined();
		}
	},
);

test("only a supported video shortens pending Save, independently of Jobs address history", async () => {
	await using f = await openDelivery();
	const h = await completion(f);
	await h.refresh({ url, last_frame_url }, now + 300000);
	await h.refresh({ last_frame_url }, now + 250000);
	await h.refresh({ url, format: "mov" }, now + 200000);
	expect((await h.job()).expires_at).toBe(now + 300000);
	const retained = await h.links();
	expect(
		retained.filter((link) => link.state === "available").map((link) => link.deadline),
	).toEqual([now + 200000, now + 200000]);
	await h.refresh({ url: last_frame_url }, now + 150000);
	expect((await h.job()).expires_at).toBe(now + 150000);
	expect(await h.links()).toEqual(retained);
	await h.refresh({ url }, now + 500000);
	expect((await h.job()).expires_at).toBe(now + 150000);
});

test.each(["member", "rank"])(
	"an ignored video %s rolls back pair completion and both queue positions",
	async (mode) => {
		await using f = await openDelivery();
		const h = await completion(f);
		await f.db.use((db) =>
			db.run(
				mode === "member"
					? sql`CREATE TRIGGER refuse_clip BEFORE INSERT ON gallery_pair_member WHEN NEW.position=1 BEGIN SELECT RAISE(IGNORE); END`
					: sql`CREATE TRIGGER refuse_rank BEFORE INSERT ON gallery_staging WHEN NEW.media_position=1 BEGIN SELECT RAISE(IGNORE); END`,
			),
		);
		await expect(h.refresh({ url, last_frame_url })).rejects.toThrow();
		expect(await h.job()).toMatchObject({ state: "waiting", billing: null, completion_seen: 0 });
		expect(await h.ranks()).toBeEmpty();
		expect(await h.members()).toBeEmpty();
		expect(await h.links()).toBeEmpty();
	},
);

test("clearing the completion flag cannot rearm a completed pair or lose billing", async () => {
	await using f = await openDelivery();
	const h = await completion(f);
	await h.refresh({ url });
	await f.db.use((db) => db.run(sql`UPDATE image_job SET completion_seen=0,billing=NULL`));
	await h.refresh({ url, last_frame_url });
	expect(JSON.parse((await h.job()).billing ?? "null")).toMatchObject({
		status: "settled",
		credits: "5",
	});
	expect(await h.members()).toMatchObject([{ outcome: "pending" }, { outcome: "missing" }]);
});

test("Refresh cannot repair a malformed shared Save clock and reopen recovery", async () => {
	await using f = await openDelivery();
	const h = await completion(f);
	await h.refresh({ url, last_frame_url }, now + 300000);
	const recover = () => h.pending(now + 45000);
	expect(await recover()).toEqual([2, 1]);
	await f.db.use((db) => db.run(sql`UPDATE image_job SET expires_at=${now + 300000.5}`));
	expect(await recover()).toBeUndefined();
	expect((await h.links()).some((link) => link.state === "available")).toBe(false);
	await h.refresh({ url }, now + 200000);
	expect(await recover()).toBeUndefined();
	expect((await h.links()).some((link) => link.state === "available")).toBe(false);
});

test("a failed redirect exclusion stays in force beyond the shorter pair Save deadline", async () => {
	await using f = await openDelivery();
	const h = await completion(f);
	await h.refresh({ url, last_frame_url }, now + 300000);
	await h.refresh({ url: last_frame_url }, now + 150000);
	expect((await h.job()).expires_at).toBe(now + 150000);
	await blockExclusionWrites({ installation: f.db }, "ignore");
	await expect(blockWanRedirects(f.db, await h.job(), [url])).rejects.toThrow();
	await sweepWanDisclosures(f.db, now + 150000, async () => {
		throw Error("disk full");
	});
	expect(wanDisclosureHeld(f.db, h.id)).toBe(true);
});

test.each(["discarded", "crossed"])(
	"a %s Refresh preserves intents but only an identity conflict pauses recovery",
	async (mode) => {
		await using f = await openDelivery();
		const h = await completion(f);
		await h.refresh({ url, last_frame_url });
		await h.refresh(mode === "crossed" ? { url, task_id: "other" } : null);
		await f.restart();
		expect((await h.job()).pause_reason).toBe(mode === "crossed" ? "unknown-status" : null);
		const pending = () => h.pending(now + 45000);
		expect(await pending()).toEqual(mode === "crossed" ? undefined : [2, 1]);
		if (mode === "discarded")
			await f.db.use((db) =>
				db.run(sql`UPDATE image_job SET pause_reason='temporary' WHERE id=${h.id}`),
			);
		await h.refresh({ url, last_frame_url }, now + 120000);
		expect(await h.job()).toMatchObject({
			expires_at: now + 120000,
			pause_reason: mode === "crossed" ? "unknown-status" : null,
		});
		expect(await pending()).toEqual(mode === "crossed" ? undefined : [2, 1]);
		expect(await h.ranks()).toHaveLength(2);
	},
);
