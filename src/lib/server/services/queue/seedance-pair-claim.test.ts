import { expect, test } from "bun:test";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { reviewSignerIn } from "../../db/review-signature";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import { validSeedancePairAgreement } from "./contracts/seedance-pair-v4";
import { sharedClosed } from "./contracts/shared-video-binding";
import { sealSharedJob } from "./contracts/shared-video-claim";
import { parseDerivedVideoRequest } from "./derived-video/request";
import { derivedVideoRows } from "./derived-video/rows";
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
		if (!job) throw Error("Missing v4 claim");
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
				version: 4,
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
		expect(stored.targetDigest).toBe(sign("seedance-pair-target-v4", job.id, body));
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
