import { sql } from "drizzle-orm";
import { imageStagingLimit } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore } from "../../db/save-intent";
import { inClaim } from "../file-edit/in-claim.fixture";
import { createGallery } from "../gallery/gallery";
import { type DeliveryFixture, now } from "../gallery/original-delivery.fixture";
import { completedPair, pairFiles } from "../queue/happywan-pair.fixture";
import { createJobTracking } from "./tracking";

export async function setup(f: DeliveryFixture) {
	const { id } = await completedPair(f.db);
	await f.db.use(async (db) => {
		await db.run(
			sql`INSERT INTO provider_inventory VALUES ('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`,
		);
		await db.run(sql`UPDATE image_job SET state='waiting', completion_seen=0 WHERE id=${id}`);
	});
	const controls = {
		time: now,
		timers: new Map<() => Promise<void>, number>(),
		temporary: false,
		settled: false,
		beforeReply: async () => {},
		afterRead: (_row: unknown) => {},
		enabled: true,
		reads: 0,
		wakes: [] as string[],
		recheck: () => {},
		linksChanged: () => {},
		item: { ...pairFiles } as Record<string, unknown>,
		expiry: now + 300000,
	};
	const enabled = () => controls.enabled;
	const clock = () => controls.time;
	const tracking = () =>
		createJobTracking(
			inClaim("get", (value) => controls.afterRead(value))(f.db),
			providerStore(f.db),
			{
				now: clock,
				random: () => 0,
				onResultLinksChanged: () => controls.linksChanged(),
				offlinePair: {
					scheduleExpiry: (run, delay) => {
						controls.timers.set(run, controls.time + delay);
						return () => controls.timers.delete(run);
					},
					enabled,
					respond: () => {
						throw Error("unexpected send");
					},
					wake: (id: string) => {
						controls.wakes.push(id);
						controls.recheck();
					},
					status: async (task) => {
						controls.reads++;
						await controls.beforeReply();
						if (controls.temporary) return new Response(null, { status: 503 });
						return Response.json({
							id: task,
							object: "generation.task",
							model: "happywan",
							status: "completed",
							billing: controls.settled ? { status: "settled", credits: "5" } : undefined,
							expires_at: controls.expiry / 1000,
							result: { type: "video", data: [controls.item] },
						});
					},
				},
			},
		);
	let jobs = tracking();
	await jobs.resume();
	let saves = saveIntentStore(f.db, enabled);
	return {
		controls,
		id,
		/** Record when the ToAPIs model list was last checked. */
		checkModels: (at: number) =>
			f.db.use((db) => db.run(sql`UPDATE provider_inventory SET checked_at=${at}`)),
		get jobs() {
			return jobs;
		},
		tracking,
		get saves() {
			return saves;
		},
		async reopen() {
			await f.worker?.close();
			f.worker = undefined;
			await jobs.close();
			await f.reopenInstallation();
			controls.time += 15000;
			jobs = tracking();
			const tracker = jobs.pairWorker;
			const recovered = await createGallery(f.db).recover(
				tracker && { enabled: tracker.enabled, now: clock },
			);
			saves = saveIntentStore(f.db, enabled);
			await jobs.resume(recovered?.pairs);
			return recovered?.interrupted;
		},
		async refresh() {
			controls.time += 15000;
			await jobs.refresh(id, "status");
		},
		async claim(
			position: 1 | 2,
			free: (slot: number) => boolean = () => true,
			previousRevision?: string,
		) {
			const job = await imageJobStore(f.db).get(id);
			if (!job) throw Error("missing job");
			const claim = await saves.claimPairStaged(
				{ job, position, previousRevision, generation: 1, cause: "completion" },
				{
					clock,
					limit: imageStagingLimit,
					canSchedule: (_, slot) => free(slot === 0 ? 0 : slot.position),
					reserveWriter: () => () => {},
				},
			);
			if (!claim || typeof claim === "string") throw Error("missing claim");
			return claim;
		},
	};
}
