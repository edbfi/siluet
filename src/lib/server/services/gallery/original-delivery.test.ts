import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore } from "../../db/save-intent";
import { originalClaimSql } from "../../db/set-retry";
import { createJobTracking } from "../jobs/tracking";
import { hasOriginalClaim, originalClaim } from "../queue/contracts/original-claim";
import { qualifiedSeedream } from "../queue/contracts/seedream-delivery";
import { reviewSigner } from "../queue/review-signature";
import { delivery, now, openDelivery, trial } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { completedSeedream, completedVideo } from "./single-delivery.fixture";

const reserved = "abcdef01-2345-8678-9abc-def012345678";

test("SQL and services agree on original markers, including unreadable contracts", async () => {
	await using fixture = await openDelivery();
	const legacy = crypto.randomUUID();
	const nested = (n: number) => "[".repeat(n) + "]".repeat(n);
	const cases = [
		[legacy, null, false],
		[legacy, "null", false],
		[legacy, '{"seal":"other"}', false],
		[legacy, '{"delivery":null}', true],
		[legacy, "", true],
		[legacy, "{", true],
		[legacy, "{}\0", true],
		[legacy, nested(500), false],
		[legacy, JSON.stringify({ text: '"'.repeat(2) + "[".repeat(1000) }), false],
		[legacy, nested(501), true],
		[legacy, `{"x":${nested(500)},"x":1}`, true],
		[reserved, null, true],
		[reserved + "\0x", null, false],
		[reserved.toUpperCase(), null, false],
		[reserved.replace("-9abc", "-7abc"), null, false],
		[reserved.replace("abcdef", "------"), null, false],
	] as const;
	for (const [id, contract, marked] of cases) {
		const row = await fixture.db.use((tx) =>
			tx.get<{ marked: number }>(sql`SELECT ${originalClaimSql} AS marked FROM
				(SELECT ${id} AS id,'plain' AS binding,${contract} AS contract) image_job`),
		);
		expect(row?.marked).toBe(Number(marked));
		expect(hasOriginalClaim({ id, contract, binding: "plain" })).toBe(marked);
	}
});

test.each(["null", "base", "sealed trial"])(
	"Save holds a reserved ID before any read after restart (%s)",
	async (shape) => {
		await using fixture = await openDelivery();
		const job = await completedSeedream(fixture);
		const profile = qualifiedSeedream();
		const { delivery: _delivery, ...base } = profile;
		const trialClaim = shape === "sealed trial";
		const binding = trialClaim ? job.binding : job.binding.slice("original-v1:".length);
		const contract = trialClaim
			? originalClaim(
					await reviewSigner(fixture.db),
					reserved,
					job.revision,
					binding,
					profile,
					"task",
				)
			: shape === "null"
				? null
				: JSON.stringify(base);
		await fixture.db.use((tx) =>
			tx.run(
				sql`UPDATE image_job SET id=${reserved},binding=${binding},contract=${contract} WHERE id=${job.id}`,
			),
		);
		await fixture.restart();
		if (trialClaim) fixture.start();
		else
			fixture.start(undefined, undefined, null, undefined, () => ({
				url: delivery.url,
				fallback: null,
			}));
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual([]);
		expect(await imageJobStore(fixture.db).get(reserved)).toMatchObject({
			save_hold: "unsupported",
			save_due: null,
			save_tries: 0,
		});
	},
);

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

test.each(["stripped claim", "reserved ID alone", "changed H3 task"])(
	"Jobs refuses a %s before refreshing after restart",
	async (change) => {
		await using fixture = await openDelivery();
		const video = change === "changed H3 task";
		const job = video ? await completedVideo(fixture) : await completedSeedream(fixture);
		const id = change === "reserved ID alone" ? reserved : job.id;
		const binding = id === reserved ? "plain" : job.binding;
		const field = video ? sql`task_id='replacement'` : sql`contract=NULL`;
		await fixture.db.use((tx) =>
			tx.run(sql`UPDATE image_job SET id=${id},binding=${binding},${field} WHERE id=${job.id}`),
		);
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
