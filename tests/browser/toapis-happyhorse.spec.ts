// HappyHorse 1.1 text, reference images and a starting frame share the journey from Queue
// without a business ID, open-absent D4 and a `video` acknowledgement with a matching `task_id` to
// verified Save, offline reopen and byte-identical download. Offline fixtures only; the clip is the
// synthetic H.264/AAC fixture.
// https://docs.toapis.com/docs/en/api-reference/videos/happyhorse/generation
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import check from "../../src/lib/server/providers/toapis/happyhorse-1.1.check.json";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo, playAfterSeek, playsH264 } from "./saved-video-playback";
import { test } from "./studio-test";

const model = "happyhorse-1.1";
const taskId = check.acknowledgement.body.id;
const priceAcceptance = "I accept the unknown price and Gallery Save limitations.";
const openAbsent =
	"ToAPIs does not document disable_nsfw for this model. Siluet sends disable_nsfw: false anyway.";
const lookup = "ToAPIs offers no lookup for this request if its reply is lost.";
const count = "ToAPIs does not state how many clips this model returns.";
const container =
	"ToAPIs does not state this model's file format. If ToAPIs reports a format other than MP4, Siluet downloads and saves nothing";

/** The recorded responses: the `video` acknowledgement, then the settled completion. */
function happyhorseProvider(bytes: Buffer, expiresAt: number, submitted: (body: unknown) => void) {
	const completed = check.reads.at(-1) as (typeof check.reads)[number];
	return async (request: Request, path: string) => {
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (path === "/toapis/video-submit") {
			submitted(await request.json());
			return Response.json(check.acknowledgement.body);
		}
		if (path === `/toapis/video-status/${taskId}`)
			return Response.json({
				...completed.body,
				usage: completed.usage,
				billing: completed.billing,
				expires_at: expiresAt,
				result: {
					type: "video",
					data: [{ url: "https://93.184.216.34/result/video?key=secret-result", format: "mp4" }],
				},
			});
		if (path === "/media/video") {
			expect(request.headers.has("authorization")).toBe(false);
			return new Response(new Uint8Array(bytes));
		}
		return null;
	};
}

const operations = ["text-to-video", "image-reference-to-video", "first-frame-to-video"] as const;
for (const operation of operations) {
	test(`ToAPIs happyhorse-1.1 queues one uncorrelated ${operation} task and reopens its saved clip offline`, async ({
		page,
		browserName,
	}) => journey(page, operation, browserName));
}
async function journey(page: Page, operation: (typeof operations)[number], browserName: string) {
	const guided = operation === "image-reference-to-video";
	const framed = operation === "first-frame-to-video";
	const hasImages = guided || framed;
	const first = "https://boat.example.org/one.jpg?sig=private-first#crop";
	const second = "https://sky.example.org/two.png?sig=private-second";
	const references = [first, second, first];
	const signedParts = /one\.jpg|two\.png|private-first|private-second|#crop/;
	const privateData = new RegExp(
		`boat\\.example|sky\\.example|secret-result|${signedParts.source}`,
	);
	const hostReads: string[] = [];
	page.on("request", (request) => {
		if (/(boat|sky)\.example/.test(request.url())) hostReads.push(request.url());
	});
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const nearExpiry = await writeReviewPricing(cacheHome, 30 * 24 * 60 * 60 - 180);
	const fixtureTime = nearExpiry.toapisExpiry - 120_000;
	const bytes = h264Aac();
	const prompt = "A paper boat drifts across a still pond at dawn.";
	const bodies: unknown[] = [];
	// The recorded completion, expiring a day after the journey's clock.
	const expiresAt = Math.floor(fixtureTime / 1000) + 86_400;
	const fixture = startProviderFixtures(
		happyhorseProvider(bytes, expiresAt, (body) => bodies.push(body)),
	);
	const env = {
		...fixture.env,
		XDG_CACHE_HOME: cacheHome,
		SILUET_TEST_PROVIDER_TIME: String(fixtureTime),
	};
	const submissions = () => fixture.requests.filter(({ path }) => path === "/toapis/video-submit");
	const statusReads = () =>
		fixture.requests.filter(({ path }) => path.startsWith("/toapis/video-status/"));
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
		await expect(page.getByRole("radio", { name: "Text to video", exact: true })).toBeChecked();
		const panel = page.getByRole("region", { name: "Review", exact: true });
		const reviewButton = panel.getByRole("button", { name: "Review request" });
		const queue = panel.getByRole("button", { name: "Queue 1 request" });
		const consent = panel.getByRole("checkbox", {
			name: guided ? "I accept the unknown total charge." : priceAcceptance,
			exact: true,
		});
		const missingSize =
			/[\d,]+ × [\d,]+|exact (pixel sizes|dimensions)|unknown dimensions|pixels are unknown/i;
		const start = page.getByRole("textbox", { name: "Starting frame" });
		if (framed) {
			await page.getByRole("radio", { name: "Animate a still", exact: true }).check();
			await expect(page.locator('input[type="file"]')).toHaveCount(0);
			await expect(page.getByRole("textbox", { name: "Ending frame" })).toHaveCount(0);
			await expect(page.getByRole("group", { name: "Aspect ratio" })).toHaveCount(0);
			await expect(page.getByRole("combobox", { name: /\bratio\b/i })).toHaveCount(0);
			await expect(page.getByRole("radio", { name: /^\d+:\d+$/ })).toHaveCount(0);
			await start.fill(first.replace("https:", "http:"));
			await expect(reviewButton).toBeDisabled();
			await start.fill(first.replace("private-first", "private-second"));
		} else if (guided) {
			await page.getByRole("radio", { name: "Guide with reference images" }).check();
			const group = page.getByRole("group", { name: "Reference images" });
			await expect(group.locator('input[type="file"]')).toHaveCount(0);
			await group.getByRole("textbox", { name: "Reference image 1" }).fill(second);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await reviewButton.click();
			await expect(panel.getByText(/1080P · 16:9 · 1 reference image\./)).toBeVisible();
			await expect(panel).not.toContainText(missingSize);
			await expect(panel.getByRole("checkbox")).toHaveCount(1);
			await expect(consent).not.toBeChecked();
			await consent.check();
			for (const index of [2, 3]) {
				await group.getByRole("button", { name: "Add a reference image" }).click();
				await group.getByRole("textbox", { name: `Reference image ${index}` }).fill(first);
			}
			await group.getByRole("button", { name: "Move up reference image 2" }).press("Enter");
		}
		const resolution = page.getByRole("combobox", { name: "Resolution", exact: true });
		const duration = page.getByRole("combobox", { name: "Duration (seconds)", exact: true });
		const ratio = (value: string) => page.getByRole("radio", { name: value, exact: true });
		const promptBox = page.getByRole("textbox", { name: "Prompt", exact: true });
		await expect(resolution).toHaveValue("1080P");
		await expect(duration).toHaveValue("5");
		await expect(duration.getByRole("option")).toHaveCount(13);
		await expect(page.getByLabel("Watermark", { exact: true })).not.toBeChecked();
		const seed = page.getByRole("textbox", { name: "Seed (optional)", exact: true });
		await expect(seed).toHaveValue("");
		// The page refuses `<|` and `|>` in the prompt: the composer says so before Review.
		await promptBox.fill("A horse <|gallops");
		await expect(page.getByText(/Remove “<\|” and “\|>” from the prompt/).first()).toBeVisible();
		await expect(reviewButton).toBeDisabled();
		const draftPrompt = framed ? "   " : ` ${prompt} `;
		await promptBox.fill(draftPrompt);
		if (framed) {
			await expect(promptBox).not.toHaveAttribute("required");
			await expect(resolution.getByRole("option")).toHaveText(["720P", "1080P"]);
		} else {
			await expect(ratio("16:9")).toBeChecked();
			for (const value of ["9:21", "21:9"]) await expect(ratio(value)).toBeDisabled();
			for (const value of ["9:16", "1:1", "4:3", "3:4", "4:5", "5:4"])
				await expect(ratio(value)).toBeEnabled();
			// At 720P every ratio is offered.
			await resolution.selectOption("720P");
			await expect(ratio("9:21")).toBeEnabled();
			await ratio("9:21").check();
			await duration.selectOption("4");
			if (guided) await seed.fill("42");
		}

		// Review a blank or positive seed before selecting zero. A signed-query edit
		// on the starting frame also clears approval.
		const changes = framed ? [() => start.fill(first)] : [];
		changes.push(() => seed.fill("0"));
		for (const change of changes) {
			await reviewButton.click();
			await expect(consent).not.toBeChecked();
			await consent.check();
			await expect(queue).toBeEnabled();
			await change();
			await expect(queue).toHaveCount(0);
		}

		// Intercept so Chromium exposes the composer identity for the signed Queue request.
		await page.route("**/video/review", (route) => route.continue(), { times: 1 });
		const reviewing = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === "/video/review" &&
				response.request().method() === "POST",
		);
		await reviewButton.click();
		const review = await reviewing;
		expect(review.ok()).toBe(true);
		const reply = await review.json();
		expect(JSON.stringify(reply)).not.toMatch(signedParts);
		expect(reply.blockers).toEqual([]);
		expect(reply.requiresConsent).toBe(true);
		expect(reply.quote.status).toBe("unknown");
		const output = framed
			? { duration: 5, resolution: "1080P" }
			: { duration: 4, resolution: "720P", aspect_ratio: "9:21" };
		const body = {
			...output,
			watermark: false,
			disable_nsfw: false,
			model,
			metadata: { seed: 0 },
			...(framed
				? { action: "image-to-video", image_urls: [first] }
				: {
						action: guided ? "reference-to-video" : "text-to-video",
						...(guided && { reference_images: references }),
						prompt,
					}),
		};
		// No business ID: ToAPIs offers no lookup on this page.
		expect(reply.preview).toEqual({
			...body,
			...(framed && { image_urls: [expect.stringContaining("Starting frame")] }),
			...(guided && {
				reference_images: references.map((_, i) => `[Reference image ${i + 1} URL hidden]`),
			}),
		});
		for (const sentence of [openAbsent, lookup, count, container])
			await expect(panel.getByText(sentence, { exact: false })).toBeVisible();
		await expect(
			panel.getByText(
				hasImages
					? /verified offline.*toapis\.com.*api\.toapis\.com/
					: /verified ToAPIs representative for text-to-video with an action/,
			),
		).toBeVisible();
		await expect(panel.locator("pre")).toBeHidden();
		await expect(
			panel.getByText("Seed 0 selected. ToAPIs gives no repeatability guarantee."),
		).toBeVisible();
		await expect(panel.getByRole("checkbox")).toHaveCount(1);
		if (framed) {
			await expect(panel.getByRole("list", { name: "Frames" }).getByRole("listitem")).toHaveText([
				"Starting frame · boat.example.org",
			]);
			for (const setting of [
				"Clip count unknown, zero submission retries, zero new uploads",
				"1080P",
				/\b5 (s\b|seconds)/,
				/watermark (is )?off/i,
				/prompt (is )?omitted|no prompt/i,
				"10 MB",
				"300",
				"2:5",
				"5:2",
				"ToAPIs chooses the output shape.",
			])
				await expect(panel).toContainText(setting, { useInnerText: true });
		}
		if (guided) {
			await expect(
				panel.getByRole("list", { name: "Reference images" }).getByRole("listitem"),
			).toHaveText([
				"Reference image 1 · boat.example.org",
				"Reference image 2 · sky.example.org",
				"Reference image 3 · boat.example.org",
			]);
			await expect(panel.getByText(/720P · 9:21 · 3 reference images\./)).toBeVisible();
		}
		if (hasImages) {
			await expect(panel).not.toContainText(missingSize);
			await expect(panel).toContainText("Whether ToAPIs accepts it or applies it is unverified");
			await expect(panel).toContainText("Siluet has no rate for HappyHorse");
			await panel.getByText("Outgoing request", { exact: true }).click();
			await expect(panel.locator("pre")).toBeVisible();
			expect(JSON.parse((await panel.locator("pre").textContent()) ?? "")).toEqual(reply.preview);
			if (guided) await expect(panel).toContainText("including queries and fragments");
			await expect(panel).not.toContainText(signedParts);
		}
		await expect(panel.getByText(/H\.264\/AAC MP4 files up to 15 seconds.+1 second/)).toBeVisible();
		await expect(panel.getByText(/1,920 px per edge and 2,073,600 total pixels/)).toBeVisible();
		await expect(
			page.getByRole("link", {
				name: `HappyHorse 1.1 API reference · 2026-12-${guided ? "14" : "09"}`,
			}),
		).toHaveAttribute(
			"href",
			"https://docs.toapis.com/docs/en/api-reference/videos/happyhorse/generation",
		);
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		const draftRequest = {
			batch: {
				...review.request().postDataJSON().batch,
				terms: reply.batch.terms,
				acceptUploadCost: false,
			},
			draft: {
				model,
				operation,
				prompt: draftPrompt,
				// In the page's order: the starting values, then the seed it was given.
				options: { ...output, watermark: false, seed: 0 },
				...(framed && { frames: [first] }),
				...(guided && { references }),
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
		// Unchecked consent and an unsupported tier/ratio combination send nothing.
		for (const refusal of [
			{ ...draftRequest, acceptUnknown: false },
			{
				...draftRequest,
				acceptUnknown: true,
				draft: {
					...draftRequest.draft,
					options: { ...draftRequest.draft.options, resolution: "1080P", aspect_ratio: "9:21" },
				},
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
		const queuing = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === "/video/queue" &&
				response.request().method() === "POST",
		);
		await queue.click();
		const queued = await queuing;
		expect(queued.ok()).toBe(true);
		const request = { ...draftRequest, acceptUnknown: true, token: reply.token };
		expect(JSON.stringify(review.request().postDataJSON().draft)).toEqual(
			JSON.stringify(draftRequest.draft),
		);
		const { jobId } = await queued.json();
		const job = page.locator(`#job-${jobId}`);
		await viewQueuedJob(page, jobId);
		await expect(job.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		if (hasImages) {
			await expect(job).toContainText(
				framed ? "Starting frame" : "Reference image 1 · Reference image 2 · Reference image 3",
			);
			expect(await page.content()).not.toMatch(privateData);
			expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
				privateData,
			);
		}
		await job.getByRole("link", { name: "Open saved video" }).click();
		const gallery = `${origin}/gallery/${jobId}`;
		await expect(page).toHaveURL(gallery);
		const expectedPost = {
			path: "/toapis/video-submit",
			method: "POST",
			key: providerFixtureKeys.restricted,
		};
		// One POST of the exact body, then reads only by the acknowledged task ID.
		expect(submissions()).toEqual([expectedPost]);
		expect(bodies).toEqual([body]);
		expect(statusReads().length).toBeGreaterThan(0);
		expect(
			statusReads().every(
				({ path, key }) =>
					path === `/toapis/video-status/${taskId}` && key === providerFixtureKeys.restricted,
			),
		).toBe(true);

		// Remove the key, restart after the quote's expiry and stop the provider: the claim replays
		// without a POST, and the saved clip reopens and downloads offline.
		const removal = await ownerRequest(page).post(`${settings}/toapis?/remove`, {
			headers: { origin, "x-sveltekit-action": "true" },
			form: { provider: "toapis" },
		});
		expect(removal.ok()).toBe(true);
		const providerRequests = fixture.requests.length;
		await server.stop();
		expect(server.diagnostics()).not.toMatch(privateData);
		for (const name of await readdir(directory)) {
			if (/^(studio|diagnostics)\.db/.test(name))
				expect(await readFile(join(directory, name), "latin1")).not.toMatch(privateData);
		}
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
		expect(await page.content()).not.toMatch(privateData);
		const video = await loadSavedVideo(page);
		// Wait for playback or Firefox's decoder notice before the player changes layout.
		if (browserName === "firefox" && !(await playsH264(video))) {
			await expect(
				page.getByText("This browser can't play this video.", { exact: false }),
			).toBeVisible();
		} else {
			await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration)).toBe(2);
			await playAfterSeek(video, 1);
		}
		const downloading = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).press("Enter");
		const file = await downloading;
		expect(file.suggestedFilename()).toBe(`siluet-video-${jobId.slice(0, 8)}.mp4`);
		expect(await readFile(await file.path())).toEqual(bytes);
		expect(fixture.requests).toHaveLength(providerRequests);
		expect(hostReads).toEqual([]);
		expect(fixture.requests.filter(({ path }) => path.startsWith("/media/"))).toEqual([
			{ path: "/media/video", method: "GET", key: null },
		]);
		expect(
			fixture.requests.filter(
				({ method, path }) => method === "POST" && path !== "/dns/93.184.216.34",
			),
		).toEqual([expectedPost]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
}
