import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { saveIntentStore } from "../../db/save-intent";
import { expiredSave, resultEnd, saveEnd } from "../../db/set-retry";
import { delivery, now, openDelivery } from "../gallery/original-delivery.fixture";
import { day } from "../gallery/seedream-save.fixture";
import { completedSeedream } from "../gallery/single-delivery.fixture";
import {
	originalLinkExpiresAt,
	resultExpiresAt,
	saveExpired,
	saveExpiresAt,
} from "./result-window";

const shared = "01a3185c-5000-7678-9abc-def012345678";

test.each([
	["ToAPIs retention", 7, "toapis", now, now + 31 * day, now + 30 * day],
	["ToAPIs expiry", 7, "toapis", now, now + 8 * day, now + 8 * day],
	["ToAPIs creation", 7, "toapis", null, null, now + 30 * day - 1000],
	["Poyo retention", 7, "poyo", now, now + 4 * day, now + 3 * day],
	["Poyo expiry", 7, "poyo", now, now + 100, now + 100],
	["Poyo creation", 7, "poyo", null, null, now + 3 * day - 1000],
	["unknown provider", 7, "unknown", now, null, 0],
	["negative start", 7, "poyo", -1, null, 0],
	["noninteger expiry", 7, "toapis", now, now + 0.5, 0],
	["overflow", 7, "toapis", Number.MAX_SAFE_INTEGER, null, 0],
	["legacy", 4, "poyo", now, now + 4 * day, now + 4 * day],
	["H3", 5, "poyo", now, null, now + 3 * day],
	["Wan", 6, "poyo", now, now + 4 * day, now + 4 * day],
	["Seedream", 8, "poyo", now, null, now + 3 * day],
] as const)(
	"SQL and services agree on the result window (%s)",
	async (_, version, provider, start, expiry, end) => {
		await using f = await openDelivery();
		const id = shared.replace("-7", `-${version}`);
		// Project even providers that the installation CHECK would reject.
		const job = await f.db.use((tx) =>
			tx.get<ImageJob & { result: number; saved: number; before: number; at: number }>(
				sql`WITH image_job(id,binding,provider,created_at,submission_recorded_at,expires_at,save_outcome) AS
				(VALUES(${id},'plain',${provider},${now - 1000},${start},${expiry},NULL))
				SELECT *,${resultEnd} AS result,${saveEnd} AS saved,
				${expiredSave(end - 1)} AS before,${expiredSave(end)} AS at FROM image_job`,
			),
		);
		if (!job) throw new Error("Missing deadline projection");
		expect([job.result, job.saved, resultExpiresAt(job), saveExpiresAt(job)]).toEqual([
			end,
			end,
			end,
			end,
		]);
		if (end > 0) expect([job.before, saveExpired(job, end - 1)]).toEqual([0, false]);
		expect([job.at, saveExpired(job, end)]).toEqual([1, true]);
		if (version === 7) {
			const link = provider === "poyo" ? Math.min(end, now + day) : end;
			expect(originalLinkExpiresAt(job, now)).toBe(link);
		}
	},
);

test.each(["poyo", "toapis"] as const)(
	"a later observation cannot extend the %s Save after restart",
	async (provider) => {
		await using f = await openDelivery();
		const { id } = await completedSeedream(f);
		const first = now + 1000;
		const end = provider === "poyo" ? first + day : now + 30 * day;
		await f.db.use((tx) =>
			tx.run(sql`UPDATE image_job SET id=${shared},provider=${provider},submission_recorded_at=${now},
			expires_at=NULL,save_due=${now + 31 * day} WHERE id=${id}`),
		);
		const initial = await imageJobStore(f.db).get(shared);
		if (!initial) throw new Error("Missing initial job");
		const retryUntil = originalLinkExpiresAt(initial, first);
		await f.db.use((tx) =>
			tx.run(
				sql`UPDATE image_job SET save_outcome=${JSON.stringify({ retryUntil })} WHERE id=${shared}`,
			),
		);
		await f.restart();
		const job = await imageJobStore(f.db).get(shared);
		if (!job) throw new Error("Missing restarted job");
		const saves = saveIntentStore(f.db);
		expect([
			retryUntil,
			originalLinkExpiresAt(job, first + 1000),
			await saves.nextDue(now),
		]).toEqual([end, end, end]);
		expect(await saves.pendingSaves(end - 1)).toBeEmpty();
		expect(await saves.pendingSaves(end)).toHaveLength(1);
	},
);

test("the transient ToAPIs handoff does not stop a deferred Save after one day", async () => {
	await using f = await openDelivery();
	const { id } = await completedSeedream(f);
	const due = now + 2 * day;
	await f.db.use((tx) =>
		tx.run(sql`UPDATE image_job SET id=${shared},provider='toapis',submission_recorded_at=${now},
		expires_at=NULL,save_due=${due} WHERE id=${id}`),
	);
	f.start(
		shared,
		undefined,
		null,
		undefined,
		() => ({ ...delivery, jobId: shared, observedAt: now, expiresAt: now + 30 * day }),
		() => now + day,
	);
	await f.worker?.idle();
	expect(f.calls).toBeEmpty();
	expect(await imageJobStore(f.db).get(shared)).toMatchObject({ save_hold: null, save_due: due });
});
