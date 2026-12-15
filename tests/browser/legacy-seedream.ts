import { expect, type Page } from "@playwright/test";
import { reviewIdV4 } from "../../src/lib/server/services/queue/review-signature";
import { createSeedreamDraft } from "../../src/lib/shared/image-studio/seedream";
import { ownerRequest } from "./owner-session";

/** Keep G13's legacy Save and Download again controls outside the square-only profile. */
export async function queueLegacySeedream(page: Page, origin: string, prompt: string) {
	const draft = createSeedreamDraft("poyo");
	draft.options.aspectRatio = "4:3";
	const input = { draft: { ...draft, prompt }, count: 1, retryLimit: 0, acceptUnknown: false };
	const post = async (path: string, data: unknown) => {
		const response = await ownerRequest(page).post(origin + path, { data, headers: { origin } });
		expect(response.status()).toBe(200);
		return response.json();
	};
	const review = await post("/image/review", input);
	expect(review).not.toHaveProperty("deliveryNotice");
	const { jobId } = await post("/image/queue", {
		...input,
		token: review.token,
		acceptUnknown: review.requiresConsent,
	});
	expect(jobId).toMatch(reviewIdV4);
	return jobId as string;
}
