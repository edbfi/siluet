import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { submitTimeoutMs } from "../../providers/image-job";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { validPairClaim } from "./contracts/happywan-pair-claim";
import { pendingSeedancePair, validSeedancePairAgreement } from "./contracts/seedance-pair-claim";
import { sharedClosed } from "./contracts/shared-video-binding";
import { sealSharedJob } from "./contracts/shared-video-claim";
import { parseDerivedVideoRequest } from "./derived-video/request";
import { derivedVideoRows } from "./derived-video/rows";
import { claimOfflineSeedancePair } from "./derived-video/seedance-pair-lock";
import {
	issueSeedanceTextPair,
	reviewSeedanceTextPair,
} from "./derived-video/seedance-pair-review";
import { sharedToken } from "./review-signature";

const models = ["seedance-2-fast", "seedance-2-mini"];
const prompt = "Private wind in the pines https://example.com/hidden";
const key = "fixture-only-key";
const owner = "fixture-only-owner";
const snapshot = {
	origin: toapisOrigin,
	scope: "video",
	revision: 2,
	checkedAt: now,
	outcome: "succeeded",
	models,
} as const;
const access = { revision: 2, snapshot };

function wireSettings(model: string) {
	return {
		duration: 15,
		resolution: "720p",
		aspect_ratio: "21:9",
		generate_audio: true,
		seed: 0,
		watermark: false,
		tools: [{ type: "web_search" }],
		disable_nsfw: false,
		return_last_frame: true,
		model,
	};
}

function request(model: string) {
	const live = parseDerivedVideoRequest({
		operationKey: {
			provider: "toapis",
			route: "POST /v1/videos/generations",
			model,
			operation: "text-to-video",
		},
		draft: {
			model,
			operation: "text-to-video",
			prompt,
			options: {
				duration: 15,
				resolution: "720p",
				aspect_ratio: "21:9",
				generate_audio: true,
				seed: 0,
				watermark: false,
				tools: "web_search",
				return_last_frame: true,
			},
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!live) throw Error("Invalid Seedance pair request");
	return live;
}

test.each(models)(
	"%s binds two independent approvals, the exact charge warning and the correlated POST",
	async (model) => {
		await using f = await openDelivery();
		const sign = await f.db.use(reviewSignerIn);
		const context = { sign, access, owner, key, now, rows: derivedVideoRows };
		const live = request(model);
		const review = reviewSeedanceTextPair(live, context);
		if (!review) throw Error("Missing Seedance pair Review");
		expect(review.token).toMatch(sharedToken);
		expect(review).toMatchObject({
			requiresConsent: true,
			acceptUnknown: false,
			requiresTerms: true,
			acceptTerms: false,
			quote: { status: "unknown", maxAttempts: 1 },
		});
		const { wording } = review;
		expect(wording.price).toContain("token deposit");
		expect(wording.price).not.toContain("unit rate");
		expect(wording.output).toContain("BytePlus");
		expect(wording.samePath).toContain("Seedance 2 Fast");
		expect(wording.samePath).toContain("8159090d");
		expect(wording.samePath).not.toContain("Standard");
		expect(wording.output).toContain(model.endsWith("fast") ? "no result links" : "one video");
		expect(wording.save).toContain("1 GiB");
		expect(wording.routing).not.toContain("Gallery can try a backup");
		const plain = request(model);
		delete plain.draft.options.tools;
		const plainReview = reviewSeedanceTextPair(plain, context);
		expect(plainReview?.wording.price).toContain("token deposit");
		expect(plainReview?.wording.price).not.toContain("unit rate");
		const submit = {
			operationKey: live.key,
			draft: live.draft,
			count: 1,
			retryLimit: 0,
			token: review.token,
			acceptTerms: true,
			acceptUnknown: true,
		};
		const accepted = parseDerivedVideoRequest(submit, "submit");
		if (!accepted) throw Error("Both approvals must parse");
		if (model === "seedance-2-mini") {
			const draft = { ...live.draft, options: { ...live.draft.options } };
			delete draft.options.return_last_frame;
			expect(parseDerivedVideoRequest({ ...submit, draft }, "submit")).toBeNull();
		}
		const job = issueSeedanceTextPair(accepted, context);
		if (!job) throw Error("Missing paired claim");
		const version = model === "seedance-2-fast" ? 5 : 4;
		expect(validSeedancePairAgreement(job, sign)).toBeTrue();
		expect(job.binding).toStartWith("original-shared-pair-v1:");
		expect(job.business_id).toBe(`siluet-${job.id}`);
		expect(job.save_seconds).toBe(15);
		expect(job.video_terms).toContain("external queries");
		for (const marker of [prompt, "example.com", owner, key])
			expect(JSON.stringify(job)).not.toContain(marker);
		expect(sharedClosed(job)).toBeTrue();
		const { seal, ...stored } = JSON.parse(job.contract);
		const settings = wireSettings(model);
		expect(stored).toMatchObject({
			inputTags: [],
			delivery: {
				kind: "video-and-last-frame",
				version,
				operationKey: live.key,
				correlation: job.business_id,
				inputs: { frames: 0, images: 0, videos: 0, audio: 0 },
				settings,
				delivery: {
					video: { seconds: 15, allowance: 1, videoSamples: 960, audioSamples960: 817 },
					frame: { mime: "image/jpeg", pixels: 20_000_000 },
				},
			},
		});
		const body = {
			...settings,
			prompt,
			client_business_id: job.business_id,
		};
		expect(stored.targetDigest).toBe(sign(`seedance-pair-target-v${version}`, job.id, body));
		for (const change of [
			{ acceptTerms: false },
			{ draft: plain.draft },
			{ acceptUnknown: false },
			{ draft: { ...live.draft, prompt: "changed" } },
			{ draft: request(model === models[0] ? models[1] : models[0]).draft },
		])
			expect(issueSeedanceTextPair({ ...accepted, ...change }, context)).toBeNull();
		for (const change of [
			{ key: "replacement" },
			{ owner: "other" },
			{ now: now + inventoryFreshMs },
			{ access: { revision: 2, snapshot: { ...snapshot, models: [] } } },
			{ rows: { ...derivedVideoRows, row: () => undefined } },
		])
			expect(issueSeedanceTextPair(accepted, { ...context, ...change })).toBeNull();
		for (const change of [
			{ revision: 3 },
			{ business_id: "wrong" },
			{ video_terms: "[]" },
			{ accepted_unknown: 0 },
			{ contract: `${job.contract} ` },
		])
			expect(validSeedancePairAgreement({ ...job, ...change }, sign)).toBeFalse();
		const profile = stored.delivery;
		for (const changed of [
			{ ...stored, inputTags: ["unexpected"] },
			{ ...stored, delivery: { ...profile, version: 3 } },
			{ ...stored, delivery: { ...profile, correlation: null } },
			{ ...stored, delivery: { ...profile, evidence: "wrong" } },
			...[
				{ prompt },
				{ duration: 16 },
				{ resolution: "1080p" },
				{ aspect_ratio: "auto" },
				{ seed: -2 },
				{ watermark: 1 },
				{ tools: [{ type: "other" }] },
			].map((change) => ({
				...stored,
				delivery: { ...profile, settings: { ...profile.settings, ...change } },
			})),
		]) {
			const contract = JSON.stringify({
				...changed,
				seal: sealSharedJob(sign, job, changed, "shared-pair-claim-v1"),
			});
			expect(validSeedancePairAgreement({ ...job, contract }, sign)).toBeFalse();
		}
		expect(reviewSeedanceTextPair(live, { ...context, now: -1 })).toBeNull();
		expect(f.calls).toBeEmpty();
	},
);

async function storedReview(f: DeliveryFixture, model: string) {
	const credentials = providerStore(f.db);
	await credentials.save("toapis", key, now, false, 0);
	const listing = { ...snapshot, revision: 1 };
	const record = (generation: number, listed: string[]) =>
		f.db.use((db) =>
			recordSnapshot(db, {
				...listing,
				generation,
				result: { outcome: "succeeded", models: listed },
			}),
		);
	await record(1, models);
	const sign = await f.db.use(reviewSignerIn);
	const live = request(model);
	const review = reviewSeedanceTextPair(live, {
		sign,
		owner,
		key,
		now,
		rows: derivedVideoRows,
		access: { revision: 1, snapshot: listing },
	});
	if (!review) throw Error("Missing offline Review");
	const click = { ...live, token: review.token, acceptUnknown: true, acceptTerms: true };
	const id = review.token.split(".")[0];
	const fixture = { enabled: () => true, now: () => now, rows: derivedVideoRows };
	return {
		id,
		click,
		fixture,
		record,
		claim: () => claimOfflineSeedancePair(f.db, owner, click, fixture),
		job: () => imageJobStore(f.db).get(id),
	};
}

test("Fast consumes a paired Review once and authenticates replay offline after withdrawal", async () => {
	await using f = await openDelivery();
	const { id, click, claim, job, fixture } = await storedReview(f, models[0]);
	expect(await Promise.all([claim(), claim()])).toEqual([
		{ jobId: id, replay: false },
		{ jobId: id, replay: true },
	]);
	const stored = await job();
	expect(stored).toMatchObject({
		state: "rejected",
		skipped: "interrupted",
		task_id: null,
		business_id: `siluet-${id}`,
		submission_recorded_at: now,
	});
	if (!stored) throw Error("Missing paired claim");
	expect(sharedClosed(stored)).toBeTrue();
	expect(validPairClaim(stored, await f.db.use(reviewSignerIn), "replay")).toBeFalse();
	await providerStore(f.db).save("toapis", "replacement", now, false, 1);
	await f.reopenInstallation();
	fixture.enabled = () => false;
	fixture.rows = { ...derivedVideoRows, row: () => undefined };
	expect(await claim()).toEqual({ jobId: id, replay: true });
	expect(await claimOfflineSeedancePair(f.db, "someone else", click, fixture)).toBeNull();
	for (const change of [
		{ acceptUnknown: false },
		{ acceptTerms: false },
		{ draft: { ...click.draft, prompt: "other" } },
		{ acknowledgeD4: true },
	])
		expect(
			await claimOfflineSeedancePair(f.db, owner, { ...click, ...change }, fixture),
		).toBeNull();
	for (const [field, value] of Object.entries({
		rejection: "validation",
		task_id: "other",
		dispatch_started_at: now + 1,
		state: "unknown",
		skipped: null,
		submission_recorded_at: now + 1,
		file_references: 1,
		contract: `${stored.contract} `,
	})) {
		const change = (next: unknown) =>
			f.db.use((db) =>
				db.run(sql`UPDATE image_job SET ${sql.identifier(field)}=${next} WHERE id=${id}`),
			);
		await change(value);
		expect(await claim()).toBeNull();
		await change(Reflect.get(stored, field));
		expect(await claim()).toEqual({ jobId: id, replay: true });
	}
});

test("Fast v4 pairs replay after withdrawal but reject mixed versions and evidence", async () => {
	await using f = await openDelivery();
	const { id, claim, job, fixture } = await storedReview(f, models[0]);
	expect(await claim()).toEqual({ jobId: id, replay: false });
	const current = await job();
	if (!current?.contract) throw Error("Missing Fast pair");
	const sign = await f.db.use(reviewSignerIn);
	const { seal: _, ...stored } = JSON.parse(current.contract);
	const prior = {
		...stored.delivery,
		version: 4,
		rowDigest: "a29f110da67e67b0d2a1e2a0151af0d548092ae2c25af06deb0850e8bd51f82a",
		evidence: "6ba6c2e4664af14efdd5b02842101831571ae8273d4b38dec9b1739e06c15257",
	};
	const targetDigest = sign("seedance-pair-target-v4", id, {
		...prior.settings,
		prompt,
		client_business_id: current.business_id,
	});
	const sealed = (delivery: typeof prior) => {
		const agreement = { ...stored, rowDigest: delivery.rowDigest, delivery, targetDigest };
		const seal = sealSharedJob(sign, current, agreement, "shared-pair-claim-v1");
		return JSON.stringify({ ...agreement, seal });
	};
	expect(
		pendingSeedancePair(
			{
				...current,
				contract: sealed(prior),
				state: "submitting",
				skipped: null,
				submission_recorded_at: null,
			},
			sign,
		),
	).toBeFalse();
	for (const field of ["version", "rowDigest", "evidence"]) {
		const contract = sealed({ ...prior, [field]: stored.delivery[field] });
		expect(validSeedancePairAgreement({ ...current, contract }, sign)).toBeFalse();
	}
	await f.db.use((db) =>
		db.run(sql`UPDATE image_job SET contract=${sealed(prior)} WHERE id=${id}`),
	);
	await f.reopenInstallation();
	fixture.enabled = () => false;
	fixture.rows = { ...derivedVideoRows, row: () => undefined };
	expect(await claim()).toEqual({ jobId: id, replay: true });
});

test("Mini checks current evidence and the exact listing under the claim lock and rolls back a late withdrawal", async () => {
	await using f = await openDelivery();
	const { id, claim, job, fixture, record } = await storedReview(f, models[1]);
	fixture.enabled = () => false;
	expect(await claim()).toBeNull();
	// The second clock read comes after insertion, before commit.
	for (const loss of ["row", "disabled", "clock"]) {
		let reads = 0;
		fixture.enabled = () => loss !== "disabled" || reads < 2;
		fixture.now = () => {
			if (++reads === 1) return now + 1;
			if (loss === "row") fixture.rows = { ...derivedVideoRows, row: () => undefined };
			return loss === "clock" ? now : now + 1;
		};
		expect(await claim()).toBeNull();
		expect(await job()).toBeUndefined();
		fixture.rows = derivedVideoRows;
	}
	fixture.enabled = () => true;
	fixture.now = () => now;
	await record(2, [models[0]]);
	expect(await claim()).toBeNull();
	await record(3, models);
	let at = now;
	fixture.now = () => {
		const time = at;
		at += inventoryFreshMs;
		return time;
	};
	expect(await claim()).toBeNull();
	expect(await job()).toBeUndefined();
	fixture.now = () => now;
	expect(await claim()).toEqual({ jobId: id, replay: false });
	await f.db.use((db) => db.run(sql`UPDATE image_review_key SET secret=${"ab".repeat(32)}`));
	expect(await claim()).toBeNull();
});

test("A replaced credential invalidates an unused paired Review even if its model is still listed", async () => {
	await using f = await openDelivery();
	const { claim, job } = await storedReview(f, models[0]);
	await providerStore(f.db).save("toapis", "replacement", now, false, 1);
	expect(
		await f.db.use((db) =>
			recordSnapshot(db, {
				...snapshot,
				revision: 2,
				generation: 2,
				result: { outcome: "succeeded", models },
			}),
		),
	).toBeTrue();
	expect(await claim()).toBeNull();
	expect(await job()).toBeUndefined();
});

function refusedPair(throttle: boolean) {
	if (!throttle) return Response.json({ error: { code: "invalid_request" } }, { status: 400 });
	return Response.json(
		{ error: { code: "rate_limit_exceeded" } },
		{ status: 429, headers: { "X-RateLimit-Category": "async_submit", "Retry-After": "30" } },
	);
}

test.each([
	[models[0], "accepted", "waiting"],
	[models[1], "accepted", "waiting"],
	[models[0], "refused", "rejected"],
	[models[0], "lost reply", "unknown"],
	[models[0], "throttled", "unknown"],
	[models[0], "backward throttle", "unknown"],
	[models[0], "crossed refusal", "unknown"],
] as const)(
	"Only the winning %s click reaches the correlated pair fixture: %s",
	async (model, mode, state) => {
		await using f = await openDelivery();
		const { id, fixture, click, job } = await storedReview(f, model);
		const posts: string[] = [];
		const throttle = mode === "throttled" || mode === "backward throttle";
		const withheld = mode === "backward throttle" || mode === "crossed refusal";
		let open = true;
		let time = now;
		const send = {
			enabled: () => open,
			async respond(body: string) {
				posts.push(body);
				// The provider lock spans the reply, but the database connection must be free.
				await providerStore(f.db).save("toapis", "replacement", now, false, 1);
				open = false;
				time += mode === "backward throttle" ? -1 : 100;
				if (mode === "crossed refusal")
					await f.db.use((db) =>
						db.run(sql`UPDATE image_job SET rejection='validation' WHERE id=${id}`),
					);
				if (mode === "lost reply") throw Error("offline reply lost");
				if (mode === "refused" || throttle) return refusedPair(throttle);
				return Response.json({
					object: "generation.task",
					model,
					id: "pair_task",
					client_business_id: `siluet-${id}`,
				});
			},
		};
		const claim = () =>
			claimOfflineSeedancePair(f.db, owner, click, { ...fixture, now: () => time, send });
		expect(await Promise.all([claim(), claim()])).toEqual([
			{ jobId: id, replay: false },
			{ jobId: id, replay: true },
		]);
		expect(posts).toEqual([
			JSON.stringify({
				...wireSettings(model),
				prompt,
				client_business_id: `siluet-${id}`,
			}),
		]);
		const accepted = mode === "accepted";
		expect(await job()).toMatchObject({
			state,
			skipped: null,
			rejection: mode === "refused" || mode === "crossed refusal" ? "validation" : null,
			task_id: accepted ? "pair_task" : null,
			video_poll_deadline: accepted ? time + 600_000 : null,
			submission_recorded_at: withheld ? null : time,
			retry_at: mode === "throttled" ? time + 30_000 : null,
		});
		expect(await f.db.use((db) => db.all(sql`SELECT provider,kind FROM provider_start`))).toEqual([
			{ provider: "toapis", kind: "submit" },
		]);
		if (throttle)
			expect(
				await f.db.use((db) =>
					db.get(sql`SELECT submit_after FROM provider_gate WHERE provider='toapis'`),
				),
			).toEqual({ submit_after: Math.max(time, now) + 30_000 });
		if (mode === "crossed refusal") {
			expect(await claim()).toBeNull();
			return;
		}
		await f.reopenInstallation();
		expect(await claim()).toEqual({ jobId: id, replay: true });
		expect(posts).toHaveLength(1);
		if (accepted) {
			await f.db.use((db) => db.run(sql`UPDATE image_job SET task_id='swapped' WHERE id=${id}`));
			expect(await claim()).toBeNull();
		}
	},
);

test("A disabled sender leaves Review unused until a fresh claim meets the ToAPIs cooldown", async () => {
	await using f = await openDelivery();
	const { id, fixture, click, job } = await storedReview(f, models[1]);
	const posts: string[] = [];
	const claim = (enabled: () => boolean) =>
		claimOfflineSeedancePair(f.db, owner, click, {
			...fixture,
			send: {
				enabled,
				respond(body) {
					posts.push(body);
					return new Response();
				},
			},
		});
	let reads = 0;
	fixture.now = () => {
		reads++;
		return now;
	};
	// Disable only at entry, then only after insertion on the second clock read.
	expect(await claim(() => reads > 0)).toBeNull();
	expect(await job()).toBeUndefined();
	reads = 0;
	expect(await claim(() => reads < 2)).toBeNull();
	expect(await job()).toBeUndefined();
	fixture.now = () => now;
	const until = now + 30_000;
	await f.db.use((db) =>
		db.run(sql`UPDATE provider_gate SET submit_after=${until} WHERE provider='toapis'`),
	);
	expect(await claim(() => true)).toEqual({ jobId: id, replay: false });
	expect(await job()).toMatchObject({
		state: "rejected",
		skipped: "cooldown",
		rejection: null,
		retry_at: until,
	});
	expect(await claim(() => true)).toEqual({ jobId: id, replay: true });
	expect(posts).toBeEmpty();
	expect(await f.db.use((db) => db.all(sql`SELECT * FROM provider_start`))).toBeEmpty();
});

test.each([
	[models[0], "match"],
	[models[1], "match"],
	[models[1], "wrong model"],
	[models[0], "refused"],
	[models[1], "throttled"],
	[models[1], "crossed refusal"],
])("%s receives a late reply after local recovery: %s", async (model, mode) => {
	await using f = await openDelivery();
	const { id, fixture, click, job } = await storedReview(f, model);
	const store = imageJobStore(f.db);
	const sign = await f.db.use(reviewSignerIn);
	const handedOff = Promise.withResolvers<void>();
	const reply = Promise.withResolvers<Response>();
	let time = now;
	let posts = 0;
	const claim = () =>
		claimOfflineSeedancePair(f.db, owner, click, {
			...fixture,
			now: () => time,
			send: {
				enabled: () => true,
				respond() {
					posts++;
					handedOff.resolve();
					return reply.promise;
				},
			},
		});
	const winner = claim();
	await handedOff.promise;
	await store.recover(++time);
	const pending = await job();
	if (!pending?.contract) throw Error("Missing recovered pair");
	expect(pending).toMatchObject({
		state: "unknown",
		task_id: null,
		submission_recorded_at: null,
	});
	expect(pendingSeedancePair(pending, sign)).toBeFalse();
	expect(await claim()).toEqual({ jobId: id, replay: true });
	const record = (taskId: string, seedanceProof: string) =>
		store.recordSubmission(id, { kind: "accepted", taskId }, ++time, 0, 0, undefined, undefined, {
			started: now,
			latest: now,
			seedanceProof,
		});
	await record("forged", "0".repeat(64));
	expect(await job()).toEqual(pending);
	if (mode === "crossed refusal")
		await f.db.use((db) => db.run(sql`UPDATE image_job SET rejection='validation' WHERE id=${id}`));
	time += 100;
	const throttle = mode === "throttled";
	reply.resolve(
		mode === "refused" || throttle
			? refusedPair(throttle)
			: Response.json({
					object: "generation.task",
					model: mode === "wrong model" ? models[0] : model,
					id: "late_task",
					client_business_id: `siluet-${id}`,
				}),
	);
	expect(await winner).toEqual({ jobId: id, replay: false });
	const after = await job();
	const accepted = mode === "match";
	expect(after).toMatchObject({
		state: accepted ? "waiting" : mode === "refused" ? "rejected" : "unknown",
		rejection: mode === "refused" || mode === "crossed refusal" ? "validation" : null,
		throttle: throttle ? 1 : 0,
		retry_at: throttle ? time + 30_000 : null,
		task_id: accepted ? "late_task" : null,
		video_poll_deadline: accepted ? time + 600_000 : null,
		submission_recorded_at: mode === "crossed refusal" ? null : time,
	});
	const proof = sign("seedance-pair-handoff-v1", id, pending.contract, now);
	await record("late_task", proof);
	await record("conflict", proof);
	expect(await job()).toEqual(after);
	if (mode === "crossed refusal") expect(await claim()).toBeNull();
	else expect(await claim()).toEqual({ jobId: id, replay: true });
	expect(posts).toBe(1);
});

const withdrawal: Partial<Record<string, string>> = {
	listing: "UPDATE provider_inventory SET models='[]';",
	key: "UPDATE provider_credential SET ciphertext='damaged' WHERE provider='toapis';",
	signer: "UPDATE image_review_key SET secret=lower(hex(randomblob(32)));",
	agreement: "UPDATE image_job SET video_terms='[]';",
};
test.each([
	"listing",
	"key",
	"signer",
	"agreement",
	"issuance",
	"provider work",
	"clock",
	"expired deadline",
	"evidence",
] as const)("Mini withdraws its start at handoff (%s)", async (mode) => {
	await using f = await openDelivery();
	const { id, fixture, click, job } = await storedReview(f, models[1]);
	await f.db.use(async (db) => {
		await db.run(sql`CREATE TEMP TABLE starts(provider TEXT, kind TEXT)`);
		await db.run(
			sql.raw(`CREATE TEMP TRIGGER withdraw AFTER INSERT ON provider_start BEGIN
				INSERT INTO starts VALUES (NEW.provider, NEW.kind);
				${withdrawal[mode] ?? ""}
			END`),
		);
	});
	const posts: string[] = [];
	let issuing = true;
	let working = true;
	let reads = 0;
	const trial = {
		...fixture,
		enabled: () => issuing,
		send: {
			enabled: () => working,
			respond(body: string) {
				posts.push(body);
				return new Response();
			},
		},
		now: () => {
			// Claim, claim commit, gate, handoff check, final clock before transport.
			reads++;
			if (mode === "clock" && reads === 4) return now + 1;
			if (reads === 5) {
				if (mode === "expired deadline") return now + submitTimeoutMs;
				if (mode === "issuance") issuing = false;
				if (mode === "provider work") working = false;
				if (mode === "evidence") trial.rows = { ...derivedVideoRows, row: () => undefined };
			}
			return now;
		},
	};
	const claim = () => claimOfflineSeedancePair(f.db, owner, click, trial);
	expect(await claim()).toEqual({ jobId: id, replay: false });
	expect(await f.db.use((db) => db.all(sql`SELECT * FROM starts`))).toEqual([
		{ provider: "toapis", kind: "submit" },
	]);
	expect(posts).toBeEmpty();
	expect(await job()).toMatchObject({
		state: "rejected",
		skipped: "interrupted",
		dispatch_started_at: now,
	});
	expect(await f.db.use((db) => db.all(sql`SELECT * FROM provider_start`))).toBeEmpty();
	if (mode === "signer" || mode === "agreement") expect(await claim()).toBeNull();
	else expect(await claim()).toEqual({ jobId: id, replay: true });
});
