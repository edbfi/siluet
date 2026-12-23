import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { validPairClaim } from "./contracts/happywan-pair-claim";
import { validSeedancePairAgreement } from "./contracts/seedance-pair-claim";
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
		const settings = {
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
