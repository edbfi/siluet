import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { groupDescription } from "../../../../routes/jobs/rows.server";
import type { HistoryFilter } from "../../../shared/jobs/history";
import { recordQueryHold } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import { createActivity } from "../activity/activity";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { originalStorage } from "../gallery/original-storage";
import { captured, offlineGallery } from "../gallery/pair-verification.fixture";
import { pairFiles, pairFixture } from "../queue/happywan-pair.fixture";
import { setup } from "./pair-handoff.fixture";
import { pendingPair } from "./pair-timer.fixture";
import { createJobTracking } from "./tracking";

type Jobs = ReturnType<typeof createJobTracking>;
const filters = ["active", "attention", "saved"] satisfies HistoryFilter[];

/** What each list says about the first group. */
async function lists(f: DeliveryFixture, jobs: Jobs, time: number) {
	const [group] = (await jobs.overview()).items;
	const found: string[] = [];
	for (const filter of filters) if ((await jobs.overview({ filter })).total) found.push(filter);
	const { items, recent } = await createActivity(
		f.db,
		{ read: () => undefined },
		providerStore(f.db).jobReadability,
		() => time,
		jobs.pairActivity,
	).read();
	return {
		text: groupDescription(group).split(" · ")[0],
		filters: found,
		activity: items.map((item) => ("phase" in item ? item.phase : null)),
		ended: recent.map(({ phase }) => phase),
		resume: group.checksResumeAt,
	};
}

/** The same storage seen by a build with polling, or with manual checks only. */
function viewer(f: DeliveryFixture, time: () => number, polling: boolean, enabled = () => true) {
	return createJobTracking(f.db, providerStore(f.db), {
		now: time,
		offlinePair: {
			enabled,
			respond: () => {
				throw Error("unexpected send");
			},
			status: async () => {
				throw Error("unexpected read");
			},
			...(polling && { statusTimer: () => () => {} }),
		},
	});
}

const write = (f: DeliveryFixture, query: ReturnType<typeof sql>) =>
	f.db.use((db) => db.run(query));
const hide = (id: string) =>
	sql`UPDATE image_job SET contract=replace(contract,'"','" ') WHERE id=${id}`;
const attention = { filters: ["attention"], activity: [], resume: null };

test("lists follow the checks shown on the page of a waiting pair", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const { c, id } = h;
	const read = async () => ({
		...(await lists(f, h.jobs, c.time)),
		page: (await h.jobs.detail(id))?.job.tracking,
	});
	const checking = {
		text: "1 tracking",
		filters: ["active"],
		activity: ["tracking"],
		resume: null,
		page: "automatic",
	};
	expect(await read()).toMatchObject(checking);
	const later = now + 900000;
	await f.db.use((db) => recordQueryHold(db, "toapis", now + 600000));
	const resting = { text: "1 resting", filters: [], activity: [], resume: later, page: "resting" };
	expect(await read()).toMatchObject(resting);
	await write(f, sql`UPDATE provider_gate SET query_after=0`);
	await write(f, sql`UPDATE provider_inventory SET checked_at=${now - 86400000}`);
	expect(await read()).toMatchObject({ ...attention, text: "1 manual", page: "unscheduled" });
	await write(f, sql`UPDATE provider_inventory SET checked_at=${now}`);
	await write(f, sql`UPDATE image_job SET pause_reason='authorization'`);
	expect(await read()).toMatchObject({ ...attention, text: "1 paused", page: "paused" });
	// Detail ignores this note from a closed build, so the lists do too.
	await write(f, sql`UPDATE image_job SET pause_reason='held-contract'`);
	expect(await read()).toMatchObject({ ...attention, text: "1 manual", page: "unscheduled" });
	await write(f, sql`UPDATE image_job SET pause_reason=NULL,expires_at=${now}`);
	const ended = { text: "1 manual", filters: [], activity: [], resume: null, page: "manual" };
	expect(await read()).toMatchObject(ended);
	await write(f, sql`UPDATE image_job SET expires_at=NULL`);
	await providerStore(f.db).save("toapis", "replacement", now + 1, false, 1);
	c.time++;
	expect(await read()).toMatchObject({ ...attention, text: "1 paused", page: "paused" });
	await write(f, sql`UPDATE image_job SET state='failed',phase_changed_at=${c.time}`);
	expect(await read()).toMatchObject({ ...attention, text: "1 failed", ended: ["failed"] });
	expect(c.reads).toBe(0);
});

test.each(["held-contract", "credential-changed"])(
	"a Refresh that ignores a closed build's %s note shows in Activity",
	async (note) => {
		await using f = await openDelivery();
		await using h = await pendingPair(f);
		const { c, id } = h;
		await write(f, sql`UPDATE image_job SET pause_reason=${note}`);
		c.time = now + 5000;
		let during: unknown;
		c.beforeReply = async () => {
			during = await lists(f, h.jobs, c.time);
		};
		await h.jobs.refresh(id, "status");
		expect(during).toMatchObject({
			text: "1 tracking",
			filters: ["active"],
			activity: ["tracking"],
		});
	},
);

test("a timer that stops without a write moves its pair out of Active", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f);
	const active = async () => (await h.jobs.overview({ filter: "active" })).total;
	expect(await active()).toBe(1);
	const wake = h.tick(now + 5000);
	h.c.time--;
	await wake();
	h.c.time++;
	expect(h.timers.size).toBe(0);
	expect(await active()).toBe(0);
	expect((await h.jobs.overview({ filter: "attention" })).total).toBe(1);
});

test("a batch counts each pair and ordinary job once and tells nothing about a hidden pair", async () => {
	await using f = await openDelivery();
	await using h = await pendingPair(f, 3);
	const { c, ids } = h;
	const hidden = ids[2];
	await write(
		f,
		sql`INSERT INTO image_job(id,binding,provider,model,operation,revision,quote,state,created_at,
			video_terms,task_id,submission_recorded_at,next_read_at)
			VALUES ('ordinary','private','toapis','happywan','text-to-video',1,'{"status":"unknown"}','waiting',
			${now},'["fixture"]','one',${now},${now + 5000})`,
	);
	for (const [i, id] of ["ordinary", ...ids].entries())
		await write(
			f,
			sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live) VALUES (${id},'batch',${i + 1},'fixture',0)`,
		);
	await write(f, hide(hidden));
	const batch = async () => (await h.jobs.batch("batch"))?.counts;
	expect(await batch()).toMatchObject({ tracking: 3, paused: 1 });
	expect(await lists(f, h.jobs, now)).toMatchObject({ filters: ["active", "attention"] });
	const activity = createActivity(
		f.db,
		{ read: () => undefined },
		providerStore(f.db).jobReadability,
		() => c.time,
		h.jobs.pairActivity,
	);
	const { items } = await activity.read();
	expect(items).toMatchObject([{ batch: "batch", counts: { tracking: 3 } }]);
	expect(JSON.stringify(items)).not.toContain(hidden);
	// Only the two authentic pairs rest until the next span. The ordinary job has expired.
	await write(f, sql`UPDATE image_job SET expires_at=${now} WHERE id='ordinary'`);
	await f.db.use((db) => recordQueryHold(db, "toapis", now + 600000));
	expect(await h.jobs.batch("batch")).toMatchObject({
		counts: { resting: 2, manual: 1, paused: 1 },
		checksResumeAt: now + 900000,
	});
	for (const id of ids.slice(0, 2)) await write(f, hide(id));
	expect(await h.jobs.batch("batch")).toMatchObject({
		counts: { manual: 1, paused: 3 },
		checksResumeAt: null,
	});
	await write(
		f,
		sql`UPDATE image_job SET state='failed',phase_changed_at=${now} WHERE id<>'ordinary'`,
	);
	expect((await activity.read()).recent).toEqual([]);
});

test("a pair being sent is active, and a damaged claim is not", async () => {
	await using f = await openDelivery();
	const { job, dispatch } = await pairFixture(f.db);
	await providerStore(f.db).save("toapis", dispatch.key, now, false, 0);
	await write(f, sql`UPDATE image_job SET contract=${job.contract}`);
	let enabled = true;
	const jobs = viewer(
		f,
		() => now,
		true,
		() => enabled,
	);
	expect(await lists(f, jobs, now)).toMatchObject({
		text: "1 submitting",
		filters: ["active"],
		activity: ["submitting"],
	});
	enabled = false;
	expect(await lists(f, jobs, now)).toMatchObject({ ...attention, text: "1 paused" });
	enabled = true;
	await write(f, hide(job.id));
	expect(await lists(f, jobs, now)).toMatchObject({ ...attention, text: "1 paused" });
	await jobs.close();
});

test("lists follow each file of a completed pair until both are saved", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	const jobs = viewer(f, () => h.controls.time, true);
	const read = () => lists(f, jobs, h.controls.time);
	const saving = { text: "1 saving", activity: ["saving"] };
	expect(await read()).toMatchObject({ ...saving, filters: ["active"] });
	await save(1);
	await finish(1);
	expect(await read()).toMatchObject({ ...saving, filters: ["active", "saved"] });
	await save(2);
	expect(await read()).toMatchObject({ ...saving, filters: ["active", "saved"] });
	await finish(2);
	const saved = { text: "1 saved", filters: ["saved"], activity: [] };
	expect(await read()).toMatchObject(saved);
	expect((await jobs.overview()).items[0]).toMatchObject({
		anchor: { state: "completed", message: "Open the job for file and status details." },
	});
	// A build with manual checks keeps its own rules, even after polling cached a filter.
	const manual = viewer(f, () => h.controls.time, false);
	expect(manual.pairActivity).toBeUndefined();
	await write(f, sql`UPDATE image_job SET updated_at=updated_at`);
	expect(await lists(f, manual, h.controls.time)).toMatchObject({
		text: "1 completed",
		filters: [],
		activity: [],
	});
	await write(f, sql`UPDATE image_job SET updated_at=updated_at`);
	const [video] = await originalStorage(f.db).list(h.id);
	await write(
		f,
		sql`UPDATE gallery_pair_member SET revision=NULL,width=NULL,height=NULL,saved_at=NULL,
		outcome='unsupported' WHERE position=2`,
	);
	await write(
		f,
		sql`UPDATE gallery_original SET classification='unsupported',reason='format' WHERE position=2`,
	);
	expect(await read()).toMatchObject({ ...saved, filters: ["attention", "saved"] });
	await write(f, sql`UPDATE gallery_pair_member SET outcome='unavailable' WHERE position=2`);
	await write(f, sql`UPDATE gallery_original SET available=0 WHERE position=2`);
	expect(await read()).toMatchObject({
		text: "1 partly saved",
		filters: ["attention", "saved"],
		activity: [],
	});
	const gallery = offlineGallery(f, h, async () => {});
	const signal = new AbortController().signal;
	expect(await gallery.removePair?.(h.id, 1, video.revision, "remove-both", signal)).toBe(
		"complete",
	);
	expect(await read()).toMatchObject({ text: "1 completed", filters: [], activity: [] });
	await jobs.close();
	await manual.close();
	await h.jobs.close();
});

test("lists report a pair that cannot be saved, and never a disputed one", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	h.controls.item = { url: pairFiles.url };
	await h.refresh();
	const jobs = viewer(f, () => h.controls.time, true);
	const read = () => lists(f, jobs, h.controls.time);
	const saving = { text: "1 saving", filters: ["active"], activity: ["saving"] };
	expect(await read()).toMatchObject(saving);
	const { time } = h.controls;
	h.controls.time = h.controls.expiry;
	expect(await read()).toMatchObject({ text: "1 failed", filters: ["attention"], activity: [] });
	h.controls.time = time;
	for (const reason of ["authorization", null]) {
		await write(f, sql`UPDATE image_job SET pause_reason=${reason}`);
		expect(await read()).toMatchObject(
			reason ? { text: "1 paused", filters: ["attention"], activity: [] } : saving,
		);
	}
	await providerStore(f.db).save("toapis", "replacement", time, false, 1);
	expect(await read()).toMatchObject({ text: "1 paused", filters: ["attention"], activity: [] });
	await write(f, sql`UPDATE image_job SET save_tries=1`);
	expect(await read()).toMatchObject({ text: "1 completed", filters: [], activity: [] });
	await jobs.close();
	await h.jobs.close();
});
