import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { now, openDelivery } from "../services/gallery/original-delivery.fixture";
import { pairFixture } from "../services/queue/happywan-pair.fixture";
import { jobsNeedCredential, legacyToapisJobCount } from "./image-job-store";
import { providerStore } from "./provider-store";

test("only the polling archive warns that an active pair needs the current ToAPIs key", async () => {
	await using f = await openDelivery();
	const { job, dispatch } = await pairFixture(f.db);
	const store = providerStore(f.db);
	await store.save("toapis", dispatch.key, now, false, 0);
	const needed = async (provider: "toapis" | "poyo" = "toapis", pairs?: boolean) =>
		(
			await f.db.use((db) =>
				db.get<{ needed: number }>(
					sql`SELECT ${jobsNeedCredential(provider, now, false, pairs)} AS needed`,
				),
			)
		)?.needed;
	const set = (change: ReturnType<typeof sql>) =>
		f.db.use((db) => db.run(sql`UPDATE image_job SET ${change} WHERE id=${job.id}`));

	for (const state of ["submitting", "waiting", "running"]) {
		await set(sql`contract=${job.contract},state=${state}`);
		expect(await needed()).toBe(0);
		expect(await needed("toapis", true)).toBe(1);
		expect(await needed("poyo", true)).toBe(0);
	}
	// Pairs accepted under the first contract version still need their key.
	await set(sql`contract=json_set(${job.contract},'$.delivery.version',1)`);
	expect(await needed("toapis", true)).toBe(1);
	expect(
		await f.db.use((db) => db.get(sql`SELECT ${legacyToapisJobCount(now, false)} AS count`)),
	).toEqual({ count: 0 });
	for (const change of [
		sql`state='failed'`,
		sql`contract='{'`,
		sql`contract=${job.contract}||char(0)`,
		sql`contract=json_set(${job.contract},'$.delivery.kind','single-video')`,
		sql`binding=binding||'0'`,
		sql`model='wan2.6'`,
		sql`operation='image-to-video'`,
		sql`business_id='lookup'`,
		sql`contract=json_set(${job.contract},'$.delivery.version',3)`,
		sql`contract=json_set(${job.contract},'$.delivery.version','2')`,
	]) {
		await set(
			sql`state='waiting',contract=${job.contract},binding=${job.binding},model='happywan',operation='text-to-video',business_id=NULL`,
		);
		await set(change);
		expect(await needed("toapis", true)).toBe(0);
	}
	await set(
		sql`state='waiting',contract=${job.contract},binding=${job.binding},model='happywan',operation='text-to-video',business_id=NULL`,
	);
	expect(await needed("toapis", true)).toBe(1);
	await store.save("toapis", "replacement", now + 1, false, 1);
	expect(await needed("toapis", true)).toBe(0);
});
