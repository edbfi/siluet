import { expect, spyOn, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { activityRows } from "../../db/activity-store";
import { imageJobStore } from "../../db/image-job-store";
import { providerKeyFilename } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { createDraftBatches } from "../file-edit/draft-batches";
import { inClaim } from "../file-edit/in-claim.fixture";
import type { DraftTerms } from "../file-edit/numbered-copies";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import { summarizeJob } from "../jobs/summary";
import { createJobTracking } from "../jobs/tracking";
import type { PromptSnapshot } from "../prompts/snapshot";
import { videoPrefill } from "../prompts/video-prefill";
import { createVideoAccess } from "../providers/video-access";
import { acknowledgePair, issuePairClaim, validPairClaim } from "./contracts/happywan-pair-claim";
import { happyWanPairProfile as profileV1 } from "./contracts/happywan-pair-v1";
import { happyWanPairProfile as profileV2 } from "./contracts/happywan-pair-v2";
import { sharedClosed, sharedVersion } from "./contracts/shared-video-binding";
import {
	sealSharedJob,
	sharedDistinctOutput,
	validSharedClaim,
} from "./contracts/shared-video-claim";
import { createDerivedVideoQueue, parseDerivedVideoRequest } from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";
import { pairFixture, settings, target } from "./happywan-pair.fixture";
import { sharedReviewId } from "./review-signature";
import { createSubmitGate, withProviderSendLock } from "./submit-gate";

test("a pair binds the accepted job, precise target and acknowledgement in independent domains", async () => {
	await using f = await openDelivery();
	const { job, sign, dispatch } = await pairFixture(f.db);
	expect(job.binding).toStartWith("original-shared-pair-v1:");
	expect(sharedVersion(job.binding)).toBeUndefined();
	expect(sharedClosed(job)).toBeTrue();
	expect(validSharedClaim(job, sign, "replay")).toBeFalse();
	expect(validPairClaim(job, sign, "replay")).toBeTrue();
	expect(validPairClaim(job, sign, dispatch)).toBeTrue();
	expect(job.contract).not.toContain(target.body.prompt);
	expect(job.contract).not.toContain(dispatch.key);
	expect(JSON.parse(job.contract).inputTags).toEqual([]);
	for (const changed of [
		{ key: "replacement" },
		{ proof: "x" },
		{ target: { ...target, body: { ...target.body, prompt: "Different" } } },
	])
		expect(validPairClaim(job, sign, { ...dispatch, ...changed })).toBeFalse();
	for (const changed of [
		{ id: crypto.randomUUID() },
		{ id: sharedReviewId(now) },
		{ binding: "a".repeat(64) },
		{ binding: job.binding?.replace("pair-v1", "single-v4") },
		{ revision: 2 },
		{ accepted_unknown: 0 },
		{ save_seconds: 15 },
		{ business_id: "lookup" },
		{ video_terms: "[]" },
		{ submission_recorded_at: now },
		{ file_phase: "edit-unknown" as const },
		{ quote: "{}" },
		{ created_at: now + 1 },
		{ contract: `${job.contract} ` },
	]) {
		expect(validPairClaim({ ...job, ...changed }, sign, "replay")).toBeFalse();
	}
	const task_id = "task-pair";
	const recorded = now + 1000;
	const contract = acknowledgePair(job, sign, task_id, recorded);
	if (!contract) throw Error("Missing signed task");
	const ack = {
		...job,
		state: "waiting" as const,
		submission_recorded_at: recorded,
		task_id,
		contract,
	};
	expect(validPairClaim(ack, sign)).toBeTrue();
	expect(validPairClaim(ack, sign, "replay")).toBeTrue();
	expect(validPairClaim(ack, sign, dispatch)).toBeFalse();
	expect(sharedDistinctOutput(ack, sign)).toBeUndefined();
	expect(validPairClaim({ ...ack, task_id: "other" }, sign)).toBeFalse();
	expect(validPairClaim({ ...ack, submission_recorded_at: now }, sign)).toBeFalse();
	expect(acknowledgePair(ack, sign, "other", recorded)).toBeNull();
	expect(acknowledgePair(job, sign, task_id, now - 1)).toBeNull();
	expect(acknowledgePair(job, sign, "bad task", recorded)).toBeNull();
	expect(f.calls).toBeEmpty();
});

test.each([1, 2])(
	"a v%i pair can replay and take a receipt after handoff but cannot start a send",
	async (version) => {
		await using f = await openDelivery();
		const { job, sign, dispatch } = await pairFixture(f.db);
		const delivery = version === 1 ? profileV1(settings) : profileV2(settings);
		if (!delivery) throw Error("Missing earlier pair");
		expect(delivery.version).toBe(version);
		expect(delivery.rowDigest).toBe(
			version === 1
				? "69e61e221621a2a166b48e2828939f6e72a014c6033666d465c47333ea44ceac"
				: "480052c037709447560088a4f6ba9ba2b2d993748009a61ad9f201b5a27d7fe1",
		);
		// Each generation signed the same target and guide, but different catalog rows.
		const { seal: _, ...agreement } = JSON.parse(job.contract);
		const stored = { ...agreement, rowDigest: delivery.rowDigest, delivery };
		for (const other of [1, 2, 3]) {
			if (version === other) continue;
			const mixed = { ...stored, delivery: { ...delivery, version: other } };
			const seal = sealSharedJob(sign, job, mixed, "shared-pair-claim-v1");
			const contract = JSON.stringify({ ...mixed, seal });
			expect(validPairClaim({ ...job, contract }, sign, "replay")).toBeFalse();
		}
		const seal = sealSharedJob(sign, job, stored, "shared-pair-claim-v1");
		const contract = JSON.stringify({ ...stored, seal });
		const pair = {
			...dispatch,
			proof: sign("shared-pair-dispatch-v1", job.id, seal, dispatch.key, target),
			started: now,
			latest: now,
			enabled: () => true,
		};
		const jobs = imageJobStore(f.db);
		await f.db.use((tx) =>
			tx.run(sql`UPDATE image_job SET contract=${contract} WHERE id=${job.id}`),
		);
		expect(validPairClaim({ ...job, contract }, sign, "replay")).toBeTrue();
		expect(await jobs.beginDispatch(job.id, "toapis", now, async () => true, pair)).toBeUndefined();

		// The previous version had already handed this request to the transport.
		await f.db.use((tx) =>
			tx.run(sql`UPDATE image_job SET dispatch_started_at=${now} WHERE id=${job.id}`),
		);
		const reply = { kind: "accepted", taskId: "prior-pair" } as const;
		const recorded = now + 1000;
		const accepted = await jobs.recordSubmission(
			job.id,
			reply,
			recorded,
			0,
			0,
			undefined,
			undefined,
			pair,
		);
		if (!accepted) throw Error("Missing historical receipt");
		expect(validPairClaim(accepted, sign)).toBeTrue();
		expect(accepted).toMatchObject({
			state: "waiting",
			task_id: reply.taskId,
			contract: JSON.stringify({
				...stored,
				seal,
				taskSeal: sign("shared-pair-task-v1", seal, reply.taskId, recorded),
			}),
		});
	},
);

test("pair issuance never signs a modified target, a correlated request or a different delivery", async () => {
	await using f = await openDelivery();
	const {
		job,
		sign,
		profile,
		dispatch: { key },
	} = await pairFixture(f.db);
	for (const changed of [
		{ body: { ...target.body, return_last_frame: false } },
		{ body: { ...target.body, reference_images: [] } },
		{ body: { ...target.body, watermark: true } },
		{ body: { ...target.body, prompt: "" } },
		{ body: { ...target.body, prompt: "🌊".repeat(25_001) } },
		{ business: "unexpected" },
		{ objects: ["video"] as const },
		{ checkTaskPrivacy: true as const },
		{ statuses: ["queued"] },
	])
		expect(issuePairClaim(sign, job, profile, { ...target, ...changed }, key)).toBeNull();
	expect(issuePairClaim(sign, { ...job, created_at: -1 }, profile, target, key)).toBeNull();
});

test("the text pair always requires empty input tags and the exact recovery agreement, even on replay", async () => {
	await using f = await openDelivery();
	const { job, sign } = await pairFixture(f.db);
	const { seal: original, ...agreement } = JSON.parse(job.contract);
	for (const edit of [
		{ inputTags: undefined },
		{ inputTags: ["a".repeat(64)] },
		{ submitObjects: ["video"] },
		{ recovery: undefined },
		{ rowDigest: "b".repeat(64) },
		{ delivery: { ...agreement.delivery, version: 1 } },
		{ delivery: { ...agreement.delivery, version: 2 } },
		{ delivery: { ...agreement.delivery, kind: "single-video" } },
		{ delivery: { ...agreement.delivery, result: { count: 2, roles: ["video", "last-frame"] } } },
		{ delivery: { ...agreement.delivery, settings: { ...settings, return_last_frame: false } } },
	]) {
		const stored = { ...agreement, ...edit };
		const seal = sign(
			"shared-pair-claim-v1",
			job.id,
			job.revision,
			job.binding,
			job.provider,
			job.model,
			job.operation,
			job.business_id,
			job.quote,
			job.accepted_unknown,
			job.video_terms,
			job.save_seconds,
			job.created_at,
			stored,
		);
		const contract = JSON.stringify({ ...stored, seal });
		expect(validPairClaim({ ...job, contract }, sign, "replay")).toBeFalse();
	}
	const recoded = JSON.stringify({ ...agreement, seal: [...Buffer.from(original)] });
	expect(validPairClaim({ ...job, contract: recoded }, sign, "replay")).toBeFalse();
});

async function pairRequest(f: Awaited<ReturnType<typeof openDelivery>>) {
	const store = providerStore(f.db);
	await store.save("toapis", "offline", now, false, 0);
	await f.db.use((tx) =>
		tx.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`),
	);
	const operationKey = {
		provider: "toapis",
		model: "happywan",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	} as const;
	const options = {
		duration: -1,
		resolution: "1080p",
		ratio: "16:9",
		audio: true,
		watermark: false,
		return_last_frame: true,
	};
	const request = parseDerivedVideoRequest({
		operationKey,
		draft: {
			model: "happywan",
			operation: "text-to-video",
			prompt: "  Wind in the grass  ",
			options,
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!request) throw Error("Missing request");
	const access = createVideoAccess(f.db, store);
	return { store, request, access, options };
}

test("fresh Reviews of an unchanged HappyWan pair draft add independent jobs to the same batch", async () => {
	await using f = await openDelivery();
	const { store, request, access } = await pairRequest(f);
	const editor = {
		session: "session",
		composer: crypto.randomUUID(),
		revision: 0,
		attachments: [],
	};
	const enabled = () => true;
	let batch: string | undefined;
	const approvals: { token: string; terms: DraftTerms; jobId: string }[] = [];
	const bodies: unknown[] = [];
	const jobs = createJobTracking(f.db, store, {
		now: () => now,
		fetch: async () => {
			throw Error("Unexpected ordinary transport");
		},
		offlinePair: {
			enabled,
			respond: (body) => {
				bodies.push(body);
				return Response.json({ ...receipt, id: `pair_${bodies.length}` });
			},
		},
	});
	try {
		const queue = await createDerivedVideoQueue(f.db, access, jobs.dispatchVideo, {
			now: () => now,
			drafts: { batches: createDraftBatches(10, () => now), runtime: "runtime" },
			feeds: async () => ({}),
			offlinePair: enabled,
		});
		for (const position of [1, 2]) {
			const review = await queue.review("owner", request, editor);
			if (!("token" in review && "batch" in review)) throw Error("Missing pair Review");
			const { terms } = review.batch as { terms: DraftTerms };
			batch ??= terms.batch;
			expect(review.batch).toMatchObject({ position, terms: { batch } });
			const jobId = review.token.split(".")[0];

			const click = { ...request, token: review.token, acceptUnknown: true, acceptTerms: true };
			const accepted = { ...editor, terms, acceptUploadCost: false };
			expect(await queue.submit("owner", click, accepted)).toEqual({ jobId });
			approvals.push({ token: review.token, terms, jobId });
			expect(await imageJobStore(f.db).get(jobId)).toMatchObject({
				state: "waiting",
				task_id: `pair_${position}`,
			});
		}
	} finally {
		await jobs.close();
	}
	await f.restart();
	const reopened = await createDerivedVideoQueue(
		f.db,
		createVideoAccess(f.db, providerStore(f.db)),
		async () => {
			throw Error("Unexpected replay dispatch");
		},
		{
			now: () => now,
			drafts: { batches: createDraftBatches(10, () => now), runtime: "reopened" },
			feeds: async () => {
				throw Error("Unexpected replay pricing");
			},
		},
	);
	for (const { token, terms, jobId } of approvals) {
		const click = { ...request, token, acceptUnknown: true, acceptTerms: true };
		const accepted = { ...editor, terms, acceptUploadCost: false };
		const fresh = { ...accepted, session: "after restart" };
		expect(await reopened.submit("owner", click, fresh)).toEqual({ jobId });
		expect(await reopened.submit("owner", { ...click, acceptTerms: false }, fresh)).toEqual({
			error: "invalid",
		});
	}
	const ids = approvals.map((item) => item.jobId);
	expect(new Set(ids).size).toBe(2);
	expect(bodies).toEqual(ids.map(() => ({ ...target.body, duration: -1 })));
	expect(
		await f.db.use((tx) =>
			tx.all(sql`SELECT job_id,batch_id,position,live FROM draft_member ORDER BY position`),
		),
	).toEqual(ids.map((job_id, i) => ({ job_id, batch_id: batch, position: i + 1, live: 0 })));
});

test("the fixture alone signs both pair consents and a disabled queue can only replay an accepted click", async () => {
	await using f = await openDelivery();
	const { store, request, access, options } = await pairRequest(f);
	let enabled = true;
	let withdraw = false;
	const snapshots: PromptSnapshot[] = [];
	const drafts = { batches: createDraftBatches(10, () => now), runtime: "runtime" };
	const bodies: unknown[] = [];
	const jobs = createJobTracking(f.db, store, {
		now: () => now,
		fetch: async () => {
			throw Error("Unexpected ordinary transport");
		},
		offlinePair: {
			enabled: () => enabled,
			respond: (body) => {
				bodies.push(body);
				return Response.json(receipt);
			},
		},
	});
	const queue = (offline: boolean, withdrawAfterClaim = false, issueSharedOriginals = true) =>
		createDerivedVideoQueue(
			f.db,
			access,
			async (id, key, sent, proof) => {
				f.calls.push("dispatch");
				const row = await imageJobStore(f.db).get(id);
				if (!row) throw Error("Missing issued contract");
				const sign = await f.db.use(reviewSignerIn);
				expect(sent).toEqual({ ...target, body: { ...target.body, duration: -1 } });
				expect(validPairClaim(row, sign, { key, target: sent, proof })).toBeTrue();
				expect(validSharedClaim(row, sign, "replay")).toBeFalse();
				expect(sharedClosed(row)).toBeTrue();
				await jobs.dispatchVideo(id, key, sent, proof);
			},
			{
				now: () => now,
				drafts,
				feeds: async () => {
					if (withdraw) enabled = false;
					return {};
				},
				prompts: {
					enter: () => ({ leave() {} }),
					save: (_id, _storage, snapshot) => {
						snapshots.push(snapshot());
						if (withdrawAfterClaim) enabled = false;
					},
				},
				wording: withdrawAfterClaim
					? (row, input) => ({ ...derivedVideoWording(row, input), terms: undefined })
					: undefined,
				issueSharedOriginals,
				offlinePair: offline ? () => enabled : undefined,
			},
		);
	const production = await queue(false);
	const guarded = await queue(true);
	expect(await production.review("owner", request)).toEqual({ error: "invalid" });
	const archive = await queue(true, false, false);
	expect(await archive.review("owner", request)).toEqual({ error: "invalid" });
	const review = await guarded.review("owner", request);
	if (!("token" in review)) throw Error("Missing pair review");
	expect(review).toMatchObject({
		requiresConsent: true,
		requiresTerms: true,
		acceptUnknown: false,
		acceptTerms: false,
		blockers: [],
		preview: { return_last_frame: true },
	});
	expect(review.wording.save).toContain("512 MiB per file");
	expect(review.wording.save).toContain("1 GiB");
	expect(review.wording.output).toContain("JPEG");
	expect(review.wording.output).toContain("multiple clips");
	expect(review.wording.price).toContain("surcharge");
	expect(review.wording.scalarOptions?.join(" ")).toContain("45 seconds");
	const click = { ...request, token: review.token, acceptUnknown: true, acceptTerms: true };
	expect(await guarded.submit("other", click)).toEqual({ error: "invalid" });
	for (const edit of [
		{ acceptUnknown: false },
		{ acceptTerms: false },
		{ draft: { ...request.draft, options: { ...options, return_last_frame: false } } },
	]) {
		expect(await guarded.submit("owner", { ...click, ...edit })).toEqual({ error: "invalid" });
	}
	expect(await production.submit("owner", click)).toMatchObject({ error: "stale" });
	withdraw = true;
	expect(await guarded.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(f.calls).toBeEmpty();
	withdraw = false;
	enabled = true;
	const accepted = await guarded.submit("owner", click).finally(() => jobs.close());
	const acceptedId = review.token.split(".")[0];
	expect(accepted).toEqual({ jobId: acceptedId });
	expect(bodies).toEqual([{ ...target.body, duration: -1 }]);
	const row = await imageJobStore(f.db).get(acceptedId);
	expect(row).toMatchObject({ state: "waiting", task_id: receipt.id });
	expect(row && validPairClaim(row, await f.db.use(reviewSignerIn))).toBeTrue();
	expect(
		await f.db.use((tx) =>
			tx.get(sql`SELECT live,handoff_at FROM draft_member WHERE job_id=${acceptedId}`),
		),
	).toEqual({ live: 0, handoff_at: now });
	enabled = false;
	expect(await production.submit("owner", click)).toEqual(accepted);
	expect(await guarded.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(f.calls).toEqual(["dispatch"]);
	expect(snapshots).toHaveLength(1);
	const [saved] = snapshots;
	expect(saved.draft.options).toEqual(options);
	const restored = videoPrefill(saved.draft, saved.prompt ?? "");
	expect(restored.draft.prompt).toBe("Wind in the grass");
	expect(restored).not.toHaveProperty("derived");
	expect(restored.message).toContain("last frame");
	enabled = true;
	const stopped = await queue(true, true);
	const next = await stopped.review("owner", request);
	if (!("token" in next)) throw Error("Missing second pair review");
	expect(next.requiresTerms).toBeTrue();
	const another = { ...click, token: next.token };
	expect(await stopped.submit("owner", { ...another, acceptTerms: undefined })).toEqual({
		error: "invalid",
	});
	const jobId = next.token.split(".")[0];
	expect(await stopped.submit("owner", another)).toEqual({ jobId });
	expect(await imageJobStore(f.db).get(jobId)).toMatchObject({
		state: "rejected",
		skipped: "interrupted",
		task_id: null,
	});
	expect(await production.submit("owner", another)).toEqual({ jobId });
	expect(f.calls).toEqual(["dispatch"]);
});

const receipt = {
	object: "generation.task",
	model: "happywan",
	id: "pair_ack",
	status: "queued",
	client_business_id: "assigned",
};

test.each([
	"accepted",
	"lost",
	"conflict",
	"duplicate",
	"withdrawn",
	"at handoff",
	"expired listing",
	"fractional clock",
	"nested task",
	"gate rollback",
	"receipt rollback",
	"timeout",
	"body timeout",
	"changed key",
	"unlisted",
	"tampered",
	"refused",
	"throttled",
	"throttle rollback",
	"longer hold",
] as const)("offline HappyWan pair dispatch and acknowledgement: %s", async (mode) => {
	await using f = await openDelivery();
	const store = providerStore(f.db);
	await store.save("toapis", "offline-credential", now, false, 0);
	if (mode !== "unlisted")
		await f.db.use((tx) =>
			tx.run(
				sql`INSERT INTO provider_inventory VALUES ('toapis','https://api.toapis.com','video',1,1,${now - 1000},'succeeded','["happywan"]')`,
			),
		);
	const { job, sign, dispatch } = await pairFixture(f.db);
	await f.db.use((tx) =>
		tx.run(sql`UPDATE image_job SET contract=${job.contract} WHERE id=${job.id}`),
	);
	let enabled = mode !== "withdrawn";
	let time = now;
	const timeout = new AbortController();
	const rollback = mode === "receipt rollback" || mode === "throttle rollback";
	const tracked = mode === "expired listing" || mode === "lost" || mode === "at handoff";
	const starts = () =>
		f.db.use((db) =>
			db.all(
				sql`SELECT rowid,started FROM provider_start WHERE provider='toapis' AND kind='submit' ORDER BY rowid`,
			),
		);
	if (mode === "accepted" || mode === "at handoff")
		await f.db.use((db) =>
			db.run(
				sql`INSERT INTO provider_start SELECT 'toapis','submit',${now} FROM json_each('[1,2,3,4]')`,
			),
		);
	const prior = await starts();
	let competitor: Promise<unknown> | undefined;
	let duringReply = false;
	let waiting = false;
	const compete = () =>
		createSubmitGate(
			f.db,
			() => time,
			() => 0,
		)("toapis", Infinity, 1, async () => ({ kind: "unknown" }), {
			allowed: async () => {
				duringReply = waiting;
				return true;
			},
			blocked: async () => {},
		});
	if (tracked)
		await f.db.use((tx) =>
			tx.run(sql`INSERT INTO draft_member(job_id,batch_id,position,owner)
				VALUES (${job.id},${job.id},1,'runtime')`),
		);
	const clock =
		mode === "timeout" || mode === "body timeout"
			? spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal)
			: null;
	const sent: unknown[] = [];
	const marked = Promise.withResolvers<void>();
	const installation = inClaim("get", (value) => {
		if (typeof value !== "object" || !value) return;
		if ("until" in value) {
			if (rollback) time += 100;
			if (mode === "lost") time += 900;
			if (mode === "expired listing") time += 86_400_000;
			if (mode === "fractional clock") time += 0.5;
			if (mode === "gate rollback") time--;
		}
		// recordProviderStart returns just the numeric rowid as id.
		if (
			mode === "at handoff" &&
			"id" in value &&
			typeof value.id === "number" &&
			Object.keys(value).length === 1
		)
			enabled = false;
		if ("id" in value && value.id === job.id && Object.keys(value).length === 1) {
			if (mode === "gate rollback") time += 100;
			marked.resolve();
		}
	})(f.db);
	const jobs = createJobTracking(installation, store, {
		// Recover immediately after the bad sample. Settlement must use the reply clock.
		now: () => (mode === "throttle rollback" && time === now + 99 ? time++ : time),
		fetch: async () => {
			f.calls.push("ordinary");
			throw Error("Unexpected ordinary transport");
		},
		scheduleRead: () => {
			f.calls.push("poll");
			throw Error("Unexpected poll");
		},
		offlinePair: {
			enabled: () => enabled,
			respond: async (body) => {
				sent.push(body);
				if (rollback) time--;
				if (mode === "accepted" || mode === "throttled") {
					// Drain the handoff first. An unlocked send would then reach
					// the database ahead of the second read.
					await f.db.use((db) => db.get(sql`SELECT 1`));
					waiting = true;
					competitor = compete();
					await Promise.resolve();
					await f.db.use((db) => db.get(sql`SELECT 1`));
					waiting = false;
				}
				if (mode === "longer hold")
					await f.db.use((db) =>
						db.run(
							sql`UPDATE provider_gate SET submit_after=${now + 60000} WHERE provider='toapis'`,
						),
					);
				enabled = false;
				switch (mode) {
					case "body timeout":
						return new Response(
							new ReadableStream({
								async pull(controller) {
									timeout.abort();
									await Bun.sleep(20);
									controller.enqueue(new TextEncoder().encode(JSON.stringify(receipt)));
									controller.close();
								},
							}),
						);
					case "timeout":
						timeout.abort();
						await Bun.sleep(20);
						break;
					case "lost":
						throw Error("offline");
					case "conflict":
						return Response.json({ ...receipt, billing: { task_id: "other" } });
					case "nested task":
						return Response.json({
							...receipt,
							result: { object: "generation.task", id: "other" },
						});
					case "duplicate":
						return new Response(
							JSON.stringify(receipt).replace(
								'"queued"',
								'"queued","result":{"data":[{"model":"other","model":"happywan"}]}',
							),
						);
					case "refused":
						return Response.json({ error: { code: "invalid_request" } }, { status: 400 });
					case "throttle rollback":
					case "longer hold":
					case "throttled":
						return Response.json(
							{ error: { code: "rate_limit_exceeded" } },
							{
								status: 429,
								headers: { "X-RateLimit-Category": "async_submit", "Retry-After": "30" },
							},
						);
					case "tampered":
						await f.db.use((tx) =>
							tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${job.id}`),
						);
						break;
				}
				return Response.json(receipt);
			},
		},
	});
	try {
		const send = () => jobs.dispatchVideo(job.id, dispatch.key, target, dispatch.proof);
		if (mode === "changed key") {
			const { pending } = await withProviderSendLock(f.db, "toapis", async () => {
				const pending = send();
				await Promise.race([pending, marked.promise]);
				await store.save("toapis", "replacement", now, false, 1);
				return { pending };
			});
			await pending;
		} else await send();
		const stopped =
			mode === "changed key" ||
			mode === "at handoff" ||
			mode === "expired listing" ||
			mode === "fractional clock" ||
			mode === "gate rollback" ||
			mode === "withdrawn" ||
			mode === "unlisted";
		if (mode === "accepted" || mode === "throttled") {
			expect(await competitor).toEqual({
				blocked: "cooldown",
				until: now + (mode === "accepted" ? 1000 : 30000),
			});
			expect(duringReply).toBeFalse();
		}
		const throttled = mode === "throttled" || mode === "longer hold";
		expect(sent).toEqual(stopped ? [] : [target.body]);
		const after = await imageJobStore(f.db).get(job.id);
		if (!after) throw Error("No acknowledgement");
		if (mode === "lost" || mode === "refused")
			expect((await activityRows(f.db, time, 60000, 1, async () => () => true)).recent).toBeEmpty();
		expect(after).toMatchObject({
			state:
				mode === "accepted" ? "waiting" : stopped || mode === "refused" ? "rejected" : "unknown",
			task_id: mode === "accepted" ? "pair_ack" : null,
			business_id: null,
			throttle: Number(throttled),
			retry_at: throttled ? now + 30000 : null,
			...(stopped && { skipped: "interrupted" }),
		});
		const holds: Partial<Record<typeof mode, number>> = {
			throttled: now + 30_000,
			"throttle rollback": now + 30_100,
			"longer hold": now + 60_000,
		};
		expect(
			await f.db.use((tx) =>
				tx.get(sql`SELECT submit_after FROM provider_gate WHERE provider='toapis'`),
			),
		).toEqual({ submit_after: holds[mode] ?? 0 });
		if (throttled) expect(summarizeJob(after, true, time).submitAfter).toBe(now + 30000);
		const rows = await starts();
		expect(rows).toHaveLength(prior.length + Number(!stopped));
		if (mode === "lost") expect(rows[0]).toMatchObject({ started: now + 900 });
		if (prior.length) expect(rows.slice(0, prior.length)).toEqual(prior);
		if (tracked)
			expect(
				await f.db.use((tx) =>
					tx.get(sql`SELECT handoff_at FROM draft_member WHERE job_id=${job.id}`),
				),
			).toEqual({ handoff_at: stopped ? null : now });
		if (stopped) expect(after.submission_recorded_at).toBeGreaterThanOrEqual(now);
		if (rollback || mode === "gate rollback") expect(after.updated_at).toBe(now + 100);
		if (stopped) expect(Number.isSafeInteger(after.submission_recorded_at)).toBeTrue();
		expect(validPairClaim(after, sign, "replay")).toBe(mode !== "tampered");
		expect(validSharedClaim(after, sign, "replay")).toBeFalse();
		enabled = true;
		await send();
		await jobs.refresh(job.id);
		expect(sent).toHaveLength(stopped ? 0 : 1);
		expect(f.calls).toBeEmpty();
	} finally {
		clock?.mockRestore();
		await jobs.close();
	}
});

test.each([
	"completed",
	"empty result",
	"withdrawn at reservation",
	"withdrawn at read handoff",
	"unreadable at dispatch",
	"unreadable at settlement",
	"withdrawn at completion",
	"expired after completion write",
	"fractional read",
	"reply rollback",
	"conflict",
	"running",
	"disabled",
	"bad receipt",
	"unlisted",
	"replaced key",
	"new reservation",
	"disabled during read",
	"expired listing",
	"throttle",
] as const)("offline pair status after restart: %s", async (mode) => {
	await using f = await openDelivery();
	await providerStore(f.db).save("toapis", "offline-credential", now, false, 0);
	await f.db.use((tx) =>
		tx.run(
			sql`INSERT INTO provider_inventory VALUES ('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`,
		),
	);
	const { job, sign } = await pairFixture(f.db);
	const contract = acknowledgePair(job, sign, receipt.id, now);
	if (!contract) throw Error("No signed receipt");
	await f.db.use((tx) =>
		tx.run(sql`UPDATE image_job SET state='waiting',contract=${contract},task_id=${receipt.id},
			dispatch_started_at=${now},submission_recorded_at=${now},next_read_at=${now + 5000} WHERE id=${job.id}`),
	);
	await f.restart();
	let time = now + 6000 + (mode === "fractional read" ? 0.5 : 0);
	let enabled = mode !== "disabled";
	if (mode === "bad receipt")
		await f.db.use((tx) => tx.run(sql`UPDATE image_job SET task_id='swapped' WHERE id=${job.id}`));
	if (mode === "unlisted") await f.db.use((tx) => tx.run(sql`DELETE FROM provider_inventory`));
	const reads: string[] = [];
	const keyPath = join(f.db.directory, providerKeyFilename);
	let reserved = false;
	const installation = inClaim("get", (value) => {
		if (!value || typeof value !== "object") return;
		if ("id" in value && Object.keys(value).length === 1) reserved = true;
		if (
			reserved &&
			"checkedAt" in value &&
			mode === (reads.length ? "unreadable at settlement" : "unreadable at dispatch")
		)
			chmodSync(keyPath, 0o640);
		if (mode === "withdrawn at reservation" && "until" in value) enabled = false;
		if (
			mode === "expired after completion write" &&
			"state" in value &&
			value.state === "completed"
		)
			time += 86_400_000;
		if (mode === "withdrawn at completion" && "state" in value && value.state === "completed")
			enabled = false;
		if (mode === "withdrawn at read handoff" && reserved) enabled = false;
	})(f.db);
	let wakes = 0;
	const jobs = createJobTracking(installation, providerStore(f.db), {
		now: () => time,
		random: () => 0,
		onResultLinksChanged: () => {
			wakes++;
		},
		onDelivery: () => f.calls.push("delivery"),
		fetch: async () => {
			f.calls.push("ordinary");
			throw Error("Unexpected ordinary transport");
		},
		scheduleRead: () => {
			f.calls.push("poll");
			throw Error("Unexpected poll");
		},
		offlinePair: {
			enabled: () => {
				const current = enabled;
				// Even a single refusal while writing links must cancel the whole completion.
				if (mode === "withdrawn at completion") enabled = true;
				return current;
			},
			respond: () => {
				throw Error("Unexpected submission");
			},
			status: async (id: string) => {
				reads.push(id);
				if (mode === "replaced key")
					await providerStore(f.db).save("toapis", "new-key", time, false, 1);
				if (mode === "new reservation")
					await f.db.use((tx) =>
						tx.run(sql`UPDATE image_job SET read_token='later' WHERE id=${job.id}`),
					);
				if (mode === "disabled during read") enabled = false;
				if (mode === "reply rollback") time--;
				if (mode === "expired listing") time += 86_400_000;
				if (mode === "throttle")
					return new Response(null, { status: 429, headers: { "Retry-After": "45" } });
				if (mode === "running" && reads.length === 1)
					return Response.json({ ...receipt, status: "in_progress" });
				if (mode === "empty result")
					return Response.json({
						...receipt,
						status: "completed",
						billing: { status: "settled", credits: "5" },
						result: { type: "video", data: [] },
					});
				if (mode === "conflict")
					return Response.json({
						...receipt,
						status: "completed",
						billing: { task_id: "crossed", status: "settled", credits: "5" },
					});

				return Response.json({
					...receipt,
					status: "completed",
					billing: { status: "settled", credits: "5" },
					result: {
						type: "video",
						data: [
							{
								url: "https://cdn.example.net/clip",
								last_frame_url: "https://cdn.example.net/frame",
							},
						],
					},
				});
			},
		},
	});
	try {
		await jobs.refresh(job.id);
		expect(reads).toBeEmpty();
		await Promise.all([
			mode === "running" && jobs.lookup(job.id),
			jobs.refresh(job.id, "status"),
			jobs.refresh(job.id, "status"),
		]);
		const store = imageJobStore(f.db);
		if (mode === "running") {
			expect((await store.get(job.id))?.state).toBe("running");
			await jobs.refresh(job.id, "status");
			expect(reads).toEqual([receipt.id]);
			time += 15000;
			await jobs.refresh(job.id, "status");
		}
		const skipped =
			mode === "withdrawn at reservation" ||
			mode === "withdrawn at read handoff" ||
			mode === "unreadable at dispatch" ||
			mode === "fractional read" ||
			mode === "disabled" ||
			mode === "bad receipt" ||
			mode === "unlisted";
		expect(reads).toEqual(
			skipped ? [] : mode === "running" ? [receipt.id, receipt.id] : [receipt.id],
		);
		const after = await store.get(job.id);
		if (!after) throw Error("Lost pair");
		if (skipped) expect(after).toMatchObject({ read_token: null, next_read_at: now + 5000 });
		expect(f.calls).toBeEmpty();
		expect(await f.db.use((tx) => tx.all(sql`SELECT provider,kind FROM provider_start`))).toEqual(
			skipped ? [] : [{ provider: "toapis", kind: "query" }],
		);
		const links = await f.db.use((tx) =>
			tx.all(sql`SELECT position,role FROM job_result_link ORDER BY position`),
		);
		const members = await f.db.use((tx) =>
			tx.all(
				sql`SELECT position,generation,due,outcome FROM gallery_pair_member ORDER BY position`,
			),
		);
		if (mode !== "completed" && mode !== "running" && mode !== "empty result") {
			expect(wakes).toBe(0);
			expect(links).toBeEmpty();
			expect(members).toBeEmpty();
			expect(after).toMatchObject({
				state: "waiting",
				billing: null,
				save_hold: null,
				save_due: null,
			});
			if (mode === "conflict") expect(after.pause_reason).toBe("unknown-status");
			if (mode === "throttle") expect(after.next_read_at).toBe(time + 45000);
			if (mode === "new reservation") expect(after.read_token).toBe("later");
			return;
		}
		expect(after).toMatchObject({
			state: "completed",
			completion_seen: 1,
			contract,
			save_due: null,
			save_hold: null,
			pause_reason: null,
			read_token: null,
		});
		expect(wakes).toBe(1);
		if (mode === "empty result") {
			expect(members).toEqual(
				[1, 2].map((position) => ({ position, generation: 1, due: null, outcome: "unsupported" })),
			);
			expect(links).toBeEmpty();
		} else {
			expect(members).toEqual(
				[1, 2].map((position) => ({ position, generation: 1, due: time, outcome: "pending" })),
			);
			expect(links).toEqual([1, 2].map((position) => ({ position, role: "primary" })));
			expect(
				await f.db.use((tx) =>
					tx.all(sql`SELECT media_position FROM gallery_staging ORDER BY position`),
				),
			).toEqual([{ media_position: 2 }, { media_position: 1 }]);
		}
		expect(JSON.parse(after.billing ?? "null")).toMatchObject({ status: "settled", credits: "5" });
		expect((await activityRows(f.db, time, 60000, 1, async () => () => true)).recent).toBeEmpty();
		expect(JSON.stringify(after)).not.toContain("cdn.example.net");
		expect(f.calls).toBeEmpty();
	} finally {
		chmodSync(keyPath, 0o600);
		await jobs.close();
	}
});
