import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { galleryStagingStore } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore } from "../../db/save-intent";
import { createActivity } from "../activity/activity";
import { createAutoSave } from "../gallery/auto-save";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import { insert } from "../gallery/seedream-save.fixture";
import { capture } from "../queue/contracts/original-delivery";
import { sealSharedJob, validSharedClaim } from "../queue/contracts/shared-video-claim";
import { selectedJobs } from "./job-snapshot";
import {
	acceptedTrial,
	created,
	day,
	due,
	finished,
	openDelivery,
	stampedSuite,
	trackJobs,
	withJobs,
} from "./seedance-pro.fixture";
import type { OriginalDelivery } from "./tracking";

/** A completed trial that is waiting for a Save worker that understands the Pro limits. */
async function heldSave(f: DeliveryFixture) {
	const trial = await acceptedTrial(f);
	const sent: OriginalDelivery[] = [];
	await trial.read(trial.job, { deliver: (file) => sent.push(file) });
	f.calls.length = 0;
	const [delivery] = sent;
	if (!delivery) throw Error("Missing completed trial");
	const charges = () => galleryStagingStore(f.db).charges();
	const reserved = await charges();
	expect(reserved).toHaveLength(1);
	const completed = await trial.current();
	const expectHeld = async () => {
		expect(await charges()).toEqual(reserved);
		expect(await trial.current()).toEqual(completed);
	};
	return { ...trial, delivery, expectHeld };
}
const room = {
	clock: () => due,
	bytes: capture.bytes,
	limit: 2 * capture.bytes,
	canSchedule: () => true,
};

stampedSuite("Seedance Pro Save hold", () => {
	test("no Save claim, sweep or expiry can take a completed trial", async () => {
		await using f = await openDelivery();
		const { id, expectHeld } = await heldSave(f);
		const saves = saveIntentStore(f.db);
		expect(await saves.nextDue(due - 1)).toBeNull();
		expect(await saves.pendingSaves(due)).toBeEmpty();
		expect(await saves.claim(id, "claim", due)).toBeUndefined();
		expect(await saves.claimStaged(id, "claim", room)).toBeUndefined();
		expect(await saves.pendingSaves(due + day + 1)).toBeEmpty();
		expect(await saves.claimExpired(id, "expired", due + 4 * day)).toBeUndefined();
		await expectHeld();
	});

	test("a held trial does not block the next ordinary Save", async () => {
		await using f = await openDelivery();
		const { job, expectHeld } = await heldSave(f);
		const other = await insert(f, true);
		await f.db.use((db) =>
			db.run(
				sql`UPDATE image_job SET save_due=${due},created_at=${created},submission_recorded_at=${created},revision=${job.revision} WHERE id=${other}`,
			),
		);
		expect(await saveIntentStore(f.db).claimStaged(other, "following", room)).toMatchObject({
			id: other,
			save_attempt: "following",
		});
		await f.db.use((db) => db.run(sql`DELETE FROM gallery_staging WHERE job_id=${other}`));
		await expectHeld();
	});

	test.each([false, true])(
		"a crash and restart keep the reservation, during an attempt=%s",
		async (claimed) => {
			await using f = await openDelivery();
			const { change, expectHeld } = await heldSave(f);
			if (claimed) await change(sql`save_attempt='old',save_claimed_at=${due}`);
			await f.reopenInstallation();
			await saveIntentStore(f.db).recoverCrashed(due + 100);
			await galleryStagingStore(f.db).prune();
			await expectHeld();
		},
	);

	test("startup keeps this build's replacement reservation and releases another build's", async () => {
		await using f = await openDelivery();
		const { id, sign, stamp, change, current } = await heldSave(f);
		const attempt = crypto.randomUUID();
		await f.db.use(async (db) => {
			await db.run(sql`INSERT INTO gallery_original
				(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
				VALUES (${id},1,${"a".repeat(32)},${attempt},'video',1,'1/2/3',${"b".repeat(64)},'pending',1,1)`);
			await db.run(
				sql`UPDATE gallery_staging SET attempt=${attempt},bytes=${capture.bytes} WHERE job_id=${id}`,
			);
		});
		const restarted = async () => {
			await f.reopenInstallation();
			await saveIntentStore(f.db).recoverCrashed(due + 100);
			return galleryStagingStore(f.db).charges();
		};
		expect(await restarted()).toMatchObject([{ job_id: id, attempt, bytes: capture.bytes }]);
		// Seal the same job for another build, so only its stamp differs.
		const job = await current();
		const { seal: _seal, taskSeal: _taskSeal, ...stored } = JSON.parse(job.contract ?? "");
		const contract = { ...stored, candidateStamp: `${"0".repeat(40)}${stamp.slice(40)}` };
		const seal = sealSharedJob(sign, job, contract, "shared-single-video-claim-v1");
		const taskSeal = sign(
			"shared-single-video-task-v1",
			seal,
			job.task_id,
			job.submission_recorded_at,
		);
		await change(sql`contract=${JSON.stringify({ ...contract, seal, taskSeal })}`);
		expect(validSharedClaim(await current(), sign, "replay")).toBe(true);
		expect(await restarted()).toMatchObject([{ job_id: id, attempt: null, bytes: 0 }]);
	});

	test("a damaged binding or another build's stamp stays out of Save", async () => {
		await using f = await openDelivery();
		const { id, stamp, change, current } = await heldSave(f);
		const { binding } = await current();
		const saves = saveIntentStore(f.db);
		for (const set of [
			sql`binding='original-shared-single-v6:broken'`,
			sql`binding=${binding},contract=replace(contract,${stamp},${`${"0".repeat(40)}${stamp.slice(40)}`})`,
		]) {
			await change(set);
			expect(await saves.pendingSaves(due)).toBeEmpty();
			expect(await saves.claim(id, "claim", due)).toBeUndefined();
		}
	});

	test.each([true, false])("the Save worker stays idle, link handed over=%s", async (cached) => {
		await using f = await openDelivery();
		const { id, delivery, expectHeld } = await heldSave(f);
		f.worker = createAutoSave(f.db, {
			now: () => due,
			readability: providerStore(f.db).jobReadability,
			readForSave: async () => {
				f.calls.push("status");
				return { kind: "failed" };
			},
			transport: {
				resolve: async () => {
					f.calls.push("resolve");
					return "93.184.216.34";
				},
				request: async () => {
					f.calls.push("request");
					return new Response(null, { status: 404 });
				},
			},
		});
		if (cached) f.worker.deliver(id, delivery);
		f.worker.start();
		await f.worker.idle();
		expect(f.calls).toEqual([]);
		await expectHeld();
	});

	test("ordinary Jobs cannot retry the Save or read its status", async () => {
		await using f = await openDelivery();
		const { id, change } = await heldSave(f);
		await change(sql`pause_reason='credential-changed',next_read_at=${due}`);
		await withJobs(
			trackJobs(f, () => due + day / 2),
			async (jobs) => {
				expect(await jobs.refreshPausedSave(id)).toBe(false);
				expect(await jobs.readForSave(id)).toEqual({ kind: "paused", note: "held-contract" });
			},
		);
		expect(f.calls).toEqual([]);
	});

	test("Jobs never polls or offers Refresh for an accepted trial, even after a restart", async () => {
		await using f = await openDelivery();
		const { id, current, starts } = await acceptedTrial(f);
		const later = () => due + 10_000;
		await f.reopenInstallation();
		await withJobs(trackJobs(f, later), async (jobs) => {
			for (const view of [(await jobs.detail(id))?.job, (await jobs.list())[0]]) {
				expect(view).toMatchObject({ id, canRefresh: false });
				expect(view?.tracking).not.toBe("automatic");
			}
			await jobs.resume();
			await jobs.refresh(id, "status");
		});
		expect(await imageJobStore(f.db).reserveRead(id, "read", later, 1000, false)).toBeUndefined();
		expect(await starts()).toEqual([]);
		expect(f.calls).toEqual([]);
		expect((await current()).pause_reason).toBeNull();
	});

	async function views(f: DeliveryFixture, id: string, at: number) {
		const [job] = await f.db.use((db) => selectedJobs(db, [id], () => true, at));
		const readability = providerStore(f.db).jobReadability;
		const activity = createActivity(f.db, { read: () => undefined }, readability, () => at);
		return { job, active: (await activity.read()).items[0] };
	}

	// Jobs and Activity disagree here. Reconcile them before a build exposes the trial.
	test("a held Save shows as paused, then expired, in Jobs and as saving in Activity", async () => {
		await using f = await openDelivery();
		const { id, expectHeld } = await heldSave(f);
		for (const [at, library] of [
			[due, "paused"],
			[due + 4 * day, "expired"],
		] as const) {
			const { job, active } = await views(f, id, at);
			expect(job).toMatchObject({
				state: "completed",
				library,
				canRefresh: false,
				retryable: false,
				tracking: "done",
			});
			expect(active).toMatchObject({ phase: "saving" });
		}
		await expectHeld();
	});

	test.each([
		["failed", [], due],
		["unsupported", [null, null], due],
		["expired", undefined, due + 3 * day],
	])("a completion without a Save intent shows as %s in Jobs only", async (library, files, at) => {
		await using f = await openDelivery();
		const { id, control, read } = await acceptedTrial(f);
		control.reply = async () => {
			control.time = at;
			return finished(files);
		};
		expect(await read()).toBe(true);
		const { job, active } = await views(f, id, control.time);
		expect(job.library).toBe(library as typeof job.library);
		expect(active).toBeUndefined();
	});
});
