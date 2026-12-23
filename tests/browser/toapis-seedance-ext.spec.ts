// G11a and G11c representatives for text and image references,
// from Queue to verified Save, offline reopen and byte-identical download. Offline fixtures only.
// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-ext/generation
import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";

const images = Array.from(
	{ length: 30 },
	(_, i) => `https://img${i}.example.net/seed.jpg?sig=private${i}#ref`,
);

const priceAcceptance = "I accept the unknown price and Gallery Save limitations.";
const d4Disclosure =
	"ToAPIs does not document disable_nsfw for this model. Siluet sends disable_nsfw: false anyway.";
const countDisclosure =
	"ToAPIs does not state how many clips this model returns. If it returns more than one, Siluet saves none.";

test("ToAPIs seedance-2-ext queues one text task and reopens its saved clip offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await journey(page, "seedance-2-ext", false);
});
test("ToAPIs seedance-2.5-ext queues one 30-image task and reopens its saved clip offline", async ({
	page,
	browserName,
}) => {
	test.setTimeout(60_000);
	await journey(page, "seedance-2.5-ext", browserName === "chromium");
});
async function journey(
	page: Page,
	model: "seedance-2-ext" | "seedance-2.5-ext",
	checkDuration: boolean,
) {
	const references = model === "seedance-2.5-ext";
	const operation = references ? "image-reference-to-video" : "text-to-video";
	const ordered = images.with(29, images[28]).with(28, images[29]);

	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const nearExpiry = await writeReviewPricing(cacheHome, 30 * 24 * 60 * 60 - 180);
	const fixtureTime = nearExpiry.toapisExpiry - 120_000;
	const bytes = h264Aac();
	const prompt = "City skyline at sunset, camera slowly pulling back.";
	const provider = seedanceProvider(
		bytes,
		async (request) => {
			const body = await request.json();
			// The Ext wire: seconds, a ratio in size, the fixed 720p and disable_nsfw false.
			expect(body).toEqual({
				model,
				prompt,
				seconds: 8,
				...(references && { reference_images: ordered }),
				size: "9:16",
				resolution: "720p",
				disable_nsfw: false,
				client_business_id: expect.stringMatching(
					/^siluet-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
				),
			});
			return body.client_business_id;
		},
		model,
	);
	const fixture = startProviderFixtures((request, path) => provider(request, path));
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
		await page.goto(`${settings}/toapis/models`);
		const checking = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/providers/inventory",
		);
		await page.getByRole("button", { name: "Check again: video models" }).click();
		expect((await checking).ok()).toBe(true);

		await page.goto(`${origin}/video`);
		const picker = page.getByLabel("Video model and provider");
		await expect(picker.locator(`option[value="toapis:${model}"]`)).toHaveCount(1);
		await picker.selectOption(`toapis:${model}`);
		await expect(
			page.getByRole("heading", { name: `${model} · ToAPIs`, exact: true }),
		).toBeVisible();
		if (references) await page.getByRole("radio", { name: "Guide with reference images" }).check();
		else
			await expect(page.getByRole("radio", { name: "Text to video", exact: true })).toBeChecked();
		await expect(page.getByText("Text to video", { exact: true })).toBeVisible();

		// Its page's defaults; the tier is fixed, and nothing offers audio, seed or watermark.
		const seconds = page.getByRole("combobox", { name: "Seconds", exact: true });
		const size = page.getByRole("combobox", { name: "Size (aspect ratio)", exact: true });
		await expect(seconds).toHaveValue(references ? "4" : "5");
		await expect(seconds.getByRole("option")).toHaveCount(references ? 27 : 12);
		await expect(size).toHaveValue("16:9");
		await expect(size.getByRole("option")).toHaveText([
			"16:9",
			"9:16",
			"4:3",
			"3:4",
			"1:1",
			...(references ? [] : ["21:9"]),
		]);
		for (const name of ["Resolution", "Generate audio", "Seed (optional)", "Watermark"])
			await expect(page.getByLabel(name, { exact: true })).toHaveCount(0);
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(` ${prompt} `);
		if (references) {
			const group = page.getByRole("group", { name: "Reference images" });
			await expect(group).not.toContainText(/Poyo.ai|30 MB/);
			await expect(group).toContainText("array order");
			await expect(group.locator('input[type="file"]')).toHaveCount(0);
			const add = group.getByRole("button", { name: "Add a reference image" });
			if (checkDuration) await seconds.selectOption("15");
			for (const [i, image] of images.entries()) {
				if (i) await add.click();
				await group
					.getByRole("textbox", { name: `Reference image ${i + 1}`, exact: true })
					.fill(image);
			}
			await expect(add).toHaveCount(0);
			if (checkDuration) {
				await expect(seconds).toHaveValue("15");
				await expect(page.getByText(/15 seconds allows at most 10 images/).first()).toBeVisible();
				await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
				await seconds.selectOption("16");
				await seconds.selectOption("15");
				await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
				await expect(group.getByRole("textbox", { name: "Reference image 30" })).toHaveValue(
					images[29],
				);
			}
			await group.getByRole("button", { name: "Move up reference image 30" }).press("Enter");
		}
		await seconds.selectOption("8");
		await size.selectOption("9:16");

		// Intercept so Chromium exposes the composer identity for the signed Queue request.
		await page.route("**/video/review", (route) => route.continue(), { times: 1 });
		const reviewing = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === "/video/review" &&
				response.request().method() === "POST",
		);
		await page.getByRole("button", { name: "Review request" }).click();
		const review = await reviewing;
		expect(review.ok()).toBe(true);
		const reply = await review.json();
		expect(reply.blockers).toEqual([]);
		expect(reply.requiresConsent).toBe(true);
		expect(reply.quote.status).toBe("unknown");
		expect(reply.preview).toEqual({
			seconds: 8,
			size: "9:16",
			resolution: "720p",
			disable_nsfw: false,
			model,
			prompt: references ? "[Prompt hidden]" : prompt,
			...(references && {
				reference_images: images.map((_, i) => `[Reference image ${i + 1} URL hidden]`),
			}),
			client_business_id: "[Siluet assigns a correlation ID at Queue]",
		});
		const panel = page.getByRole("region", { name: "Review", exact: true });
		await expect(panel.getByText(d4Disclosure, { exact: false })).toBeVisible();
		await expect(panel.getByText(countDisclosure, { exact: false })).toBeVisible();
		if (references) {
			expect(JSON.stringify(reply)).not.toContain("private");
			await expect(panel.getByText(/use Check submission in Jobs/)).toBeVisible();
			await expect(
				panel.getByText("720p · Size 9:16 · 8 seconds · 30 reference images."),
			).toBeVisible();
			await expect(
				panel.getByRole("list", { name: "Reference images" }).getByRole("listitem"),
			).toHaveText(
				ordered.map((link, i) => `Reference image ${i + 1} · ${new URL(link).hostname}`),
			);
			await expect(
				panel.getByText(/H\.264\/AAC MP4 files up to 30 seconds.+1 second/),
			).toBeVisible();
		} else {
			await expect(
				panel.getByText(/verified ToAPIs representative for text-to-video/),
			).toBeVisible();
			await expect(
				panel.getByText(/H\.264\/AAC MP4 files up to 15 seconds.+1 second/),
			).toBeVisible();
			await expect(panel.getByText(/1,920 px per edge and 2,073,600 total pixels/)).toBeVisible();
			await expect(
				page.getByRole("link", { name: "seedance-2-ext API reference · 2026-12-09" }),
			).toHaveAttribute(
				"href",
				"https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-ext/generation",
			);
		}
		await expect(
			page.getByText("1 potentially billable submission", { exact: true }),
		).toBeVisible();
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		const consent = panel.getByRole("checkbox", {
			name: references ? "I accept the unknown total charge." : priceAcceptance,
			exact: true,
		});
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		// Unchecked consent and a scalar edit after Review send nothing.
		const draftRequest = {
			...(references && { acceptTerms: true }),
			batch: {
				...review.request().postDataJSON().batch,
				terms: reply.batch.terms,
				acceptUploadCost: false,
			},
			draft: {
				model,
				operation,
				...(references && { references: ordered }),
				prompt: ` ${prompt} `,
				options: { seconds: 8, size: "9:16" },
			},
			operationKey: {
				provider: "toapis",
				model,
				route: "POST /v1/videos/generations",
				operation,
			},
			count: 1,
			retryLimit: 0,
		};
		for (const refusal of [
			{ ...draftRequest, acceptUnknown: false },
			{
				...draftRequest,
				acceptUnknown: true,
				draft: { ...draftRequest.draft, options: { ...draftRequest.draft.options, seconds: 9 } },
			},
		]) {
			const response = await ownerRequest(page).post(`${origin}/video/queue`, {
				headers: { origin },
				data: { ...refusal, token: reply.token },
			});
			expect(response.status()).toBe(400);
			expect(await response.json()).toEqual({ error: "invalid" });
		}
		expect(submissions()).toHaveLength(0);

		await consent.check();
		if (references) {
			const terms = panel.getByRole("checkbox", { name: /I accept Gallery’s Save limits/ });
			await expect(terms).not.toBeChecked();
			await expect(queue).toBeDisabled();
			// Each consent starts its own line.
			expect((await terms.boundingBox())?.x).toBe((await consent.boundingBox())?.x);
			await terms.check();
		}
		await page.route("**/video/queue", (route) => route.continue(), { times: 1 });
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
		const job = page.locator(`#job-${jobId}`);
		await viewQueuedJob(page, jobId);
		await expect(job.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		await job.getByRole("link", { name: "Open saved video" }).click();
		const gallery = `${origin}/gallery/${jobId}`;
		await expect(page).toHaveURL(gallery);
		const expectedPost = {
			path: "/toapis/video-submit",
			method: "POST",
			key: providerFixtureKeys.restricted,
		};
		expect(submissions()).toEqual([expectedPost]);

		// Remove the key, restart after the quote's expiry and stop the provider: the claim replays
		// without a POST, and the saved clip reopens and downloads offline.
		const removal = await ownerRequest(page).post(`${settings}/toapis?/remove`, {
			headers: { origin, "x-sveltekit-action": "true" },
			form: { provider: "toapis" },
		});
		expect(removal.ok()).toBe(true);
		const providerRequests = fixture.requests.length;
		await server.stop();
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
		fixture.stop();
		await page.goto(gallery);
		await expect(await loadSavedVideo(page)).toBeVisible();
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
}
