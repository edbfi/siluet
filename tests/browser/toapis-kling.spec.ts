// Rule 6 (batch 2): legacy Kling's built-app journey on its representative `kling-v3`, from Queue
// under Siluet's business ID on the `mode` wire, open-absent D4 and the acknowledgement its paid check
// settled (`object: "video"`, a matching `task_id`, an empty `status`) to verified Save, offline
// reopen and byte-identical download. Offline fixtures only; the clip is the synthetic H.264/AAC
// fixture.
// https://docs.toapis.com/docs/en/api-reference/videos/kling-v3/generation
import { readFile, rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import check from "../../src/lib/server/providers/toapis/kling-v3.check.json";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";
import { expectVideoOutput } from "./video-output";

const model = "kling-v3";
const taskId = check.acknowledgement.body.id;
const priceAcceptance = "I accept the unknown price and Gallery Save limitations.";
const openAbsent =
	"ToAPIs does not document disable_nsfw for this model. Siluet sends disable_nsfw: false anyway.";
const count = "ToAPIs does not state how many clips this model returns.";
const container =
	"ToAPIs does not state this model's file format. If ToAPIs reports a format other than MP4, Siluet downloads and saves nothing";
const modes = "Kling's std mode makes 720p video and pro mode 1080p.";

/** The recorded responses: the legacy acknowledgement, then the settled completion. */
function klingProvider(bytes: Buffer, expiresAt: number, submitted: (body: unknown) => void) {
	const completed = check.reads.at(-1) as (typeof check.reads)[number];
	let business = "";
	return async (request: Request, path: string) => {
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (path === "/toapis/video-submit") {
			const body = (await request.json()) as { client_business_id: string };
			business = body.client_business_id;
			submitted(body);
			return Response.json(check.acknowledgement.body);
		}
		if (path === `/toapis/video-status/${taskId}`)
			return Response.json({
				...completed.body,
				client_business_id: business,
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

test("ToAPIs kling-v3 queues one text-to-video task on its legacy reply and reopens its saved clip offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const nearExpiry = await writeReviewPricing(cacheHome, 30 * 24 * 60 * 60 - 180);
	const fixtureTime = nearExpiry.toapisExpiry - 120_000;
	const bytes = h264Aac();
	const prompt = "A paper boat drifts across a still pond at dawn.";
	const negative = "Avoid wakes https://notes.example.org/pond?sig=private-negative";
	const bodies: unknown[] = [];
	// The recorded completion, expiring a day after the journey's clock.
	const expiresAt = Math.floor(fixtureTime / 1000) + 86_400;
	const fixture = startProviderFixtures(
		klingProvider(bytes, expiresAt, (body) => bodies.push(body)),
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
		await expect(page.getByText("Text to video", { exact: true })).toBeVisible();
		// Pro, the largest offered mode, at the page's 16:9 (G16); 4k is held over the caps.
		const mode = page.getByRole("combobox", { name: "Mode", exact: true });
		const duration = page.getByRole("combobox", { name: "Duration (seconds)", exact: true });
		const ratio = (value: string) => page.getByRole("radio", { name: value, exact: true });
		const audio = page.getByLabel("Audio", { exact: true });
		await expect(mode).toHaveValue("pro");
		await expect(mode.locator('option[value="4k"]')).toBeDisabled();
		await expect(ratio("16:9")).toBeChecked();
		for (const value of ["9:16", "1:1"]) await expect(ratio(value)).toBeEnabled();
		await expect(duration).toHaveValue("5");
		await expect(duration.getByRole("option")).toHaveCount(13);
		await expect(audio).not.toBeChecked();
		await expect(page.getByLabel("Watermark", { exact: true })).not.toBeChecked();
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(` ${prompt} `);
		await mode.selectOption("std");
		await ratio("9:16").check();
		await duration.selectOption("15");
		await audio.check();
		const cfg = page.getByLabel("Prompt adherence (optional)");
		await expect(cfg).toHaveValue("");
		await cfg.fill("0.6789");
		const negativeField = page.getByRole("textbox", { name: "Negative prompt" });
		await expect(negativeField).toHaveValue("");
		const panel = page.getByRole("region", { name: "Review", exact: true });
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		const consent = panel.getByRole("checkbox", { name: priceAcceptance, exact: true });
		const reviewButton = page.getByRole("button", { name: "Review request" });
		await reviewButton.click();
		await expect(panel).toContainText(/Negative prompt omitted.*default/, { useInnerText: true });
		await consent.check();
		await expect(queue).toBeEnabled();
		await negativeField.fill(` ${negative} `);
		await expect(queue).toHaveCount(0);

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
		expect(reply.blockers).toEqual([]);
		expect(reply.requiresConsent).toBe(true);
		expect(reply.quote.status).toBe("unknown");
		const body = {
			duration: 15,
			mode: "std",
			aspect_ratio: "9:16",
			audio: true,
			watermark: false,
			disable_nsfw: false,
			model,
			prompt,
			metadata: { cfg_scale: 0.6789, negative_prompt: negative },
		};
		// The page documents business-ID lookup, so Queue assigns Siluet's ID.
		expect(reply.preview).toEqual({
			...body,
			prompt: "[Prompt hidden]",
			metadata: { cfg_scale: 0.6789, negative_prompt: "[Negative prompt hidden]" },
			client_business_id: "[Siluet assigns a correlation ID at Queue]",
		});
		await expect(panel.locator("pre")).not.toBeVisible();
		await expect(panel).toContainText("Negative prompt: Avoid wakes [URL hidden]", {
			useInnerText: true,
		});
		expect(JSON.stringify(reply)).not.toMatch(/notes\.example|private-negative/);
		await expect(panel).toContainText("Prompt adherence 0.6789.");
		await expectVideoOutput(panel, `Mode ${body.mode} · ${body.aspect_ratio}`);
		for (const sentence of [openAbsent, count, container, modes])
			await expect(panel.getByText(sentence, { exact: false })).toBeVisible();
		await expect(panel.getByText(/no lookup for this request/)).toHaveCount(0);
		await expect(
			panel.getByText(/verified ToAPIs representative for text-to-video with a Kling mode/),
		).toBeVisible();
		await expect(panel.getByText(/H\.264\/AAC MP4 files up to 15 seconds.+1 second/)).toBeVisible();
		await expect(panel.getByText(/1,920 px per edge and 2,073,600 total pixels/)).toBeVisible();
		await expect(
			page.getByRole("link", { name: "Kling v3 API reference · 2026-12-09" }),
		).toHaveAttribute(
			"href",
			"https://docs.toapis.com/docs/en/api-reference/videos/kling-v3/generation",
		);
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
				options: {
					duration: 15,
					mode: "std",
					aspect_ratio: "9:16",
					audio: true,
					watermark: false,
					"metadata.cfg_scale": 0.6789,
					"metadata.negative_prompt": ` ${negative} `,
				},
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
		// Unchecked consent, and a held 4k cell forged after Review, send nothing.
		for (const refusal of [
			{ ...draftRequest, acceptUnknown: false },
			{
				...draftRequest,
				acceptUnknown: true,
				draft: { ...draftRequest.draft, options: { ...draftRequest.draft.options, mode: "4k" } },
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

		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();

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
		await job.getByRole("link", { name: "Open saved video" }).click();
		const gallery = `${origin}/gallery/${jobId}`;
		await expect(page).toHaveURL(gallery);
		const expectedPost = {
			path: "/toapis/video-submit",
			method: "POST",
			key: providerFixtureKeys.restricted,
		};
		// One POST of the exact body under Siluet's business ID, then reads only by the acknowledged
		// task ID.
		expect(submissions()).toEqual([expectedPost]);
		expect(bodies).toEqual([
			{
				...body,
				client_business_id: expect.stringMatching(
					/^siluet-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
				),
			},
		]);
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
});
