import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore } from "../../db/save-intent";
import { createJobTracking } from "../jobs/tracking";
import { reviewSigner } from "../queue/review-signature";
import { now, openDelivery, trial } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { completedSeedream, completedVideo } from "./single-delivery.fixture";

test.each([
	"H3 settings",
	"H3 seconds",
	"H3 disclosures",
	"stripped",
	"missing",
	"copied",
	"settings",
	"revision",
	"catalog",
	"limits",
	"preview",
	"H3 preview",
	"H3 task",
	"task",
	"guard off",
	"seal",
	"binding",
	"unmarked",
	"runtime",
] as const)(
	"Save refuses an unqualified single-result claim before provider contact (%s)",
	async (change) => {
		await using fixture = await openDelivery();
		const job = change.startsWith("H3")
			? await completedVideo(fixture)
			: await completedSeedream(fixture);
		const { seal, taskSeal, ...terms } = JSON.parse(job.contract);
		let binding = job.binding;
		if (change === "H3 settings") terms.delivery.settings.duration++;
		if (change === "H3 seconds")
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET save_seconds=30 WHERE id=${job.id}`),
			);
		if (change === "H3 disclosures")
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET video_terms='[]' WHERE id=${job.id}`),
			);
		if (change === "settings") terms.delivery.settings.size = "16:9";
		if (change === "revision") terms.delivery.revision = "unknown";
		if (change === "catalog") terms.revision = "a".repeat(40);
		if (change === "limits") terms.delivery.capture.bytes++;
		if (change === "preview" || change === "H3 preview") terms.delivery.preview.bytes++;
		if (change === "task" || change === "H3 task")
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET task_id='replacement' WHERE id=${job.id}`),
			);
		if (change === "unmarked") binding = binding.slice(binding.indexOf(":") + 1);
		const sign = await reviewSigner(fixture.db);
		// Even a correctly signed profile must be one this build qualifies.
		const signed = sign("original-claim-v1", job.id, job.revision, binding, terms);
		let contract: string | null = JSON.stringify({
			...terms,
			seal: signed,
			taskSeal: sign("original-task-v1", signed, "task"),
		});
		if (change === "seal") contract = JSON.stringify({ ...terms, seal: "f".repeat(64), taskSeal });
		if (change === "binding") binding = "other";
		if (change === "stripped") {
			const { delivery, ...base } = terms;
			contract = JSON.stringify(base);
		}
		if (change === "missing") contract = null;
		if (change === "copied") {
			const other = await completedSeedream(fixture);
			contract = other.contract;
			binding = other.binding;
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET save_due=NULL WHERE id=${other.id}`),
			);
		}
		await fixture.db.use((tx) =>
			tx.run(sql`UPDATE image_job SET contract=${contract}, binding=${binding} WHERE id=${job.id}`),
		);
		await fixture.restart();
		fixture.start(
			change === "copied" ? job.id : undefined,
			undefined,
			change === "guard off"
				? null
				: change === "runtime"
					? { ...trial, totalMs: trial.totalMs + 1 }
					: trial,
		);
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual([]);
		expect(await imageJobStore(fixture.db).get(job.id)).toMatchObject({
			save_hold: "unsupported",
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		});
		expect(await originalStorage(fixture.db).get(job.id, 1)).toBeNull();
	},
);

test.each(["stripped claim", "changed H3 task"])(
	"Jobs refuses a %s before refreshing after restart",
	async (change) => {
		await using fixture = await openDelivery();
		const { id } =
			change === "stripped claim"
				? await completedSeedream(fixture)
				: await completedVideo(fixture);
		const field = change === "stripped claim" ? sql`contract=NULL` : sql`task_id='replacement'`;
		await fixture.db.use((tx) => tx.run(sql`UPDATE image_job SET ${field} WHERE id=${id}`));
		await fixture.restart();
		const jobs = createJobTracking(fixture.db, providerStore(fixture.db), {
			now: () => now + 10_000,
			captureLimits: trial,
			fetch: async () => {
				fixture.calls.push("status");
				return new Response(null, { status: 503 });
			},
		});
		try {
			await jobs.refresh(id);
			expect(fixture.calls).toBeEmpty();
			expect((await imageJobStore(fixture.db).get(id))?.pause_reason).toBe("held-contract");
		} finally {
			await jobs.close();
		}
	},
);
test.each(["image", "video"])(
	"an invalid expired %s in backoff settles without its key",
	async (kind) => {
		await using fixture = await openDelivery();
		const { id } =
			kind === "video" ? await completedVideo(fixture) : await completedSeedream(fixture);
		await fixture.db.use((tx) =>
			tx.run(
				sql`UPDATE image_job SET contract=NULL,save_due=${now + 30000},expires_at=${now} WHERE id=${id}`,
			),
		);
		await providerStore(fixture.db).remove("poyo");
		expect(await saveIntentStore(fixture.db).nextDue(now - 1)).toBe(now);
		fixture.start();
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual([]);
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			save_due: null,
			save_hold: null,
			save_attempt: null,
			save_tries: 0,
		});
	},
);
