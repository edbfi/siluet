import { expect, test } from "bun:test";
import { buildFileSubmission } from "./submission";

test("the shared Poyo submit URL cannot turn an image request into a video", () => {
	const request = {
		url: "https://api.poyo.ai/api/generate/submit",
		body: { model: "h3-max", input: {} },
	} as const;
	const video = {
		input: { provider: "poyo" },
		slots: [],
		files: [],
		video: true,
		build: () => request,
	} as const;
	expect(buildFileSubmission("poyo", video, [])?.request).toBe(request);
	expect(buildFileSubmission("toapis", video, [])).toBeNull();
	expect(buildFileSubmission("poyo", { ...video, input: { provider: "toapis" } }, [])).toBeNull();
	const image = { ...video, build: () => ({ ...request, method: "POST" as const }) };
	expect(buildFileSubmission("poyo", image, [])).toBeNull();
	// @ts-expect-error Simulate a discriminator outside the current dispatch union.
	expect(buildFileSubmission("poyo", { ...video, video: "unsupported" }, [])).toBeNull();
});
