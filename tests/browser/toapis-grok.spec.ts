// Built journeys for Grok’s explicit generation mode and Hailuo’s tier table.
// Replay the recorded acknowledgements and completions against a synthetic H.264/AAC clip.
import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import grok from "../../src/lib/server/providers/toapis/grok-video-1.5.check.json";
import hailuo from "../../src/lib/server/providers/toapis/MiniMax-Hailuo-02.retry.check.json";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";

const priceAcceptance = "I accept the unknown price and Gallery Save limitations.";
const eligibility =
	"ToAPIs says disable_nsfw: false takes effect only for eligible accounts and regions.";
const lookup = "ToAPIs offers no lookup for this request if its reply is lost.";
const count = "ToAPIs does not state how many clips this model returns.";
const container =
	"ToAPIs does not state this model's file format. If ToAPIs reports a format other than MP4, Siluet downloads and saves nothing";

async function openModel(
	page: Page,
	server: Awaited<ReturnType<typeof startStudio>>,
	model: string,
) {
	const { origin } = server.origin;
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
	await expect(page.getByRole("heading", { name: `${model} · ToAPIs`, exact: true })).toBeVisible();
	await expect(page.getByText("Text to video", { exact: true })).toBeVisible();
}

function hailuoControls(page: Page) {
	const control = (name: string) => page.getByRole("combobox", { name, exact: true });
	return {
		optimizer: control("Optimize prompt"),
		fast: control("Speed up prompt optimization"),
		watermark: control("Add watermark"),
	};
}

function recordedProvider(
	check: typeof grok | typeof hailuo,
	bytes: Buffer,
	expiresAt: number,
	submitted: (body: unknown) => void,
) {
	const model = check.model;
	const taskId = check.acknowledgement.body.id;
	const completed = check.reads.at(-1);
	if (!completed) throw Error("Missing recorded completion");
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

for (const check of [grok, hailuo]) {
	test(`ToAPIs ${check.model} queues one uncorrelated text-to-video task and reopens its saved clip offline`, async ({
		page,
	}) => reopenOffline(page, check));
}

async function reopenOffline(page: Page, check: typeof grok | typeof hailuo) {
	const model = check.model;
	const taskId = check.acknowledgement.body.id;
	const tiers = check === hailuo;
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
		recordedProvider(check, bytes, expiresAt, (body) => bodies.push(body)),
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
		const settings = `${origin}/settings/providers`;
		await openModel(page, server, model);
		const resolution = page.getByRole("combobox", { name: "Resolution", exact: true });
		const duration = page.getByRole("combobox", { name: "Duration (seconds)", exact: true });
		const ratio = (value: string) => page.getByRole("radio", { name: value, exact: true });
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(` ${prompt} `);
		if (tiers) {
			const controls = hailuoControls(page);
			for (const control of Object.values(controls)) {
				await expect(control).toHaveValue("unset");
				await expect(control.getByRole("option")).toHaveText(["Leave unset", "On", "Off"]);
			}
			await controls.optimizer.selectOption("false");
			await controls.fast.selectOption("true");
			await controls.watermark.selectOption("true");
			await controls.watermark.selectOption("unset");
			await expect(duration).toHaveValue("6");
			await expect(resolution).toHaveValue("1080P");
			await expect(resolution.locator('option[value="512P"]')).toBeDisabled();
			await expect(ratio("16:9")).toHaveCount(0);
			await duration.selectOption("10");
			await expect(resolution).toHaveValue("768P");
			await expect(resolution.locator('option[value="1080P"]')).toBeDisabled();
			await resolution.selectOption("512P");
			await duration.selectOption("6");
			await expect(resolution).toHaveValue("768P");
		} else {
			await expect(resolution).toHaveValue("1080p");
			await expect(ratio("16:9")).toBeChecked();
			await expect(duration).toHaveValue("8");
			await expect(duration.getByRole("option")).toHaveCount(15);
			await expect(ratio("21:9")).toBeDisabled();
			for (const value of ["1:1", "9:16", "4:3", "3:4", "3:2", "2:3"])
				await expect(ratio(value)).toBeEnabled();
			await expect(page.getByLabel("Seed", { exact: true })).toHaveCount(0);
			// At 720p every ratio is offered.
			await resolution.selectOption("720p");
			await expect(ratio("21:9")).toBeEnabled();
			await ratio("3:2").check();
			await duration.selectOption("5");
		}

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
		const options = tiers
			? { duration: 6, resolution: "768P" }
			: { duration: 5, resolution: "720p", aspect_ratio: "3:2" };
		const body = {
			...options,
			...(!tiers && { video_generation_mode: "text_to_video" }),
			disable_nsfw: false,
			model,
			prompt,
			...(tiers && { metadata: { prompt_optimizer: false, fast_pretreatment: true } }),
		};
		// No business ID: ToAPIs offers no lookup on this page.
		expect(reply.preview).toEqual(body);
		const panel = page.getByRole("region", { name: "Review", exact: true });
		for (const sentence of [lookup, count, container])
			await expect(panel.getByText(sentence, { exact: false })).toBeVisible();
		if (tiers) {
			await expect(panel).toContainText("ToAPIs does not document disable_nsfw for this model.");
			await expect(panel).toContainText(
				"verified ToAPIs representative for text-to-video with duration and resolution tiers",
			);
			await expect(panel).toContainText(/H\.264\/AAC MP4 files up to 10 seconds.+1 second/);
			await expect(panel.locator("pre")).not.toBeVisible();
			for (const text of [
				"Optimize prompt set to off.",
				"Speed up prompt optimization set to on.",
				"Add watermark omitted (provider default off).",
				"The provider does not document what faster processing does when prompt optimization is off.",
			])
				await expect(panel.getByText(text, { exact: false })).toBeVisible();
			await panel.getByText("Outgoing request", { exact: true }).click();
			await expect(panel.locator("pre")).toBeVisible();
			expect(JSON.parse((await panel.locator("pre").textContent()) ?? "")).toEqual(body);
			await expect(panel).not.toContainText(/fallback|standard route|aspect ratio/i);
			await expect(
				page.getByRole("link", { name: "MiniMax Hailuo 02 API reference · 2026-12-14" }),
			).toHaveAttribute(
				"href",
				"https://docs.toapis.com/docs/en/api-reference/videos/minimax-hailuo/generation",
			);
		} else {
			await expect(panel).toContainText(eligibility);
			await expect(
				panel.getByText(
					/verified ToAPIs representative for text-to-video with an explicit generation mode/,
				),
			).toBeVisible();
			await expect(
				panel.getByText(/H\.264\/AAC MP4 files up to 15 seconds.+1 second/),
			).toBeVisible();
			await expect(panel.getByText(/an account may be limited below 15 seconds/)).toBeVisible();
			await expect(panel.getByText(/1,920 px per edge and 2,073,600 total pixels/)).toBeVisible();
			await expect(
				page.getByRole("link", { name: "Grok Video 1.5 API reference · 2026-12-09" }),
			).toHaveAttribute(
				"href",
				"https://docs.toapis.com/docs/en/api-reference/videos/grok-video-1.5/generation",
			);
		}
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		const consent = panel.getByRole("checkbox", { name: priceAcceptance, exact: true });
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
				operation: "text-to-video",
				prompt: ` ${prompt} `,
				options: tiers
					? { ...options, "metadata.prompt_optimizer": false, "metadata.fast_pretreatment": true }
					: options,
			},
			operationKey: {
				provider: "toapis",
				model,
				route: "POST /v1/videos/generations",
				operation: "text-to-video",
			},
			count: 1,
			retryLimit: 0,
		};
		// Unchecked consent, and a held cell forged after Review, send nothing.
		for (const refusal of [
			{ ...draftRequest, acceptUnknown: false },
			{
				...draftRequest,
				acceptUnknown: true,
				draft: {
					...draftRequest.draft,
					options: tiers
						? { ...draftRequest.draft.options, resolution: "512P" }
						: { ...draftRequest.draft.options, resolution: "1080p", aspect_ratio: "21:9" },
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
		const { jobId } = await queued.json();
		const job = page.locator(`#job-${jobId}`);
		await viewQueuedJob(page, jobId);
		await expect(job.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		if (tiers) await expect(job).not.toContainText(/fallback pricing|standard route/i);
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

test("ToAPIs grok-video-1.5 queues seven reordered image references once and reopens the saved clip offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const bytes = h264Aac();
	const bodies: unknown[] = [];
	const provider = recordedProvider(grok, bytes, Math.floor(Date.now() / 1000) + 86_400, (body) =>
		bodies.push(body),
	);
	let offline = false;
	const fixture = startProviderFixtures((request, path) =>
		offline ? new Response(null, { status: 503 }) : provider(request, path),
	);
	const env = { ...fixture.env, XDG_CACHE_HOME: cacheHome };
	const external: string[] = [];
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await page.route("**/*", (route) => {
			const url = route.request().url();
			if (new URL(url).origin === origin) return route.continue();
			external.push(url);
			return route.abort();
		});
		await openModel(page, server, grok.model);
		await page.getByRole("radio", { name: "Guide with reference images" }).check();
		const prompt = "Follow the heron as it glides across the reeds.";
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(` ${prompt} `);
		const resolution = page.getByRole("combobox", { name: "Resolution", exact: true });
		const duration = page.getByRole("combobox", { name: "Duration (seconds)", exact: true });
		await expect(resolution).toHaveValue("720p");
		await expect(duration).toHaveValue("8");
		await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
		await resolution.selectOption("480p");
		await duration.selectOption("6");
		await page.getByRole("radio", { name: "2:3", exact: true }).check();

		const heron = "http://heron.example.org/wing.jpg?sig=private%2Bwing&v=2#crop";
		const sky = "https://sky.example.org/dusk.png?v=3&sig=private%2Fsky";
		const links = [
			heron,
			"https://pond.example.org/water.png?sig=private-pond",
			"http://bank.example.org/reeds.webp?sig=private-bank",
			"https://nest.example.org/twigs.jpg?sig=private-nest",
			heron,
			sky,
			heron,
		];
		const group = page.getByRole("group", { name: "Reference images" });
		await expect(group).toContainText("Public HTTP or HTTPS image link, up to 2,048 UTF-8 bytes.");
		await expect(group).not.toContainText("Poyo.ai");
		await expect(group.locator('input[type="file"]')).toHaveCount(0);
		const add = group.getByRole("button", { name: "Add a reference image" });
		for (const [index, link] of links.entries()) {
			if (index) await add.click();
			await group.getByRole("textbox", { name: `Reference image ${index + 1}` }).fill(link);
		}
		await expect(add).toHaveCount(0);
		const panel = page.getByRole("region", { name: "Review", exact: true });
		const review = panel.getByRole("button", { name: "Review request" });
		const consent = panel.getByRole("checkbox", { name: priceAcceptance, exact: true });
		const queue = panel.getByRole("button", { name: "Queue 1 request" });
		await review.click();
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await consent.check();
		await expect(queue).toBeEnabled();

		// Moving the repeated link changes only the order of the already approved inputs.
		await group.getByRole("button", { name: "Move up reference image 7" }).press("Enter");
		await expect(group.getByRole("button", { name: "Move up reference image 6" })).toBeFocused();
		await expect(queue).toHaveCount(0);
		const ordered = [...links.slice(0, 5), heron, sky];
		await review.click();
		await expect(panel.getByRole("checkbox")).toHaveCount(1);
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await expect(panel.locator("details").filter({ hasText: "Outgoing request" })).toHaveJSProperty(
			"open",
			false,
		);
		await expect(
			panel.getByRole("list", { name: "Reference images" }).getByRole("listitem"),
		).toHaveText(ordered.map((link, i) => `Reference image ${i + 1} · ${new URL(link).hostname}`));
		for (const term of [
			"7 reference images",
			"These images guide the result without setting a starting frame.",
			"ToAPIs does not guarantee that it accepts repeated links or how the image order affects the result.",
			"480p · 2:3",
			/\b6\s*(?:seconds|s\b)/,
			lookup,
			"ToAPIs may still charge for the clip, Siluet cannot find it, and Siluet never sends the request again.",
			count,
			eligibility,
			/complete link|full link/i,
			"25 MiB",
			"512 pixels",
			/H\.264\/AAC MP4 files up to 15 seconds.+1 second/,
			"api.toapis.com",
			grok.page.sha256,
		])
			await expect(panel).toContainText(term, { useInnerText: true });
		const body = {
			model: grok.model,
			video_generation_mode: "reference_images_to_video",
			prompt,
			duration: 6,
			resolution: "480p",
			aspect_ratio: "2:3",
			disable_nsfw: false,
			reference_images: ordered,
		};
		await panel.getByText("Outgoing request", { exact: true }).click();
		expect(JSON.parse(await panel.locator("pre").innerText())).toEqual({
			...body,
			prompt: "[Prompt hidden]",
			reference_images: ordered.map((_, i) => `[Reference image ${i + 1} URL hidden]`),
		});
		await expect(panel).not.toContainText(/sig=private|#crop/);
		await expect(panel).not.toContainText(prompt);
		expect(bodies).toEqual([]);

		await consent.check();
		// Swapping equal links is still an edit, even though the outgoing body stays identical.
		await page.route("**/video/queue", (route) => route.abort(), { times: 1 });
		await queue.click();
		const retry = page.getByRole("button", { name: "Retry the interrupted request" });
		await expect(retry).toBeVisible();
		await group.getByRole("button", { name: "Move up reference image 6" }).click();
		await retry.click();
		await expect(
			page.getByText("The interrupted request was never queued. Nothing was sent."),
		).toBeVisible();
		expect(bodies).toEqual([]);

		await review.click();
		await expect(consent).not.toBeChecked();
		await consent.check();
		const queuing = page.waitForResponse("**/video/queue");
		await queue.click();
		const queued = await queuing;
		expect(queued.ok()).toBe(true);
		const { jobId } = await queued.json();
		await viewQueuedJob(page, jobId);
		const gallery = `/gallery/${jobId}`;
		await expect(page.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
			"href",
			gallery,
			{ timeout: 30_000 },
		);
		expect(bodies).toEqual([body]);
		await server.stop();
		server = undefined;
		const outbound = fixture.requests.length;
		offline = true;
		server = await startStudio(directory, port, false, env);
		await page.goto(origin + gallery);
		await expect(await loadSavedVideo(page)).toBeVisible();
		const download = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).press("Enter");
		expect(await readFile(await (await download).path())).toEqual(bytes);
		expect(fixture.requests).toHaveLength(outbound);
		expect(external).toEqual([]);
		const key = providerFixtureKeys.restricted;
		expect(
			fixture.requests.filter(
				({ method, path }) =>
					method !== "GET" || !["/toapis/models", "/toapis/video-models"].includes(path),
			),
		).toEqual([
			{ path: "/toapis/video-submit", method: "POST", key },
			{ path: `/toapis/video-status/${grok.acknowledgement.body.id}`, method: "GET", key },
			{ path: "/media/video", method: "GET", key: null },
		]);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
});

test("Hailuo 2.3 Run again restores explicit defaults and omissions without restoring consent", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const model = "MiniMax-Hailuo-2.3";
	const directory = await createOwnerDirectory();
	const cache = await createOwnerDirectory();
	const bodies: unknown[] = [];
	const fixture = startProviderFixtures(async (request, path) => {
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (path === "/toapis/video-submit") {
			bodies.push(await request.json());
			return Response.json(
				{ error: { code: "invalid_request", message: "Request refused" } },
				{ status: 400 },
			);
		}
		return null;
	});
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, { ...fixture.env, XDG_CACHE_HOME: cache });
		const { origin } = server.origin;
		await openModel(page, server, model);
		const prompt = "A glass boat at dusk";
		const editor = page.getByRole("textbox", { name: "Prompt", exact: true });
		const { optimizer, fast, watermark } = hailuoControls(page);
		const again = page.getByRole("link", { name: "Run again", exact: true });
		const panel = page.getByRole("region", { name: "Review", exact: true });
		const submit = async () => {
			await page.getByRole("button", { name: "Review request" }).click();
			await expect(panel).toContainText("Same request path as verified MiniMax-Hailuo-02");
			await expect(panel).toContainText("2026-12-14");
			await expect(panel).toContainText("not tested individually");
			await expect(panel).not.toContainText("what faster processing does");
			const consent = panel.getByRole("checkbox", { name: priceAcceptance });
			const queue = page.getByRole("button", { name: "Queue 1 request" });
			await expect(consent).not.toBeChecked();
			await expect(queue).toBeDisabled();
			await consent.check();
			await queue.click();
			await viewQueuedJob(page);
		};
		await editor.fill(prompt);
		await optimizer.selectOption("true");
		await fast.selectOption("false");
		await watermark.selectOption("false");
		await submit();
		const stored = page.url();
		const id = new URL(stored).pathname.split("/").at(-1);
		const report = await ownerRequest(page).get(
			`${origin}/settings/diagnostics/__data.json?job=${id}&report=latest`,
		);
		expect(report.ok()).toBe(true);
		const payload = await report.text();
		// Text-only requests create no upload events for a provider report.
		expect(payload).toContain("No diagnostic events remain for this job.");
		for (const text of [payload, server.diagnostics()]) {
			expect(text).not.toMatch(
				/prompt_optimizer|fast_pretreatment|aigc_watermark|Optimize prompt|Speed up prompt|Add watermark/,
			);
			expect(text).not.toContain(prompt);
			expect(text).not.toContain(providerFixtureKeys.restricted);
		}
		await again.click();
		await expect(editor).toHaveValue(prompt);
		await expect(optimizer).toHaveValue("true");
		await expect(fast).toHaveValue("false");
		await expect(watermark).toHaveValue("false");
		await optimizer.selectOption("unset");
		await submit();
		await again.click();
		await expect(optimizer).toHaveValue("unset");
		await expect(fast).toHaveValue("false");
		await expect(watermark).toHaveValue("false");
		await page.goto(`${origin}/settings/privacy`);
		const save = page.getByRole("switch", { name: "Save prompts" });
		await save.click();
		await page.getByRole("button", { name: "Turn off and delete" }).click();
		await expect(save).not.toBeChecked();
		await page.goto(stored);
		await expect(page.getByText("Prompt not saved.", { exact: true })).toBeVisible();
		await expect(again).toHaveCount(0);
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption(`toapis:${model}`);
		await editor.fill(prompt);
		await watermark.selectOption("true");
		await submit();
		await expect(page.getByText("Prompt not saved.", { exact: true })).toBeVisible();
		await expect(again).toHaveCount(0);
		const base = { model, prompt, duration: 6, resolution: "1080P", disable_nsfw: false };
		expect(bodies).toEqual([
			{
				...base,
				metadata: { prompt_optimizer: true, fast_pretreatment: false, aigc_watermark: false },
			},
			{ ...base, metadata: { fast_pretreatment: false, aigc_watermark: false } },
			{ ...base, metadata: { aigc_watermark: true } },
		]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
});
