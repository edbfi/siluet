import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { providerStore } from "../../db/provider-store";
import { openDelivery } from "../gallery/original-delivery.fixture";
import { createHistoryReader } from "./history-reader";
import { setup } from "./pair-handoff.fixture";

test("manual Refresh is available only in the guarded detail for the signed, currently listed job", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { id, jobs, controls } = h;
	const summary = async () => {
		const detail = await jobs.detail(id);
		if (!detail) throw Error("Missing guarded detail");
		return detail.job;
	};
	const closed = async () => {
		const job = await summary();
		expect(job.canRefresh).toBe(false);
		expect(job.retryable).toBe(false);
		expect(job.tracking).not.toBe("automatic");
	};
	try {
		// The signed receipt is one second after creation. A rolled-back clock cannot read it.
		await closed();
		controls.time += 1000;
		const ordinary = createHistoryReader(
			f.db,
			providerStore(f.db).jobReadability,
			() => controls.time,
		);
		expect((await ordinary.detail(id))?.job.canRefresh).toBe(false);
		controls.enabled = false;
		await closed();
		controls.enabled = true;
		const offered = await summary();
		expect(offered.canRefresh).toBe(true);
		expect(offered.nextReadAt).toBe(controls.time + 4000);
		expect(offered.tracking).toBe("paused");
		expect(offered.message).toContain("Refresh status");
		expect(offered.canLookup).toBe(false);
		expect(offered.retryable).toBe(false);
		expect(controls.reads).toBe(0);
		expect((await jobs.overview()).items[0]).toMatchObject({ anchor: { canRefresh: false } });
		expect((await jobs.list())[0]?.canRefresh).toBe(false);
		const until = controls.time + 7000;
		await f.db.use((db) =>
			db.run(sql`UPDATE provider_gate SET query_after=${until} WHERE provider='toapis'`),
		);
		expect((await summary()).nextReadAt).toBe(until);
		controls.time = until - 1;
		await jobs.refresh(id, "status");
		expect(controls.reads).toBe(0);
		controls.time = until;
		await f.db.use((db) =>
			db.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
				VALUES (${id},'saved','image/png',1,1,1,'ordinary',${controls.time})`),
		);
		await closed();
		await jobs.refresh(id, "status");
		expect(controls.reads).toBe(0);
		await f.db.use((db) => db.run(sql`DELETE FROM gallery_image WHERE job_id=${id}`));
		await jobs.refresh(id, "status");
		expect(controls.reads).toBe(1);
		expect(await summary()).toMatchObject({
			canRefresh: true,
			retryable: false,
			canLookup: false,
			missingRetryable: false,
			tracking: "done",
		});
		await f.db.use((db) => db.run(sql`UPDATE provider_inventory SET models='[]'`));
		await closed();
		expect((await summary()).message).toContain("Refresh status is unavailable for this task.");
		await f.db.use((db) => db.run(sql`UPDATE provider_inventory SET models='["happywan"]'`));
		expect((await summary()).canRefresh).toBe(true);
		await f.db.use((db) =>
			db.run(sql`UPDATE image_job SET pause_reason='private-task-id' WHERE id=${id}`),
		);
		await closed();
		await f.db.use((db) =>
			db.run(sql`UPDATE image_job SET pause_reason=NULL, task_id='changed' WHERE id=${id}`),
		);
		await closed();
		expect(controls.reads).toBe(1);
	} finally {
		await jobs.close();
	}
});

test.each(["completion", "recovery", "ordinary outcome"])(
	"a Save conflict during %s preserves billing and links without changing Save",
	async (mode) => {
		await using f = await openDelivery();
		const h = await setup(f);
		const { id, controls } = h;
		try {
			const recovery = mode === "recovery";
			const previous = recovery ? controls.expiry : null;
			if (recovery) {
				await h.refresh();
				await h.reopen();
				controls.expiry -= 60000;
				controls.wakes.length = 0;
			}
			const intents = () =>
				f.db.use((db) =>
					db.all(sql`SELECT * FROM gallery_pair_member WHERE job_id=${id} ORDER BY position`),
				);
			const before = await intents();
			expect(before).toHaveLength(recovery ? 2 : 0);
			controls.settled = true;
			controls.beforeReply = async () => {
				await f.db.use((db) =>
					db.run(
						mode === "ordinary outcome"
							? sql`UPDATE image_job SET save_outcome='{"preview":true}' WHERE id=${id}`
							: sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${id},0)`,
					),
				);
			};
			if (recovery) await h.jobs.recoverPair?.(id);
			else await h.refresh();
			expect(
				await f.db.use((db) =>
					db.get(sql`SELECT read_token, completion_seen, expires_at, json_extract(billing,'$.status') AS status
						FROM image_job WHERE id=${id}`),
				),
			).toEqual({
				read_token: null,
				completion_seen: 1,
				expires_at: previous,
				status: "settled",
			});
			expect(await intents()).toEqual(before);
			expect(controls.wakes).toEqual([]);
			const files = (await h.jobs.resultMetadata([id])).get(id);
			expect(files).toHaveLength(4);
			for (const file of files ?? [])
				expect(file).toMatchObject({ state: "available", deadline: controls.expiry });
		} finally {
			await h.jobs.close();
		}
	},
);

test("an ordinary Save deadline appearing after reservation cancels the unsent Refresh", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { id, controls, jobs } = h;
	try {
		await f.db.use((db) =>
			db.run(sql`CREATE TRIGGER dispute AFTER UPDATE OF read_token ON image_job
			WHEN NEW.read_token IS NOT NULL BEGIN
				UPDATE image_job SET save_due=NEW.next_read_at WHERE id=NEW.id;
			END`),
		);
		await h.refresh();
		expect(controls.reads).toBe(0);
		expect(
			await f.db.use((db) =>
				db.get(sql`SELECT read_token, save_due IS NOT NULL AS reserved
					FROM image_job WHERE id=${id}`),
			),
		).toEqual({ read_token: null, reserved: 1 });
	} finally {
		await jobs.close();
	}
});
