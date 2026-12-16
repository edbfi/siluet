import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { h3MaxOperation } from "../../../shared/media-catalog/registry";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { parseVideo } from "../../../shared/video-studio/request";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { createVideoAccess } from "../providers/video-access";
import { videoDispatchCheck } from "../queue/contracts/video-dispatch";
import { parseQueueRequest } from "../queue/request";
import { createSubmissionQueue } from "../queue/submission";
import { createVideoQueue } from "../queue/video";
import { type DeliveryFixture, now, trial } from "./original-delivery.fixture";

export async function completedSeedream(fixture: DeliveryFixture) {
	const queue = await createSubmissionQueue(
		fixture.db,
		providerStore(fixture.db).credential,
		async () => {},
		async () => ({}),
		() => now,
		undefined,
		undefined,
		{ captureLimits: trial },
	);
	const input = parseQueueRequest({
		draft: { ...createSeedreamDraft("poyo"), prompt: "Birds over a quiet lake." },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!input) throw new Error("Missing Seedream request");
	const review = await queue.review("owner", input);
	if (!("token" in review)) throw new Error("Missing review");
	const queued = await queue.submit("owner", {
		...input,
		token: review.token,
		acceptUnknown: true,
	});
	if (!("jobId" in queued)) throw new Error("Missing claim");
	return fixture.complete(queued.jobId);
}

export function videoQueue(
	fixture: DeliveryFixture,
	limits?: typeof trial,
	feeds: () => Promise<PricingFeeds> = async () => ({}),
	time = () => now,
	issueH3Originals = false,
) {
	return createVideoQueue(
		fixture.db,
		createVideoAccess(fixture.db, providerStore(fixture.db)),
		async (id, key, target, proof) => {
			fixture.calls.push("submit");
			if (!proof) return;
			const jobs = imageJobStore(fixture.db);
			const check = videoDispatchCheck(id, key, target, now, limits, proof);
			await jobs.beginDispatch(id, "poyo", now, check);
			await jobs.recordSubmission(
				id,
				{ kind: "accepted", taskId: "task" },
				now,
				0,
				undefined,
				undefined,
				check,
			);
		},
		feeds,
		time,
		undefined,
		undefined,
		undefined,
		undefined,
		limits,
		issueH3Originals,
	);
}

export function videoInput(duration = 5, resolution = "768p", aspect_ratio = "16:9") {
	const request = parseVideo({
		operationKey: h3MaxOperation.key,
		draft: { prompt: "Birds over a quiet lake.", duration, resolution, aspect_ratio },
		count: 1,
		retryLimit: 0,
		acceptTerms: false,
	});
	if (!request) throw new Error("Missing H3 Max request");
	return request;
}

export async function videoTicket(fixture: DeliveryFixture, limits?: typeof trial) {
	const queue = await videoQueue(fixture, limits);
	const input = videoInput();
	const review = await queue.review("owner", input);
	return { queue, review, click: { ...input, token: review.token, acceptTerms: true } };
}

export async function completedVideo(fixture: DeliveryFixture) {
	const { queue, click, review } = await videoTicket(fixture, trial);
	const result = await queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error("Missing video claim");
	fixture.calls.length = 0;
	return { ...(await fixture.complete(result.jobId)), review, click };
}
