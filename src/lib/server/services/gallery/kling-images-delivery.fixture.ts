import { sql } from "drizzle-orm";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { providerStore } from "../../db/provider-store";
import { parseDerivedRequest } from "../queue/derived";
import { createSubmissionQueue, type DerivedQueueOptions } from "../queue/submission";
import { type DeliveryFixture, delivery, now, trial } from "./original-delivery.fixture";

export const klingKey = {
	provider: "poyo",
	model: "kling-4.0-image",
	route: "POST /api/generate/submit",
	operation: "text-to-image",
} as const;
export function klingInput(n: number, resolution = "8K", size = "1:1") {
	const request = parseDerivedRequest({
		operationKey: klingKey,
		draft: {
			model: klingKey.model,
			operation: klingKey.operation,
			prompt: "Birds over a quiet lake.",
			options: { n, resolution, size },
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!request) throw new Error("Missing Kling text request");
	return request;
}
export function imageQueue(
	fixture: DeliveryFixture,
	options: DerivedQueueOptions = {},
	feeds: () => Promise<PricingFeeds> = async () => ({}),
	clock = () => now,
) {
	return createSubmissionQueue(
		fixture.db,
		providerStore(fixture.db).credential,
		async () => {
			fixture.calls.push("submit");
		},
		feeds,
		clock,
		undefined,
		undefined,
		options,
	);
}
export async function setTicket(
	fixture: DeliveryFixture,
	n: number,
	options: DerivedQueueOptions = { captureLimits: trial },
) {
	const queue = await imageQueue(fixture, options);
	const input = klingInput(n);
	const review = await queue.review("owner", input);
	if (!("token" in review)) throw new Error("Missing set Review");
	return {
		queue,
		review,
		click: { ...input, token: review.token, acceptUnknown: true, acknowledgeD4: true },
	};
}

export async function completedSet(fixture: DeliveryFixture, n = 2, options?: DerivedQueueOptions) {
	const { queue, click } = await setTicket(fixture, n, options);
	const result = await queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error("Missing set claim");
	fixture.calls.length = 0;
	return fixture.complete(result.jobId);
}
export const pair = () => ({ taskId: "task", set: [delivery, delivery] });
export async function stripClaim(fixture: DeliveryFixture, id: string) {
	await fixture.db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`));
}
