import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { h3MaxShape } from "../../../../../tests/fixtures/video/real-clips";
import { galleryStagingStore } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore } from "../../db/save-intent";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import { insert } from "../gallery/seedream-save.fixture";
import { commitCapture, tenSeconds, writeClip } from "../gallery/video-limits.fixture";
import { capture } from "../queue/contracts/original-delivery";
import { validSharedClaim } from "../queue/contracts/shared-video-claim";
import {
	acceptedTrial,
	clip,
	created,
	day,
	due,
	finished,
	key,
	limited,
	openDelivery,
	stampedSuite,
	status,
	trackJobs,
	tryOrdinaryReads,
	withJobs,
} from "./seedance-pro.fixture";
import {
	beforeCommit,
	type Completed,
	completedTrial,
	openSave,
	otherStamp,
	pausedBody,
	sealFor,
} from "./seedance-pro-save.fixture";

type Saves = ReturnType<typeof openSave>;
const redirect = () =>
	new Response(null, { status: 302, headers: { Location: "https://media.example.net/b.mp4" } });
const stored = async (f: DeliveryFixture) =>
	(await readdir(f.db.directory)).filter((name) => /^(capture|original|gallery)-/.test(name));

// Where a change lands, and what the provider had already been asked for by then.
const points = {
	"before the claim": [],
	"at a redirect": ["download"],
	"during the body": ["download"],
	"at commit": ["download"],
};
async function changeAt(
	point: keyof typeof points,
	s: Saves,
	{ id, link }: Completed,
	work: () => Promise<unknown>,
) {
	if (point === "before the claim") {
		await work();
		return s.run(id, link);
	}
	if (point === "at commit") {
		using _commit = beforeCommit(async () => void (await work()));
		return await s.run(id, link);
	}
	if (point === "at a redirect") {
		s.control.media = async () => {
			await work();
			return redirect();
		};
		return s.run(id, link);
	}
	const body = pausedBody();
	s.control.media = body.media;
	const running = s.run(id, link);
	await body.started;
	await work();
	body.release();
	return running;
}

const pending = { save_due: due, save_hold: null, save_attempt: null, save_tries: 0 };
const refused = { ...pending, save_due: null, save_hold: "unsupported" };
const causes: [string, (f: DeliveryFixture, trial: Completed) => Promise<unknown>, object][] = [
	["a removed key", (f) => providerStore(f.db).remove("poyo"), pending],
	[
		"the same key entered again",
		async (f, { current }) => {
			const creds = providerStore(f.db);
			const { revision } = await current();
			await creds.remove("poyo");
			await creds.save("poyo", key, due, true, revision + 1);
		},
		pending,
	],
	[
		"a broken seal",
		(_f, { change }) =>
			change(sql`contract=replace(contract,'"targetDigest":"','"targetDigest":"0')`),
		refused,
	],
	["another task", (_f, { change }) => change(sql`task_id='another-task'`), refused],
	["another build's seal", (_f, trial) => sealFor(trial, otherStamp(trial.stamp)), pending],
	[
		"a damaged binding suffix",
		(_f, { change }) => change(sql`binding='original-shared-single-v6:broken'`),
		pending,
	],
];

stampedSuite("Seedance Pro Save authority", () => {
	for (const point of Object.keys(points) as (keyof typeof points)[])
		test.each(causes)(`%s ${point} publishes nothing`, async (_name, change, want) => {
			await using f = await openDelivery();
			const trial = await completedTrial(f);
			await using s = openSave(f);
			await changeAt(point, s, trial, () => change(f, trial));
			expect(s.requests).toEqual(points[point]);
			expect(await trial.current()).toMatchObject(want);
			expect(await stored(f)).toEqual([]);
		});

	test.each(Object.keys(points) as (keyof typeof points)[])(
		"Remove %s wins over the transfer",
		async (point) => {
			await using f = await openDelivery();
			const trial = await completedTrial(f);
			await using s = openSave(f);
			await changeAt(point, s, trial, () => s.gallery.remove(trial.id));
			expect(s.requests).toEqual(points[point]);
			expect(await trial.current()).toMatchObject({
				...pending,
				save_due: null,
				save_hold: "removed",
			});
			expect(await stored(f)).toEqual([]);
		},
	);

	test.each([
		["link", day, { save_due: null, save_hold: "failed" }],
		["result", 3 * day, { save_due: null, save_hold: null }],
	] as const)(
		"an expired %s stops the next request but not a transfer that started in time",
		async (_name, wait, want) => {
			for (const point of ["before the claim", "at a redirect", "during the body"] as const) {
				await using f = await openDelivery();
				const trial = await completedTrial(f);
				await using s = openSave(f);
				await changeAt(point, s, trial, async () => {
					s.control.time = due + wait;
				});
				expect(s.requests, point).toEqual(points[point]);
				const finished = point === "during the body";
				expect(await trial.current(), point).toMatchObject(
					finished ? { save_due: null, save_hold: null } : want,
				);
				expect(await s.gallery.originals([trial.id]), point).toHaveLength(Number(finished));
			}
		},
	);

	test("shutdown during the body returns the claim without a try", async () => {
		await using f = await openDelivery();
		const trial = await completedTrial(f);
		await using s = openSave(f);
		await changeAt("during the body", s, trial, async () => void s.worker.close());
		expect(await trial.current()).toMatchObject(pending);
		expect(await stored(f)).toEqual([]);
	});

	test("shutdown after the last byte keeps the file for the next start", async () => {
		await using f = await openDelivery();
		const trial = await completedTrial(f);
		{
			await using s = openSave(f);
			await changeAt("at commit", s, trial, async () => void s.worker.close());
			expect(await s.gallery.originals([trial.id])).toMatchObject([{ classification: "pending" }]);
		}
		expect(await trial.current()).toMatchObject({ ...pending, save_due: null });
		await f.restart();
		await using s = openSave(f);
		await s.run();
		expect(s.requests).toEqual([]);
		expect(await s.gallery.originals([trial.id])).toMatchObject([{ classification: "verified" }]);
	});

	test("a replaced attempt cannot commit its file", async () => {
		await using f = await openDelivery();
		const trial = await completedTrial(f);
		await using s = openSave(f);
		// A trailing empty box makes the second download recognizable by its size.
		const second = Buffer.concat([h3MaxShape(), Buffer.from([0, 0, 0, 8]), Buffer.from("free")]);
		using _commit = beforeCommit(async () => {
			await trial.change(sql`save_attempt='newer'`);
			s.control.media = async () => {
				return new Response(second);
			};
		});
		await s.run(trial.id, trial.link);
		// The worker clears the unknown claim and starts again with one fresh read.
		expect(s.requests).toEqual(["download", "status", "download"]);
		expect(await s.gallery.originals([trial.id])).toMatchObject([
			{ classification: "verified", size: second.length },
		]);
	});

	test.each([
		[
			"a released charge",
			sql`UPDATE gallery_staging SET attempt=NULL,bytes=0`,
			["download", "status", "download"],
			{ save_due: null, save_hold: null },
		],
		["a missing signer", sql`DELETE FROM image_review_key`, ["download"], refused],
	])("%s at commit refuses the file", async (_name, change, requests, want) => {
		await using f = await openDelivery();
		const trial = await completedTrial(f);
		await using s = openSave(f);
		// The larger second file shows that the first one was never stored.
		const second = Buffer.concat([h3MaxShape(), Buffer.from([0, 0, 0, 8]), Buffer.from("free")]);
		using _commit = beforeCommit(async () => {
			await f.db.use((db) => db.run(change));
			s.control.media = async () => new Response(second);
		});
		await s.run(trial.id, trial.link);
		expect(s.requests).toEqual(requests);
		expect(await trial.current()).toMatchObject(want);
		expect((await s.gallery.originals([trial.id])).map((file) => file.size)).toEqual(
			requests.length > 1 ? [second.length] : [],
		);
	});

	const unknown = { save_due: due, save_hold: null, pause_reason: "unknown-status" };
	const failed = { save_due: null, save_hold: "failed" };
	const replies: [string, () => Response, object][] = [
		["running", () => status("running"), unknown],
		["not started", () => status("not_started"), unknown],
		["failed", () => status("failed"), unknown],
		["another task", () => status("finished", "other"), unknown],
		["no file", () => finished([]), failed],
		["two files", () => finished([clip, clip]), { save_due: null, save_hold: "unsupported" }],
		["a 500 error", () => new Response(null, { status: 500 }), failed],
		["a 429 limit", limited, failed],
	];
	test.each(replies)("a reply of %s never reopens a completed trial", async (...row) => {
		const [, reply, recovered] = row;
		const kept = { state: "completed", completion_seen: 1, expires_at: null, wallet_open: 0 };
		for (const when of ["Save pending", "saved", "recovering"] as const) {
			await using f = await openDelivery();
			const { id, link, current, charges } = await completedTrial(f);
			if (when === "recovering") await f.restart();
			await using s = openSave(f);
			if (when === "saved") await s.run(id, link);
			const { save_due, save_hold, save_outcome, billing } = await current();
			const reserved = await charges();
			s.control.reply = async () => reply();
			if (when === "recovering") await s.run();
			else await s.jobs.refresh(id, "status");
			expect(s.requests.at(-1), when).toBe("status");
			const settled = when === "recovering" ? recovered : { save_due, save_hold, save_outcome };
			expect(await current(), when).toMatchObject({ ...kept, ...settled, billing });
			if (when !== "recovering") expect(await charges(), when).toEqual(reserved);
			// Nothing polls it again, and a stored file stays available.
			await s.jobs.resume();
			expect(s.requests, when).not.toContain("schedule");
			expect(await s.gallery.originals([id]), when).toHaveLength(Number(when === "saved"));
		}
	});

	test("Refresh during a transfer neither repeats nor extends it", async () => {
		await using f = await openDelivery();
		const trial = await completedTrial(f);
		await using s = openSave(f);
		await changeAt("during the body", s, trial, () => s.jobs.refresh(trial.id, "status"));
		expect(s.requests).toEqual(["download", "status"]);
		expect(await trial.current()).toMatchObject({ ...pending, save_due: null });
	});

	test("a damaged binding suffix or another build's stamp stays out of Save", async () => {
		await using f = await openDelivery();
		const trial = await completedTrial(f);
		const { id, stamp, change, current, charges } = trial;
		const { binding, contract } = await current();
		const reserved = await charges();
		const saves = saveIntentStore(f.db);
		const other = await insert(f, true);
		await f.db.use((db) =>
			db.run(
				sql`UPDATE image_job SET save_due=${due},created_at=${created},submission_recorded_at=${created},revision=${trial.job.revision} WHERE id=${other}`,
			),
		);
		const queued = () => galleryStagingStore(f.db).charges();
		for (const damage of [
			() => change(sql`binding='original-shared-single-v6:broken'`),
			() => change(sql`contract=replace(contract,${stamp},${otherStamp(stamp)})`),
			() => sealFor(trial, otherStamp(stamp)),
		]) {
			await change(sql`binding=${binding},contract=${contract}`);
			await damage();
			const row = await current();
			for (const at of [due, due + day, due + 4 * day]) {
				expect(await saves.pendingSaves(at)).toMatchObject([{ id: other }]);
				expect(await saves.claim(id, "claim", at)).toBeUndefined();
				expect(await saves.claimExpired(id, "claim", at)).toBeUndefined();
			}
			await saves.staleLink(id, row.task_id ?? "", due + day);
			// The row keeps the first place in the line without blocking the next Save.
			const room = { bytes: capture.bytes, limit: 2 * capture.bytes, canSchedule: () => true };
			expect(await saves.claimStaged(other, "next", { ...room, clock: () => due })).toMatchObject({
				id: other,
			});
			await saves.release(other, "next");
			await f.db.use((db) =>
				db.run(sql`UPDATE gallery_staging SET attempt=NULL,bytes=0 WHERE job_id=${other}`),
			);
			await galleryStagingStore(f.db).prune();
			expect((await queued()).filter((charge) => charge.job_id === id)).toEqual(reserved);
			await f.db.use((db) => db.run(sql`UPDATE image_job SET save_due=NULL WHERE id=${other}`));
			await using s = openSave(f);
			s.control.time = due + 60_000;
			await s.run(id, trial.link);
			await s.jobs.refresh(id, "status");
			expect(await s.retry(id)).toBe(false);
			expect(s.requests).toEqual([]);
			expect(await current()).toEqual(row);
			expect(await charges()).toEqual(reserved);
			await f.db.use((db) => db.run(sql`UPDATE image_job SET save_due=${due} WHERE id=${other}`));
			await galleryStagingStore(f.db).enqueue(other);
		}
	});

	test("a missing binding settles as unsupported without a request", async () => {
		for (const [binding, foreign] of [
			["", false],
			["stripped", false],
			["stripped", true],
		] as const) {
			await using f = await openDelivery();
			const trial = await completedTrial(f);
			const { id, link, change, current, charges } = trial;
			if (foreign) await sealFor(trial, otherStamp(trial.stamp));
			await change(sql`binding=${binding}`);
			await using s = openSave(f);
			await s.run(id, link);
			await s.jobs.refresh(id, "status");
			expect(await s.retry(id)).toBe(false);
			expect(s.requests).toEqual([]);
			expect(await current()).toMatchObject(refused);
			expect(await charges()).toEqual([]);
		}
	});

	test("only the build that captured a file may check it", async () => {
		await using f = await openDelivery();
		const trial = await completedTrial(f);
		const { id, stamp, change, current } = trial;
		await commitCapture(f, id, await writeClip(f, tenSeconds(1920, 1088)), due);
		const own = await current();
		await sealFor(trial, otherStamp(stamp));
		const foreign = await current();
		await f.restart();
		const files = await stored(f);
		{
			await using s = openSave(f);
			await s.run(id, trial.link);
			expect(await s.worker.retryPreview(id)).toBe(false);
			expect(s.requests).toEqual([]);
			expect(await s.gallery.originals([id])).toMatchObject([{ classification: "unavailable" }]);
		}
		expect(await current()).toEqual(foreign);
		expect(await stored(f)).toEqual(files);
		await change(sql`contract=${own.contract}`);
		await f.restart();
		await using s = openSave(f);
		await s.run();
		expect(s.requests).toEqual([]);
		expect(await s.gallery.originals([id])).toMatchObject([{ classification: "verified" }]);
	});

	test("startup keeps this build's replacement reservation and releases another build's", async () => {
		await using f = await openDelivery();
		const trial = await completedTrial(f);
		const { id, sign, stamp, change, current } = trial;
		const attempt = crypto.randomUUID();
		// A replacement commits only after the claim and its due time are cleared.
		await change(sql`save_due=NULL`);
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
		await sealFor(trial, otherStamp(stamp));
		expect(validSharedClaim(await current(), sign, "replay")).toBe(true);
		expect(await restarted()).toMatchObject([{ job_id: id, attempt: null, bytes: 0 }]);
	});

	test("another build's crashed claim is returned without a try", async () => {
		await using f = await openDelivery();
		const trial = await completedTrial(f);
		await sealFor(trial, otherStamp(trial.stamp));
		const row = await trial.current();
		await trial.change(sql`save_attempt='old',save_claimed_at=${due}`);
		await f.reopenInstallation();
		await saveIntentStore(f.db).recoverCrashed(due + 100);
		expect(await trial.current()).toEqual(row);
	});

	test.each(["waiting", "running"])(
		"no ordinary read reaches a %s trial, and its own reader still works",
		async (state) => {
			await using f = await openDelivery();
			const { id, control, read, change, current, starts } = await acceptedTrial(f);
			if (state === "running") {
				control.reply = async () => status("running");
				expect(await read()).toBe(true);
			}
			await change(sql`next_read_at=${due}`);
			f.calls.length = 0;
			const before = [await current(), await starts()];
			expect(before[0]).toMatchObject({ state, pause_reason: null });
			await withJobs(
				trackJobs(f, () => due + 60_000),
				(jobs) => tryOrdinaryReads(jobs, id, "claimed"),
			);
			expect(f.calls).toEqual([]);
			// A refused read would still pause the job and use a query start.
			expect([await current(), await starts()]).toEqual(before);
			control.time = due + 60_000;
			control.reply = async () => status("running");
			expect(await read(await current())).toBe(true);
			expect(await current()).toMatchObject({ state: "running", pause_reason: null });
		},
	);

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
});
