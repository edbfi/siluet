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
