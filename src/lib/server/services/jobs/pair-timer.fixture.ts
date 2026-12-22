import { expect } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { type DeliveryFixture, now } from "../gallery/original-delivery.fixture";
import { pairFixture } from "../queue/happywan-pair.fixture";
import { createJobTracking } from "./tracking";

/** Acknowledged pairs under a controlled polling timer. */
export async function pendingPair(f: DeliveryFixture, count = 1) {
	const pairs = [await pairFixture(f.db)];
	while (pairs.length < count) pairs.push(await pairFixture(f.db));
	const [{ job, dispatch }] = pairs as [(typeof pairs)[number]];
	const store = providerStore(f.db);
	await store.save("toapis", dispatch.key, now, false, 0);
	await f.db.use(async (db) => {
		await db.run(
			sql`INSERT INTO provider_inventory VALUES ('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`,
		);
		for (const { job } of pairs)
			await db.run(sql`UPDATE image_job SET contract=${job.contract} WHERE id=${job.id}`);
	});
	const timers = new Map<() => Promise<void>, number>();
	const c = {
		time: now,
		reads: 0,
		sent: [] as { id: string; at: number }[],
		enabled: true,
		beforeReply: async () => {},
		/** Null hides the saved key. */
		credential: async (): Promise<unknown> => undefined,
	};
	const task = { object: "generation.task", model: "happywan" };
	let accepted = 0;
	const track = () =>
		createJobTracking(
			f.db,
			{
				...store,
				credential: async (...args) => {
					if ((await c.credential()) === null) return null;
					return store.credential(...args);
				},
			},
			{
				now: () => c.time,
				random: () => 0,
				scheduleRead: () => {
					throw Error("ordinary poll");
				},
				offlinePair: {
					enabled: () => c.enabled,
					respond: () =>
						Response.json({
							...task,
							id: `pair_ack_${++accepted}`,
							status: "queued",
							client_business_id: "assigned",
						}),
					status: async (id) => {
						c.reads++;
						c.sent.push({ id, at: c.time });
						await c.beforeReply();
						return Response.json({ ...task, id, status: "in_progress" });
					},
					statusTimer: (run, delay) => {
						timers.set(run, c.time + delay);
						return () => timers.delete(run);
					},
				},
			},
		);
	let jobs = track();
	try {
		for (const { job, dispatch } of pairs)
			await jobs.dispatchVideo(job.id, dispatch.key, dispatch.target, dispatch.proof);
	} catch (e) {
		await jobs.close();
		throw e;
	}
	return {
		id: job.id,
		ids: pairs.map((pair) => pair.job.id),
		c,
		timers,
		get jobs() {
			return jobs;
		},
		job: () => imageJobStore(f.db).get(job.id),
		async restart() {
			await jobs.close();
			jobs = track();
			await jobs.resume();
		},
		tick(at: number) {
			expect([...timers.values()]).toEqual([at]);
			const run = timers.keys().next().value;
			if (!run) throw Error("missing wake");
			return run;
		},
		async [Symbol.asyncDispose]() {
			await jobs.close();
		},
	};
}
