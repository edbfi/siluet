import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { imageJobStore } from "../../db/image-job-store";
import type { Submission } from "../../providers/image-job";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import { validSharedClaim } from "../queue/contracts/shared-video-claim";
import { videoDispatchCheck } from "../queue/contracts/video-dispatch";
import { claimTrial, key, openDelivery, sentAt, stampedSuite, task } from "./seedance-pro.fixture";

const acceptance: Submission = { kind: "accepted", taskId: task };
const rejection: Submission = { kind: "rejected", reason: "quota" };

/** A trial whose request has been sent, but whose reply has not been recorded. */
async function sentTrial(f: DeliveryFixture) {
	const trial = await claimTrial(f);
	const store = imageJobStore(f.db);
	await trial.change(sql`dispatch_started_at=${sentAt},wallet_open=1`);
	const check = (proof = trial.proof) =>
		videoDispatchCheck(trial.id, key, trial.target, sentAt, undefined, proof);
	const record = async (reply: Submission, proof?: string) => {
		await store.recordSubmission(trial.id, reply, sentAt + 1, 5000, 0, undefined, check(proof));
		return trial.current();
	};
	const addPairStaging = () =>
		f.db.use((db) =>
			db.run(sql`INSERT INTO gallery_staging(job_id,media_position) VALUES (${trial.id},1)`),
		);
	const allowed = (proof?: string) => f.db.use((db) => db.transaction(check(proof)));
	return { ...trial, store, record, addPairStaging, allowed };
}
type SentTrial = Awaited<ReturnType<typeof sentTrial>>;

stampedSuite("Seedance Pro receipts and closing balance", () => {
	test.each([
		["an acceptance", acceptance],
		["a rejection", rejection],
	])("pair staging added after the send leaves %s uncertain", async (_name, reply) => {
		await using f = await openDelivery();
		const { record, addPairStaging, allowed } = await sentTrial(f);
		expect(await allowed()).toBe(true);
		await addPairStaging();
		expect(await record(reply)).toMatchObject({ state: "unknown", task_id: null });
	});

	test("a wrong proof or an already uncertain job cannot record an acceptance", async () => {
		await using f = await openDelivery();
		const { record, change, allowed } = await sentTrial(f);
		expect(await allowed("bad")).toBe(false);
		expect(await record(acceptance, "bad")).toMatchObject({ state: "unknown", task_id: null });
		await change(sql`state='unknown',submission_recorded_at=NULL`);
		expect(await allowed()).toBe(false);
		expect(await record(acceptance)).toMatchObject({ state: "unknown", task_id: null });
	});

	test("a skip, rejection or pair marker revokes an accepted trial's balance access", async () => {
		await using f = await openDelivery();
		const { sign, store, record, change } = await sentTrial(f);
		const job = await record(acceptance);
		expect(job).toMatchObject({ state: "waiting", task_id: task });
		expect(validSharedClaim(job, sign)).toBe(true);
		expect(await store.currentStatus(job, "wallet")).toBe(true);
		for (const set of [
			sql`skipped='interrupted'`,
			sql`skipped=NULL,rejection='quota'`,
			sql`rejection=NULL,save_outcome='{"pairRemoved":null}'`,
		]) {
			await change(set);
			expect(await store.currentStatus(job, "wallet")).toBe(false);
		}
	});

	test("an unchanged rejection may record its closing balance", async () => {
		await using f = await openDelivery();
		const { sign, store, record, current } = await sentTrial(f);
		const job = await record(rejection);
		expect(job).toMatchObject({ state: "rejected", wallet_open: 1 });
		expect(validSharedClaim(job, sign)).toBe(false);
		expect(await store.currentStatus(job, "wallet")).toBe(true);
		await store.finishWallet(job, "100", sentAt + 2);
		expect(await current()).toMatchObject({
			wallet_open: 0,
			wallet_after: "100",
			wallet_after_at: sentAt + 2,
		});
	});

	const changes: [string, (trial: SentTrial) => unknown][] = [
		["a local skip", ({ change }) => change(sql`skipped='interrupted'`)],
		["a different rejection", ({ change }) => change(sql`rejection='validation'`)],
		["a pair marker", ({ change }) => change(sql`save_outcome='{"pairIntent":null}'`)],
		["pair staging", ({ addPairStaging }) => addPairStaging()],
		[
			"another build's stamp",
			({ change, stamp }) =>
				change(sql`contract=replace(contract,${stamp},${`${"0".repeat(40)}${stamp.slice(40)}`})`),
		],
	];
	test.each(changes)("%s closes the balance interval without a sample", async (_name, alter) => {
		await using f = await openDelivery();
		const trial = await sentTrial(f);
		const job = await trial.record(rejection);
		await alter(trial);
		expect(await trial.store.currentStatus(job, "wallet")).toBe(false);
		await trial.store.finishWallet(job, "100", sentAt + 2);
		expect(await trial.current()).toMatchObject({
			wallet_open: 0,
			wallet_after: null,
			wallet_after_at: null,
		});
	});

	test("a media rejection closes without a sample", async () => {
		await using f = await openDelivery();
		const { store, record, current } = await sentTrial(f);
		const job = await record({ kind: "rejected", reason: "media-input" });
		expect(job.state).toBe("rejected");
		expect(await store.currentStatus(job, "wallet")).toBe(false);
		await store.finishWallet(job, "100", sentAt + 2);
		expect(await current()).toMatchObject({ wallet_open: 0, wallet_after: null });
	});

	test("a newer balance interval stays open", async () => {
		await using f = await openDelivery();
		const { store, record, change, current } = await sentTrial(f);
		const job = await record(rejection);
		await change(sql`wallet_finish_by=wallet_finish_by+1000`);
		expect(await store.currentStatus(job, "wallet")).toBe(false);
		await store.finishWallet(job, "100", sentAt + 2);
		expect(await current()).toMatchObject({ wallet_open: 1, wallet_after: null });
	});
});
