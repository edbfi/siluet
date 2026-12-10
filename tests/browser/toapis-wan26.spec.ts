import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { test } from "./studio-test";

test("a listed ToAPIs Wan 2.6 stays Review only until the D4 request has frame evidence", async ({
	page,
}) => {
	const directory = await createOwnerDirectory();
	const model = "wan2.6";
	const fixture = startProviderFixtures((_request, path) =>
		path === "/toapis/video-models"
			? Response.json({ success: true, object: "list", data: [{ id: model }] })
			: null,
	);
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
		await page.goto(`${origin}/settings/providers/toapis/models`);
		const checking = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/providers/inventory",
		);
		await page.getByRole("button", { name: "Check again: video models" }).click();
		expect((await checking).ok()).toBe(true);
		expect(fixture.requests.some(({ path }) => path === "/toapis/video-models")).toBe(true);

		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption(`toapis:${model}`);
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(review.getByText("Review only.")).toBeVisible();
		await expect(review.getByRole("status")).toContainText(
			"The 720p × 16:9 check returned 1,920 × 1,080. Siluet still needs frame evidence for a request with disable_nsfw: false",
		);
		await expect(page.getByRole("button", { name: /Review request|Queue 1 request/ })).toHaveCount(
			0,
		);

		// The production resolver must also refuse a forged draft for this selection.
		const request = {
			operationKey: {
				provider: "toapis",
				model,
				route: "POST /v1/videos/generations",
				operation: "text-to-video",
			},
			draft: {
				model,
				operation: "text-to-video",
				prompt: "A paper boat drifts across a still pond at dawn.",
				options: {
					duration: 2,
					resolution: "720p",
					aspect_ratio: "16:9",
					audio: true,
					watermark: false,
					prompt_extend: true,
				},
			},
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		};
		const response = await ownerRequest(page).post(`${origin}/video/review`, {
			headers: { origin },
			data: request,
		});
		expect(response.status()).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid" });
		expect(fixture.requests.filter(({ path }) => path.startsWith("/toapis/video-sub"))).toEqual([]);
		expect(fixture.requests.filter(({ path }) => path.startsWith("/toapis/video-status"))).toEqual(
			[],
		);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
