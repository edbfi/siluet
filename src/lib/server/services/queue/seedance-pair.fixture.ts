import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { type DeliveryFixture, now } from "../gallery/original-delivery.fixture";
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
