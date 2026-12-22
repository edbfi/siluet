import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import poyo from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { seedanceProTextEvidence } from "../../../../../scripts/media-catalog/providers/poyo/seedance-pro-text";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { fileAttemptStore } from "../../db/file-attempt";
import { originalRecords } from "../../db/gallery-original";
import { galleryStagingStore } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import type { Installation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { createDraftBatches } from "../file-edit/draft-batches";
import { inClaim } from "../file-edit/in-claim.fixture";
import type { DraftTerms } from "../file-edit/numbered-copies";
import { createAutoSave } from "../gallery/auto-save";
import { type DeliveryFixture, openDelivery } from "../gallery/original-delivery.fixture";
import { queryHolds } from "../jobs/query-holds";
import { trackJobs, tryOrdinaryReads, withJobs } from "../jobs/seedance-pro.fixture";
import { readSeedanceTrial } from "../jobs/seedance-status";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	sealSharedJob,
	sharedClaims,
	sharedDispatchProof,
	validSharedClaim,
} from "./contracts/shared-video-claim";
import { videoDispatchCheck } from "./contracts/video-dispatch";
import {
	createDerivedVideoQueue,
	type DerivedVideoOptions,
	parseDerivedVideoRequest,
} from "./derived-video";

const evidence = seedanceProTextEvidence();
if (!evidence) throw Error("Missing trial evidence");
const trial = { stamp: `${"a".repeat(40)} ${"b".repeat(40)} seedance-pro-candidate`, evidence };
const feeds = { poyo: decodePoyoPricingFeed(poyo), poyoBasis };
const now = () => Date.parse(poyo.confirmedAt);
const model = "seedance-1.0-pro";
const operation = "text-to-video";
function request(duration = 5, resolution = "1080p") {
	const live = parseDerivedVideoRequest({
		operationKey: { provider: "poyo", model, route: "POST /api/generate/submit", operation },
		draft: { model, operation, prompt: "harbour", options: { duration, resolution } },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!live) throw Error("Invalid Pro text fixture");
	return live;
}

function queue(f: DeliveryFixture, options: DerivedVideoOptions = {}, db: Installation = f.db) {
	return createDerivedVideoQueue(
		db,
		createVideoAccess(db, providerStore(db)),
		async () => {
			f.calls.push("dispatch");
		},
		{ now, feeds: async () => feeds, ...options },
	);
}

test.each([5, 10])(
	"offline %i s Pro text binds the build, quote and wording without enabling dispatch",
	async (duration) => {
		await using f = await openDelivery();
		const live = request(duration);
		const sign = await f.db.use(reviewSignerIn);
		const drafts =
			duration === 10 ? { batches: createDraftBatches(10, now), runtime: "trial" } : undefined;
		const q = await queue(f, { seedanceTrial: () => trial, drafts });
		const review = await q.review("owner", live);
		if (!("token" in review)) throw Error("Missing trial Review");
		expect(review).toMatchObject({
			blockers: [],
			requiresConsent: false,
			requiresAcknowledgement: false,
			quote: { status: "known", perRequest: duration === 5 ? "43" : "86" },
		});
		const { token } = review;
		const id = token.split(".")[0];
		const submit = { ...live, token };
		expect(await q.submit("owner", { ...submit, acknowledgeD4: true })).toEqual({
			error: "invalid",
		});
		expect(await q.submit("owner", submit)).toEqual({ jobId: id });
		const key = "fixture-key";
		const target = {
			provider: "poyo",
			body: {
				model,
				input: { prompt: "harbour", duration, resolution: "1080p", enable_safety_checker: false },
			},
		} as const;
		const job = await imageJobStore(f.db).get(id);
		if (!job?.contract) throw Error("Missing trial");
		const stored = JSON.parse(job.contract);
		expect(job).toMatchObject({
			state: "rejected",
			skipped: "interrupted",
			dispatch_started_at: null,
			wallet_open: 0,
		});
		expect(stored).toMatchObject({
			candidateStamp: trial.stamp,
			revision: "51e1b3557cb54ff486c8781af96f687e151aa3b3",
			delivery: { version: 6, settings: { duration } },
			inputTags: [],
			targetDigest: sign("shared-single-video-target-v1", id, target),
		});
		const proof = sharedDispatchProof(sign, id, stored.seal, key, target);
		const pending = {
			...job,
			state: "submitting" as const,
			submission_recorded_at: null,
			skipped: null,
		};
		expect(validSharedClaim(pending, sign, "replay")).toBeTrue();
		expect(
			validSharedClaim({ ...pending, submission_recorded_at: job.created_at }, sign, "replay"),
		).toBeFalse();
		expect(validSharedClaim(pending, sign, { key, target, proof })).toBeFalse();
		expect(validSharedClaim(job, sign, "replay")).toBeTrue();
		expect(JSON.parse(job.video_terms ?? "[]")).toContain(
			"Expect one video. Poyo.ai shows an MP4 example. The format and codec are not guaranteed.",
		);
		expect(validSharedClaim({ ...job, video_terms: "[]" }, sign, "replay")).toBeFalse();
		expect(
			validSharedClaim(
				{ ...job, contract: job.contract.replace(trial.stamp, trial.stamp.replace("a", "c")) },
				sign,
				"replay",
			),
		).toBeFalse();
		if (duration === 10) {
			expect(
				await f.db.use((tx) =>
					tx.get(sql`SELECT live,handoff_at FROM draft_member WHERE job_id=${id}`),
				),
			).toEqual({ live: 0, handoff_at: null });
			const tracker = () =>
				createJobTracking(f.db, providerStore(f.db), {
					now: () => now() + 1,
					fetch: async () => {
						f.calls.push("provider");
						throw Error("Unexpected request");
					},
				});
			const tracking = tracker();
			// Recreate a crash just before the local draft finalizer runs.
			await f.db.use((tx) =>
				tx.run(
					sql`UPDATE image_job SET state='submitting',submission_recorded_at=NULL,skipped=NULL WHERE id=${id}`,
				),
			);
			await f.db.use((tx) => tx.run(sql`UPDATE draft_member SET live=1 WHERE job_id=${id}`));
			try {
				await tracking.dispatchVideo(id, key, target, proof);
			} finally {
				await tracking.close();
			}
			expect(await imageJobStore(f.db).get(id)).toMatchObject({
				state: "submitting",
				dispatch_started_at: null,
				wallet_open: 0,
			});
			const started = now() + 1;
			await f.db.use((db) =>
				db.transaction(async (tx) => {
					await tx.run(sql`UPDATE image_job SET dispatch_started_at=${started} WHERE id=${id}`);
					expect(
						await videoDispatchCheck(id, key, target, started, undefined, proof)(tx),
					).toBeFalse();
					await tx.run(sql`UPDATE image_job SET dispatch_started_at=NULL WHERE id=${id}`);
				}),
			);
			await f.restart();
			await fileAttemptStore(f.db, "restarted").recover(now() + 1);
			const resumed = tracker();
			try {
				await resumed.resume();
			} finally {
				await resumed.close();
			}
			expect(
				await f.db.use((tx) =>
					tx.get(sql`SELECT live,handoff_at FROM draft_member WHERE job_id=${id}`),
				),
			).toEqual({ live: 0, handoff_at: null });
			expect(await imageJobStore(f.db).get(id)).toMatchObject({
				state: "rejected",
				skipped: "interrupted",
				wallet_open: 0,
			});
		}
		const ordinary = await queue(f, {
			feeds: async () => {
				throw Error("Replay read pricing");
			},
		});
		expect(await ordinary.submit("owner", submit)).toEqual({ jobId: id });
		expect(f.calls).toBeEmpty();
	},
);

test("only the current archive can use an unused approval, and an unknown price requires consent", async () => {
	await using f = await openDelivery();
	const live = request();
	const q = await queue(f, { seedanceTrial: () => trial, feeds: async () => ({}) });
	const review = await q.review("owner", live);
	if (!("token" in review)) throw Error("Missing trial Review");
	expect(review.requiresConsent).toBeTrue();
	const submit = { ...live, token: review.token };
	expect(await q.submit("owner", submit)).toEqual({ error: "invalid" });
	const sign = await f.db.use(reviewSignerIn);
	const uuid = crypto.randomUUID();
	const digest = review.token.split(".")[1];
	const ordinarySignature = sign(
		"derived-video-review-v1",
		uuid,
		digest,
		"owner",
		live.key,
		live.draft,
		1,
		0,
	);
	expect(
		await q.submit("owner", {
			...submit,
			acceptUnknown: true,
			token: [uuid, digest, ordinarySignature].join("."),
		}),
	).toMatchObject({ error: "stale" });
	const other = await queue(f, {
		seedanceTrial: () => ({ ...trial, stamp: trial.stamp.replace("a", "c") }),
		feeds: async () => ({}),
	});
	expect(await other.submit("owner", { ...submit, acceptUnknown: true })).toMatchObject({
		error: "stale",
	});
	const ordinary = await queue(f);
	expect(await ordinary.review("owner", live)).toEqual({ error: "invalid" });
	expect(await ordinary.submit("owner", { ...submit, acceptUnknown: true })).toEqual({
		error: "stale",
	});
	expect(await imageJobStore(f.db).list()).toBeEmpty();
	expect(f.calls).toBeEmpty();
});

test("trial withdrawal or changed evidence cannot leave a claim", async () => {
	await using f = await openDelivery();
	const live = request();
	const q = await queue(f, { seedanceTrial: () => trial });
	const review = await q.review("owner", live);
	if (!("token" in review)) throw Error("Missing trial Review");
	for (const options of [
		{ issueSharedOriginals: false, seedanceTrial: () => trial },
		{ seedanceTrial: () => ({ ...trial, stamp: "HEAD" }) },
	]) {
		const disabled = await queue(f, options);
		expect(await disabled.review("owner", live)).toEqual({ error: "invalid" });
		expect(await disabled.review("owner", request(5, "720p"))).toMatchObject({
			blockers: [],
			quote: { perRequest: "21" },
		});
	}
	let enabled = true;
	const withdrawing = await queue(f, {
		seedanceTrial: () => (enabled ? trial : null),
		feeds: async () => {
			enabled = false;
			return feeds;
		},
	});
	expect(await withdrawing.review("owner", live)).toEqual({ error: "invalid" });
	enabled = true;
	expect(await withdrawing.submit("owner", { ...live, token: review.token })).toMatchObject({
		error: "stale",
	});
	// Withdraw after the transaction has read back the inserted trial.
	const id = review.token.split(".")[0];
	let inserted = false;
	const db = inClaim("get", (row) => {
		if (row && typeof row === "object" && "id" in row && row.id === id) inserted = true;
	})(f.db);
	const changed = await queue(f, { seedanceTrial: () => (inserted ? null : trial) }, db);
	expect(await changed.submit("owner", { ...live, token: review.token })).toMatchObject({
		error: "stale",
	});
	expect(inserted).toBeTrue();
	expect(await imageJobStore(f.db).list()).toBeEmpty();
	expect(f.calls).toBeEmpty();
});

test("a changed trial row rolls back before the draft is admitted", async () => {
	await using f = await openDelivery();
	const drafts = {
		batches: createDraftBatches(10, now),
		runtime: "trial",
	};
	const q = await queue(f, { seedanceTrial: () => trial, drafts });
	const editor = {
		session: "session",
		composer: crypto.randomUUID(),
		revision: 0,
		attachments: [],
	};
	const live = request();
	const review = await q.review("owner", live, editor);
	if (!("token" in review && "batch" in review)) throw Error("Missing trial draft");
	const accepted = {
		...editor,
		terms: (review.batch as { terms: DraftTerms }).terms,
		acceptUploadCost: false,
	};
	const submit = { ...live, token: review.token };
	const id = review.token.split(".")[0];
	await f.db.use((tx) =>
		tx.run(
			sql`CREATE TRIGGER alter_trial AFTER INSERT ON image_job BEGIN UPDATE image_job SET video_terms='[]' WHERE id=NEW.id; END`,
		),
	);
	expect(await q.submit("owner", submit, accepted)).toMatchObject({ error: "stale" });
	expect(await imageJobStore(f.db).list()).toBeEmpty();
	await f.db.use((tx) => tx.run(sql`DROP TRIGGER alter_trial`));
	expect(await q.submit("owner", submit, accepted)).toEqual({ jobId: id });
	expect(
		await f.db.use((tx) =>
			tx.get(sql`SELECT live,handoff_at FROM draft_member WHERE job_id=${id}`),
		),
	).toEqual({ live: 0, handoff_at: null });
	const next = await q.review("owner", live, editor);
	if (!("token" in next && "batch" in next)) throw Error("Missing second trial Review");
	const terms = (next.batch as { terms: DraftTerms }).terms;
	expect(terms.batch).toBe(accepted.terms.batch);
	const second = next.token.split(".")[0];
	expect(second).not.toBe(id);
	expect(await q.submit("owner", { ...live, token: next.token }, { ...accepted, terms })).toEqual({
		jobId: second,
	});
	expect(
		await f.db.use((tx) =>
			tx.get(sql`SELECT position,live,handoff_at FROM draft_member WHERE job_id=${second}`),
		),
	).toEqual({ position: 2, live: 0, handoff_at: null });
	const crossed = await queue(f, {
		seedanceTrial: () => ({ ...trial, stamp: trial.stamp.replace("a", "c") }),
		drafts,
	});
	const other = await crossed.review("owner", live, editor);
	if (!("token" in other && "batch" in other)) throw Error("Missing changed build Review");
	expect((other.batch as { terms: DraftTerms }).terms.batch).not.toBe(terms.batch);
	expect(f.calls).toBeEmpty();
});

async function signedTrial(f: DeliveryFixture) {
	const sign = await f.db.use(reviewSignerIn);
	const q = await queue(f, { seedanceTrial: () => trial });
	const live = request();
	const review = await q.review("owner", live);
	if (!("token" in review)) throw Error("Missing trial Review");
	const id = review.token.split(".")[0];
	expect(await q.submit("owner", { ...live, token: review.token })).toEqual({ jobId: id });
	const job = await imageJobStore(f.db).get(id);
	if (!job?.contract) throw Error("Missing trial");
	const stored = JSON.parse(job.contract);
	const time = job.created_at + 1;
	const pending = {
		...job,
		state: "submitting" as const,
		submission_recorded_at: null,
		skipped: null,
	};
	const taskSeal = sign("shared-single-video-task-v1", stored.seal, "saved-task", time);
	const accepted = {
		...pending,
		state: "waiting" as const,
		task_id: "saved-task",
		submission_recorded_at: time,
		contract: JSON.stringify({ ...stored, taskSeal }),
	};
	return { sign, id, job, stored, time, pending, accepted };
}

test("a matching Pro stamp grants only the requested use of the signed claim", async () => {
	await using f = await openDelivery();
	const { sign, id, job, stored, time, pending, accepted } = await signedTrial(f);
	const rejected = {
		...job,
		skipped: null,
		rejection: "quota" as const,
		submission_recorded_at: time,
	};
	const target = {
		provider: "poyo",
		body: {
			model,
			input: { prompt: "harbour", duration: 5, resolution: "1080p", enable_safety_checker: false },
		},
	} as const;
	const proof = (key: string) => sharedDispatchProof(sign, id, stored.seal, key, target);
	const dispatch = { key: "fixture-key", target, proof: proof("fixture-key") };
	for (const stamp of [null, trial.stamp.replace("a", "c"), trial.stamp]) {
		const verify = sharedClaims(stamp);
		const match = stamp === trial.stamp;
		for (const [row, task, wallet, receipt] of [
			[pending, false, false, true],
			[accepted, true, true, false],
			[rejected, false, true, false],
			[job, false, false, false],
			[{ ...pending, state: "unknown" }, false, false, false],
		] as const) {
			expect(verify(row, sign, "replay")).toBeTrue();
			expect(verify(row, sign)).toBe(match && task);
			expect(verify(row, sign, "wallet")).toBe(match && wallet);
			expect(verify(row, sign, "receipt")).toBe(match && receipt);
			expect(verify(row, sign, dispatch)).toBe(match && receipt);
		}
	}
	const verify = sharedClaims(trial.stamp);
	for (const rejection of ["validation", "filtering", "authorization", "permission"] as const)
		expect(verify({ ...rejected, rejection }, sign, "wallet")).toBeTrue();
	for (const change of [{ skipped: "interrupted" }, { rejection: "quota" }] as const)
		for (const purpose of ["receipt", dispatch] as const)
			expect(verify({ ...pending, ...change }, sign, purpose)).toBeFalse();
	// Bind a different duration with a valid proof. Only the approved profile rules it out.
	const altered = {
		...target,
		body: { model, input: { ...target.body.input, duration: 10 } },
	} as const;
	const { seal: _, ...base } = stored;
	const body = { ...base, targetDigest: sign("shared-single-video-target-v1", id, altered) };
	const seal = sealSharedJob(sign, pending, body, "shared-single-video-claim-v1");
	const row = { ...pending, contract: JSON.stringify({ ...body, seal }) };
	expect(verify(row, sign, "receipt")).toBeTrue();
	expect(
		verify(row, sign, {
			key: dispatch.key,
			target: altered,
			proof: sharedDispatchProof(sign, id, seal, dispatch.key, altered),
		}),
	).toBeFalse();
	for (const change of [
		{ rejection: null },
		{ rejection: "media-input" as const },
		{ skipped: "interrupted" as const },
		{ submission_recorded_at: null },
		{ submission_recorded_at: time - 2 },
		{ submission_recorded_at: time + 0.5 },
	])
		expect(verify({ ...rejected, ...change }, sign, "wallet")).toBeFalse();
	for (const change of [
		{ task_id: "changed" },
		{ submission_recorded_at: time + 1 },
		{ rejection: "validation" as const },
		{ skipped: "interrupted" as const },
	]) {
		expect(verify({ ...accepted, ...change }, sign)).toBeFalse();
	}
	expect(verify({ ...pending, submission_recorded_at: time }, sign, "receipt")).toBeFalse();
	for (const change of [
		{ key: "", proof: proof("") },
		{ key: "other" },
		{ proof: "wrong" },
		{ target: { ...target, body: { model, input: { ...target.body.input, prompt: "changed" } } } },
	]) {
		expect(verify(pending, sign, { ...dispatch, ...change })).toBeFalse();
	}
});

test("the regular build refuses a signed, due Pro status read before the credential", async () => {
	await using f = await openDelivery();
	const { sign, id, time, accepted } = await signedTrial(f);
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET state='waiting',skipped=NULL,poll_deadline=${time + 300000},updated_at=${time},
 task_id=${accepted.task_id},submission_recorded_at=${time},next_read_at=${time + 5000},
 contract=${accepted.contract} WHERE id=${id}`),
	);
	const due = await imageJobStore(f.db).get(id);
	if (!due) throw Error("Missing acknowledged job");
	expect(sharedClaims(trial.stamp)(due, sign)).toBeTrue();
	const attempts: string[] = [];
	expect(
		await readSeedanceTrial(
			{
				installation: f.db,
				fixture: {
					enabled: () => true,
					request: () => {
						attempts.push("request");
						return null;
					},
				},
				credential: async () => {
					attempts.push("credential");
					return { key: "fixture-key", revision: due.revision };
				},
				closed: () => false,
				now: () => time + 5000,
				random: () => 0,
				holdQuery: queryHolds(),
			},
			due,
		),
	).toBe("refused");
	expect(attempts).toEqual([]);
	expect(await imageJobStore(f.db).get(id)).toEqual(due);
});

test("the regular build never checks a captured Pro file", async () => {
	await using f = await openDelivery();
	const { sign, id, time, accepted } = await signedTrial(f);
	await f.db.use(async (db) => {
		await db.run(sql`UPDATE image_job SET state='completed',skipped=NULL,completion_seen=1,poll_deadline=${time + 300000},
 task_id=${accepted.task_id},submission_recorded_at=${time},contract=${accepted.contract} WHERE id=${id}`);
		await db.run(sql`INSERT INTO gallery_original
 (job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
 VALUES (${id},1,${"a".repeat(32)},${crypto.randomUUID()},'video',1,'1/2/3',${"b".repeat(64)},'pending',1,0)`);
	});
	const job = await imageJobStore(f.db).get(id);
	if (!job) throw Error("Missing completed trial");
	expect(sharedClaims(trial.stamp)(job, sign)).toBeTrue();
	const files = () => f.db.use((db) => db.all(sql`SELECT * FROM gallery_original`));
	const before = await files();
	const refuse = async () => {
		f.calls.push("request");
		throw Error("Unexpected request");
	};
	f.worker = createAutoSave(f.db, {
		now: () => time + 5000,
		readability: providerStore(f.db).jobReadability,
		readForSave: refuse,
		transport: { resolve: refuse, request: refuse },
	});
	f.worker.start();
	await f.worker.idle();
	// The missing file shows that nothing opened it. A check would have recorded the loss.
	expect(await files()).toEqual(before);
	expect(await imageJobStore(f.db).get(id)).toEqual(job);
	expect(f.calls).toEqual([]);
});

test.each(["waiting", "running", "completed"])(
	"the regular build never reads a %s Pro task",
	async (state) => {
		await using f = await openDelivery();
		const { sign, id, time, accepted } = await signedTrial(f);
		const due = time + 5000;
		await f.db.use((db) =>
			db.run(sql`UPDATE image_job SET state=${state},skipped=NULL,poll_deadline=${time + 300000},
 task_id=${accepted.task_id},submission_recorded_at=${time},contract=${accepted.contract},next_read_at=${due} WHERE id=${id}`),
		);
		if (state === "completed")
			await f.db.use((db) =>
				db.run(
					sql`UPDATE image_job SET completion_seen=1,save_due=${time},save_attempt='claimed',save_claimed_at=${time} WHERE id=${id}`,
				),
			);
		const job = await imageJobStore(f.db).get(id);
		if (!job) throw Error("Missing trial");
		expect(sharedClaims(trial.stamp)(job, sign)).toBeTrue();
		await withJobs(
			trackJobs(f, () => due + 60_000),
			(jobs) => tryOrdinaryReads(jobs, id, "claimed"),
		);
		expect(f.calls).toEqual([]);
		expect(await imageJobStore(f.db).get(id)).toEqual(job);
	},
);

test("the regular build never saves a completed Pro trial", async () => {
	await using f = await openDelivery();
	const { sign, id, time, accepted } = await signedTrial(f);
	const day = 86_400_000;
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET state='completed',skipped=NULL,completion_seen=1,poll_deadline=${time + 300000},
 task_id=${accepted.task_id},submission_recorded_at=${time},contract=${accepted.contract},
 save_due=${time},save_outcome=${JSON.stringify({ retryUntil: time + day })} WHERE id=${id}`),
	);
	await galleryStagingStore(f.db).enqueue(id);
	const job = await imageJobStore(f.db).get(id);
	if (!job?.task_id) throw Error("Missing completed trial");
	expect(sharedClaims(trial.stamp)(job, sign)).toBeTrue();
	const refuse = async () => {
		f.calls.push("request");
		throw Error("Unexpected request");
	};
	let at = time + 5000;
	const worker = createAutoSave(f.db, {
		now: () => at,
		readability: providerStore(f.db).jobReadability,
		readForSave: refuse,
		transport: { resolve: refuse, request: refuse },
	});
	f.worker = worker;
	worker.deliver(id, {
		jobId: id,
		taskId: job.task_id,
		url: "https://media.example.org/clip.mp4",
		fallback: null,
		observedAt: time,
		expiresAt: time + day,
	});
	worker.start();
	await worker.idle();
	expect(await worker.retry(id)).toBeFalse();
	expect(await worker.retryPreview(id)).toBeFalse();
	expect(await imageJobStore(f.db).get(id)).toEqual(job);
	// Its ordinary deadline can still close the Save locally.
	at = time + day;
	worker.recheck();
	await worker.idle();
	expect(await imageJobStore(f.db).get(id)).toMatchObject({
		save_due: null,
		save_hold: "unsupported",
	});
	expect(await worker.retry(id)).toBeFalse();
	expect(f.calls).toEqual([]);
	expect(await originalRecords(f.db).list(id)).toEqual([]);
});
