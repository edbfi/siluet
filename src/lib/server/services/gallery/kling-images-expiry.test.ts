import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { klingImagesFiles, klingImagesStatus } from "../../providers/poyo/kling-images.fixture";
import { poyoResultWindowMs } from "../jobs/result-window";
import { summarizeJob } from "../jobs/summary";
import { createJobTracking } from "../jobs/tracking";
import { completedSet } from "./kling-images-delivery.fixture";
import { delivery, now, openDelivery, trial } from "./original-delivery.fixture";

const cutoff = now + poyoResultWindowMs;

test.each(["delivered", "undelivered", "invalid link"])(
	"Kling reaches expiry during DNS with position 2 marked %s",
	async (other) => {
		await using fixture = await openDelivery();
		const { id } = await completedSet(fixture);
		let time = cutoff - 1;
		fixture.interrupt = async (at) => {
			if (at === "resolve") time = cutoff;
		};
		const set =
			other === "undelivered"
				? [delivery]
				: [delivery, other === "delivered" ? delivery : { url: null }];
		fixture.start(
			id,
			undefined,
			trial,
			referencePng,
			() => ({ taskId: "task", set }),
			() => time,
		);
		await fixture.worker?.idle();
		expect(time).toBe(cutoff);
		expect(fixture.calls).toBeEmpty();
		const job = await imageJobStore(fixture.db).get(id);
		if (!job) throw Error("Missing Kling job");
		expect(job).toMatchObject({ save_due: null, save_attempt: null, save_tries: 0 });
		const result = summarizeJob(job, true, time);
		if (other !== "invalid link") {
			expect(result).toMatchObject({ library: "expired", retryable: false });
			expect(job.save_outcome).toBeNull();
		} else {
			expect(result).toMatchObject({
				library: "failed",
				retryable: false,
				set: { members: [{ reason: "expired" }, { reason: "link" }] },
			});
		}
	},
);

test.each([
	["1 ms before", cutoff - 1, "failed"],
	["at", cutoff, "expired"],
	["with too many files at", cutoff, "unsupported"],
] as const)("Kling first completes %s the cutoff (%i ms, %s)", async (_, at, library) => {
	await using fixture = await openDelivery();
	const { id } = await completedSet(fixture);
	await fixture.db.use((tx) =>
		tx.run(sql`UPDATE image_job SET state='running',save_due=NULL WHERE id=${id}`),
	);
	let time = cutoff - 1;
	const jobs = createJobTracking(fixture.db, providerStore(fixture.db), {
		now: () => time,
		captureLimits: trial,
		fetch: async () => {
			fixture.calls.push("status");
			time = at;
			return klingImagesStatus(
				"finished",
				library === "unsupported" ? klingImagesFiles.slice(0, 3) : [],
				"task",
				64,
			);
		},
	});
	try {
		await jobs.refresh(id);
		fixture.start(undefined, undefined, trial, referencePng, undefined, () => time);
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual(["status"]);
		expect((await jobs.list())[0]).toMatchObject({
			state: "completed",
			library,
			retryable: at < cutoff,
		});
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			expires_at: null,
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		});
	} finally {
		await jobs.close();
	}
});
