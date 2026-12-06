import { readFile, rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { toapisFeed, toapisSnapshot } from "../fixtures/toapis-feed";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { test } from "./studio-test";

const model = "seedance-2-mini";

test("ToAPIs Seedance 2 Mini queues one text-to-video task and reopens its saved clip offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const pricingFeed = toapisFeed({
		...toapisSnapshot,
		models: {
			...toapisSnapshot.models,
			[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
		},
		rates: [
			...toapisSnapshot.rates,
			{ model, tier: { resolution: "720p", has_video_input: "false" }, usd: "1.88806" },
		],
	});
	const nearExpiry = await writeReviewPricing(
		cacheHome,
		30 * 24 * 60 * 60 - 180,
		undefined,
		{},
		pricingFeed,
	);
	const fixtureTime = nearExpiry.toapisExpiry - 120_000;
	const bytes = h264Aac();
	// The exact Mini ID and these request values are documented in the Seedance 2 API reference.
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation
	const draft = {
		prompt: "A blue clock rotates slowly.",
		duration: 8,
		resolution: "720p",
		aspect_ratio: "16:9",
	};
	const fixture = startProviderFixtures(
		seedanceProvider(
			bytes,
			async (request) => {
				const body = await request.json();
				expect(body).toMatchObject({
					model,
					...draft,
					client_business_id: expect.stringMatching(
						/^siluet-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
					),
					generate_audio: true,
				});
				expect(body).not.toHaveProperty("image_with_roles");
				expect(body).not.toHaveProperty("video_with_roles");
				return body.client_business_id;
			},
			model,
		),
	);
	const env = {
		...fixture.env,
		XDG_CACHE_HOME: cacheHome,
		SILUET_TEST_PROVIDER_TIME: String(fixtureTime),
	};
	const submissions = () => fixture.requests.filter(({ path }) => path === "/toapis/video-submit");
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		await page.clock.setFixedTime(new Date(fixtureTime));
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		const settings = `${origin}/settings/providers`;
		await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
		await page.goto(`${settings}?provider=toapis`);
		const checking = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/providers/inventory",
		);
		await page.getByRole("button", { name: "Check again: video models" }).click();
		expect((await checking).ok()).toBe(true);

		await page.goto(`${origin}/video?model=toapis:${model}`);
		await expect(page.getByLabel("Video model and provider")).toHaveValue(`toapis:${model}`);
		await page.goto(`${origin}/video`);
		const picker = page.getByLabel("Video model and provider");
		await expect(picker).toHaveValue("seedance-2-5");
		await expect(picker.locator(`option[value="${model}"]`)).toHaveCount(1);
		await expect(picker.locator(`option[value="toapis:${model}"]`)).toHaveCount(1);
		// The Poyo.ai picker offers the same model ID.
		await picker.selectOption(model);
		await expect(
			page.getByRole("heading", { name: `${model} · Poyo.ai`, exact: true }),
		).toBeVisible();
		await picker.selectOption("seedance-2-5");
		await page.getByRole("radio", { name: "First and last frame" }).check();
		await picker.selectOption(`toapis:${model}`);
		await expect(
			page.getByRole("heading", { name: `${model} · ToAPIs`, exact: true }),
		).toBeVisible();
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(draft.prompt);
		await page.getByLabel("Duration (seconds)").selectOption(String(draft.duration));
		await page.getByRole("combobox", { name: "Resolution" }).selectOption(draft.resolution);
		await page.getByRole("radio", { name: draft.aspect_ratio, exact: true }).check();
		await expect(page.getByRole("checkbox", { name: "Generate audio" })).toBeChecked();

		const reviewing = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/video/review",
		);
		await page.getByRole("button", { name: "Review request" }).click();
		const review = await reviewing;
		expect(review.ok()).toBe(true);
		const { token, blockers, quote } = await review.json();
		expect(token).toEqual(expect.any(String));
		expect(blockers).toEqual([]);
		expect(quote).toMatchObject({
			status: "unknown",
			reason: "token-usage-unknown",
			advertisedUnitRate: {
				usd: "1.88806",
				unit: "million-total-tokens",
				sourceDate: nearExpiry.observedAt,
			},
		});
		expect(Date.parse(quote.advertisedUnitRate.expiresAt)).toBe(nearExpiry.toapisExpiry);
		await expect(
			page.getByText(`ToAPIs listed ${model} for this key`, { exact: false }),
		).toBeVisible();
		await expect(
			page.getByText("$1.88806 per million total tokens", { exact: false }),
		).toBeVisible();
		await expect(
			page.getByText("Total unknown. The total depends on token usage.", { exact: true }),
		).toBeVisible();
		await page.getByText("Outgoing request", { exact: true }).click();
		await expect(page.locator("pre").filter({ hasText: model })).toBeVisible();
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		expect(submissions()).toHaveLength(0);
		await expect(
			page.getByText("The prompt is sent to ToAPIs for one potentially billable submission."),
		).toBeVisible();
		await page
			.getByRole("checkbox", {
				name: "I accept the unknown charge, routing terms and Gallery Save limitations.",
			})
			.check();
		const queuing = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === "/video/queue" &&
				response.request().method() === "POST",
		);
		await queue.click();
		const queued = await queuing;
		expect(queued.ok()).toBe(true);
		const request = {
			token,
			operationKey: {
				provider: "toapis",
				model,
				route: "POST /v1/videos/generations",
				operation: "text-to-video",
			},
			draft: {
				model,
				operation: "text-to-video",
				prompt: draft.prompt,
				options: {
					duration: draft.duration,
					resolution: draft.resolution,
					aspect_ratio: draft.aspect_ratio,
					generate_audio: true,
				},
			},
			count: 1,
			retryLimit: 0,
			acceptUnknown: true,
		};
		const { jobId } = await queued.json();
		await expect(page).toHaveURL(`${origin}/jobs#job-${jobId}`);
		await expect(page.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		await page.getByRole("link", { name: "Open saved video" }).click();
		const gallery = `${origin}/gallery/${jobId}`;
		await expect(page).toHaveURL(gallery);
		expect(fixture.requests).toContainEqual({
			path: "/toapis/video-status/clip_1",
			method: "GET",
			key: providerFixtureKeys.restricted,
		});
		const expectedPost = {
			path: "/toapis/video-submit",
			method: "POST",
			key: providerFixtureKeys.restricted,
		};
		expect(submissions()).toEqual([expectedPost]);

		const removal = await ownerRequest(page).post(`${settings}?/remove`, {
			headers: { origin, "x-sveltekit-action": "true" },
			form: { provider: "toapis" },
		});
		expect(removal.ok()).toBe(true);
		expect((await removal.json()).type).toBe("success");
		const providerRequests = fixture.requests.length;
		await server.stop();
		// Resume after the quoted rate expires. Restarting at the original fixture time
		// would move the owner's clock behind its last recorded session activity.
		server = await startStudio(directory, port, false, {
			...env,
			SILUET_TEST_PROVIDER_TIME: String(nearExpiry.toapisExpiry + 1000),
		});
		const replay = await ownerRequest(page).post(`${origin}/video/queue`, {
			data: request,
			headers: { origin },
		});
		expect(replay.ok()).toBe(true);
		expect(await replay.json()).toEqual({ jobId });
		await page.goto(gallery);
		await expect(page.getByLabel("Saved video playback")).toBeVisible();
		const downloading = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).click();
		const file = await downloading;
		expect(file.suggestedFilename()).toBe(`siluet-video-${jobId.slice(0, 8)}.mp4`);
		expect(await readFile(await file.path())).toEqual(bytes);
		expect(fixture.requests).toHaveLength(providerRequests);
		expect(submissions()).toEqual([expectedPost]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
});
