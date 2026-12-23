import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { type DeliveryFixture, now } from "../gallery/original-delivery.fixture";
import { sealSharedJob } from "./contracts/shared-video-claim";
import { parseDerivedVideoRequest } from "./derived-video/request";
import { derivedVideoRows } from "./derived-video/rows";
import { claimOfflineSeedancePair } from "./derived-video/seedance-pair-lock";
import { reviewSeedanceTextPair } from "./derived-video/seedance-pair-review";

export const models = ["seedance-2-fast", "seedance-2-mini"];
export const prompt = "Private wind in the pines https://example.com/hidden";
export const key = "fixture-only-key";
export const owner = "fixture-only-owner";
export const snapshot = {
	origin: toapisOrigin,
	scope: "video",
	revision: 2,
	checkedAt: now,
	outcome: "succeeded",
	models,
} as const;

export function request(model: string) {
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

export async function storedReview(f: DeliveryFixture, model: string) {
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

export function historicalFastPair(
	current: ImageJob,
	sign: Awaited<ReturnType<typeof reviewSignerIn>>,
) {
	if (!current.contract) throw Error("Missing Fast pair");
	const { seal: _, taskSeal: _task, ...stored } = JSON.parse(current.contract);
	const prior = {
		...stored.delivery,
		version: 4,
		rowDigest: "a29f110da67e67b0d2a1e2a0151af0d548092ae2c25af06deb0850e8bd51f82a",
		evidence: "6ba6c2e4664af14efdd5b02842101831571ae8273d4b38dec9b1739e06c15257",
	};
	const targetDigest = sign("seedance-pair-target-v4", current.id, {
		...prior.settings,
		prompt,
		client_business_id: current.business_id,
	});
	const sealed = (delivery: typeof prior) => {
		const agreement = { ...stored, rowDigest: delivery.rowDigest, delivery, targetDigest };
		const seal = sealSharedJob(sign, current, agreement, "shared-pair-claim-v1");
		return JSON.stringify({ ...agreement, seal });
	};
	return { prior, sealed, stored };
}
