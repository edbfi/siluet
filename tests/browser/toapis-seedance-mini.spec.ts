import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { keyframeAcceptance } from "../../src/lib/shared/video-studio/keyframes";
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

const frameHost = "mini-frames.example.com";
const frames = [
	{ url: `https://${frameHost}/start.png?sig=private-start`, role: "first_frame" },
	{ url: `https://${frameHost}/end.webp?sig=private-end#image`, role: "last_frame" },
] as const;
const imageReferences = [
	{ url: `https://${frameHost}/clock.png?sig=private-image`, role: "reference_image" },
	{ url: `https://${frameHost}/dial.webp?sig=private-dial#image`, role: "reference_image" },
] as const;
const videoReferences = [
	{ url: `https://${frameHost}/clock.mp4?sig=private-video#clip`, role: "reference_video" },
] as const;
const modes = [
	{ operation: "text-to-video", label: "Text to video", frames: [] },
	{ operation: "first-frame-to-video", label: "Animate a still", frames: frames.slice(0, 1) },
	{ operation: "first-and-last-frame-to-video", label: "First and last frame", frames },
	{
		operation: "image-reference-to-video",
		label: "Guide with reference images",
		frames: [],
		references: imageReferences,
		wire: "image_with_roles",
	},
	{
		operation: "video-reference-to-video",
		label: "Guide with a reference video",
		frames: [],
		references: videoReferences,
		wire: "video_with_roles",
	},
] as const;

type Mode = (typeof modes)[number];

async function miniJourney(page: Page, mode: Mode) {
	const references = "references" in mode ? mode.references : [];
	const videoReference = mode.operation === "video-reference-to-video";
	const rate = videoReference ? "3.14159" : "1.88806";
	const referenceLabel = (index: number) =>
		videoReference ? "Video reference" : `Reference image ${index + 1}`;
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
			{ model, tier: { resolution: "720p", has_video_input: "true" }, usd: "3.14159" },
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
				expect(body).toEqual({
					model,
					...draft,
					client_business_id: expect.stringMatching(
						/^siluet-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
					),
					generate_audio: true,
					disable_nsfw: false,
					return_last_frame: false,
					...(mode.frames.length && { image_with_roles: mode.frames }),
					...("wire" in mode && { [mode.wire]: references }),
				});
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
	const frameReads: string[] = [];
	await page.route(`https://${frameHost}/**`, (route) => {
		frameReads.push(route.request().url());
		return route.abort();
	});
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
		await page
			.getByRole("textbox", { name: "Starting frame" })
			.fill("https://old.example.com/start.png");
		await page
			.getByRole("textbox", { name: "Ending frame" })
			.fill("https://old.example.com/end.png");
		await picker.selectOption(`toapis:${model}`);
		await expect(
			page.getByRole("heading", { name: `${model} · ToAPIs`, exact: true }),
		).toBeVisible();
		await expect(page.getByRole("radio", { name: "Text to video", exact: true })).toBeChecked();
		await expect(page.getByRole("textbox", { name: "Starting frame" })).toHaveCount(0);
		await expect(page.getByRole("textbox", { name: "Ending frame" })).toHaveCount(0);
		await page.getByRole("radio", { name: mode.label, exact: true }).check();
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(draft.prompt);
		if (mode.frames.length) {
			const starting = page.getByRole("textbox", { name: "Starting frame" });
			const ending = page.getByRole("textbox", { name: "Ending frame" });
			await expect(starting).toHaveValue("");
			await expect(ending).toHaveCount(mode.frames.length - 1);
			await expect(page.locator('input[type="file"]')).toHaveCount(0);
			if (mode.frames.length === 2) {
				await expect(ending).toHaveValue("");
				const second = mode.frames[1];
				if (!second) throw new Error("Missing ending frame fixture");
				await ending.fill(second.url);
			}
			const [first] = mode.frames;
			if (!first) throw new Error("Missing first frame fixture");
			await starting.fill(first.url.replace("https:", "http:"));
			await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
			await starting.fill(` ${first.url} `);
			await expect(page.getByRole("radio", { name: "adaptive", exact: true })).toHaveCount(0);
		}
		if (references.length) {
			await expect(page.locator('input[type="file"]')).toHaveCount(0);
			await expect(page.getByRole("textbox", { name: "Starting frame" })).toHaveCount(0);
			await expect(page.getByLabel("Duration (seconds)")).toHaveValue("10");
			await expect(page.getByRole("radio", { name: "adaptive", exact: true })).toHaveCount(0);
			const first = references[0];
			if (!first) throw new Error("Missing reference fixture");
			await page
				.getByRole("textbox", { name: referenceLabel(0), exact: true })
				.fill(first.url.replace("https:", videoReference ? "ftp:" : "http:"));
			await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
			for (const [index, reference] of references.entries()) {
				if (index) await page.getByRole("button", { name: "Add a reference image" }).click();
				await page
					.getByRole("textbox", { name: referenceLabel(index), exact: true })
					.fill(` ${reference.url} `);
			}
			if (videoReference) {
				await expect(page.getByRole("button", { name: /Add a reference/ })).toHaveCount(0);
				await expect(page.getByText("Refer to the video as video 1 in your prompt.")).toHaveCount(
					1,
				);
			} else {
				await expect(page.getByText(/Refer to images as image 1/)).toHaveCount(1);
			}
		}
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
		const reply = await review.json();
		const { token, blockers, quote } = reply;
		if (mode.frames.length) {
			expect(reply.frames).toEqual([
				`Starting frame · ${frameHost}`,
				...(mode.frames.length === 2 ? [`Ending frame · ${frameHost}`] : []),
			]);
			const answer = JSON.stringify(reply);
			for (const secret of ["start.png", "end.webp", "private-start", "private-end", "#image"])
				expect(answer).not.toContain(secret);
		}
		if (references.length) {
			expect(reply.references).toEqual(
				references.map((_, index) => `${referenceLabel(index)} · ${frameHost}`),
			);
			const answer = JSON.stringify(reply);
			for (const { url } of references) expect(answer).not.toContain(new URL(url).pathname);
			expect(answer).not.toContain("sig=private-");
		}
		expect(token).toEqual(expect.any(String));
		expect(blockers).toEqual([]);
		expect(quote).toMatchObject({
			status: "unknown",
			reason: "token-usage-unknown",
			advertisedUnitRate: {
				usd: rate,
				unit: "million-total-tokens",
				sourceDate: nearExpiry.observedAt,
			},
		});
		expect(Date.parse(quote.advertisedUnitRate.expiresAt)).toBe(nearExpiry.toapisExpiry);
		await expect(
			page.getByText(`ToAPIs listed ${model} for this key`, { exact: false }),
		).toBeVisible();
		await expect(
			page.getByText(`$${rate} per million total tokens`, { exact: false }),
		).toBeVisible();
		await expect(
			page.getByText("Total unknown. The total depends on token usage.", { exact: true }),
		).toBeVisible();
		await page.getByText("Outgoing request", { exact: true }).click();
		await expect(page.locator("pre").filter({ hasText: model })).toBeVisible();
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		expect(submissions()).toHaveLength(0);
		if (mode.frames.length) {
			const preview = page.locator("pre").filter({ hasText: model });
			await expect(preview).toContainText(frameHost);
			await expect(preview).not.toContainText("private-");
			await expect(page.getByText("One clip, zero retries, zero uploads")).toBeVisible();
			await expect(page.getByText(/complete frame URL, including signed queries/)).toBeVisible();
			await expect(page.getByText(/1,920 px per edge and 2,073,600 total pixels/)).toBeVisible();
			await expect(page.getByText(/15 seconds.+1 second for container rounding/)).toBeVisible();
		} else if (references.length) {
			const preview = page.locator("pre").filter({ hasText: model });
			await expect(preview).not.toContainText(frameHost);
			await expect(
				page.getByRole("link", { name: "Seedance 2 API reference · 2026-12-06" }),
			).toHaveAttribute(
				"href",
				"https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation",
			);
			await expect(page.getByText(/verified ToAPIs representative for/)).toBeVisible();
			if (videoReference)
				await expect(
					page.getByText(/ToAPIs does not document how it counts reference-video tokens/),
				).toBeVisible();
			await expect(preview).not.toContainText("private-");
			for (const [index] of references.entries())
				await expect(preview).toContainText(referenceLabel(index));
			await expect(page.getByText(/1,920 px per edge and 2,073,600 total pixels/)).toBeVisible();
			const draftRequest = review.request().postDataJSON();
			const changed = references.map((reference, index) =>
				index === 0 ? reference.url.replace("sig=private-", "sig=changed-") : reference.url,
			);
			const refused = await ownerRequest(page).post(`${origin}/video/queue`, {
				headers: { origin },
				data: {
					...draftRequest,
					draft: { ...draftRequest.draft, references: changed },
					token,
					acceptUnknown: true,
				},
			});
			expect(refused.status()).toBe(400);
			expect(await refused.json()).toEqual({ error: "invalid" });
			expect(submissions()).toHaveLength(0);
		} else {
			await expect(
				page.getByText("The prompt is sent to ToAPIs for one potentially billable submission."),
			).toBeVisible();
		}
		await page
			.getByRole("checkbox", {
				name: mode.frames.length
					? keyframeAcceptance
					: videoReference
						? "I accept the unknown charge, sharing the complete video reference URL with ToAPIs and its upstream processors, and Gallery’s Save limits."
						: references.length
							? "I accept the unknown charge, sharing the complete image reference URLs with ToAPIs and its upstream processors, and Gallery’s Save limits."
							: "I accept the unknown charge, routing terms and Gallery Save limitations.",
				exact: true,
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
		const request = queued.request().postDataJSON();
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
		if (references.length) {
			await page.goto(`${origin}/jobs#job-${jobId}`);
			await expect(
				page.getByText(references.map((_, index) => referenceLabel(index)).join(" · "), {
					exact: true,
				}),
			).toBeVisible();
			await expect(page.locator("body")).not.toContainText(frameHost);
			expect(
				await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
			).not.toContain(frameHost);
		}
		await page.goto(gallery);
		await expect(page.getByLabel("Saved video playback")).toBeVisible();
		const downloading = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).click();
		const file = await downloading;
		expect(file.suggestedFilename()).toBe(`siluet-video-${jobId.slice(0, 8)}.mp4`);
		expect(await readFile(await file.path())).toEqual(bytes);
		expect(fixture.requests).toHaveLength(providerRequests);
		expect(submissions()).toEqual([expectedPost]);
		expect(frameReads).toEqual([]);
		expect(
			fixture.requests.filter(
				({ path }) => path === "/unexpected" || path.includes("upload") || path.includes(frameHost),
			),
		).toEqual([]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
}

for (const mode of modes) {
	test(`ToAPIs Seedance 2 Mini queues one ${mode.operation} task and reopens its saved clip offline`, async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await miniJourney(page, mode);
	});
}
