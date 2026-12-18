// G11a Wan 3.0 amendment: the `ratio` wire's and decision 2's built-app journey on its
// representative `wan3.0-video`, from Queue without a business ID to verified Save, offline reopen
// and byte-identical download. Offline fixtures only; the clip is the synthetic H.264/AAC fixture.
// https://docs.toapis.com/docs/en/api-reference/videos/wan3.0/generation
import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import check from "../../src/lib/server/providers/toapis/wan3.0-video.check.json";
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

const model = "wan3.0-video";
const negative = "No rain https://example.com/hidden?sig=private";
const taskId = check.acknowledgement.body.id;
const priceAcceptance = "I accept the unknown price and Gallery Save limitations.";
const eligibility =
	"ToAPIs says disable_nsfw: false takes effect only for eligible accounts and regions.";
const lookup = "ToAPIs offers no lookup for this request if its reply is lost.";
const count = "ToAPIs does not state how many clips this model returns.";
const container =
	"ToAPIs does not state this model's file format. If ToAPIs reports a format other than MP4, Siluet downloads and saves nothing";

/** The recorded responses: the `video` acknowledgement, then the settled completion. */
function wanProvider(bytes: Buffer, expiresAt: number, submitted: (body: unknown) => void) {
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

for (const operation of [
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
] as const) {
	test(`ToAPIs wan3.0-video queues one uncorrelated ${operation} task and reopens its saved clip offline`, async ({
		page,
	}) => {
		await wanJourney(page, operation);
	});
}

async function wanJourney(
	page: Page,
	operation: "text-to-video" | "first-frame-to-video" | "first-and-last-frame-to-video",
) {
	const framed = operation !== "text-to-video";
	const paired = operation === "first-and-last-frame-to-video";
	const first = "https://first.example.com/start.png?sig=private-first#start";
	const last = "https://last.example.com/end.jpg?sig=private-last#end";
	const frames = paired ? [first, last] : [first];
	const labels = paired
		? ["Starting frame · first.example.com", "Ending frame · last.example.com"]
		: ["Starting frame · first.example.com"];
	const image_with_roles = frames.map((url, i) => ({
		url,
		role: i ? "last_frame" : "first_frame",
	}));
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
	const fixture = startProviderFixtures(wanProvider(bytes, expiresAt, (body) => bodies.push(body)));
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
		if (framed) {
			await page
				.getByRole("radio", {
					name: paired ? "First and last frame" : "Animate a still",
					exact: true,
				})
				.check();
			await expect(page.locator('input[type="file"]')).toHaveCount(0);
			const starting = page.getByRole("textbox", { name: "Starting frame" });
			await starting.fill(first.replace("https:", "http:"));
			await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
			await starting.fill(first);
			const ending = page.getByRole("textbox", { name: "Ending frame" });
			await expect(ending).toHaveCount(paired ? 1 : 0);
			if (paired) await ending.fill(last);
		} else {
			await expect(page.getByRole("radio", { name: "Text to video", exact: true })).toBeChecked();
			await expect(page.getByRole("textbox", { name: "Starting frame" })).toHaveCount(0);
		}
		const resolution = page.getByRole("combobox", { name: "Resolution", exact: true });
		const ratio = page.getByRole("combobox", { name: "Ratio", exact: true });
		const duration = page.getByRole("combobox", { name: "Duration (seconds)", exact: true });
		await expect(resolution).toHaveValue(framed ? "720p" : "1080p");
		await expect(ratio).toHaveValue("16:9");
		await expect(duration).toHaveValue("5");
		await expect(duration.getByRole("option")).toHaveCount(29);
		if (framed) await expect(resolution.getByRole("option")).toHaveText(["480p", "720p"]);
		else
			await expect(ratio.locator("option:not([disabled])")).toHaveText([
				"16:9",
				"9:16",
				"1:1",
				"4:3",
				"3:4",
			]);
		await expect(page.getByLabel("Audio", { exact: true })).toBeChecked();
		await expect(page.getByLabel("Watermark", { exact: true })).not.toBeChecked();
		await expect(page.getByLabel("Prompt extend", { exact: true })).toBeChecked();
		await expect(
			page.getByText("Leave empty to let ToAPIs choose.", { exact: true }),
		).toBeVisible();
		const draftPrompt = operation === "first-frame-to-video" ? "" : ` ${prompt} `;
		if (draftPrompt)
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(draftPrompt);
		const exclude = page.getByRole("textbox", { name: "Negative prompt (optional)" });
		await expect(exclude).toHaveValue("");
		await expect(
			page.getByText("ToAPIs does not state a default.", { exact: false }),
		).toBeVisible();
		await exclude.fill(`  ${negative}  `);
		// At 720p every explicit ratio is offered.
		await resolution.selectOption("720p");
		await expect(ratio.locator("option:not([disabled])")).toHaveText([
			"16:9",
			"9:16",
			"1:1",
			"4:3",
			"3:4",
			"21:9",
		]);
		const output = framed
			? { resolution: "720p", ratio: "16:9" }
			: { resolution: "1080p", ratio: "9:16" };
		if (!framed) {
			await resolution.selectOption(output.resolution);
			await ratio.selectOption(output.ratio);
		}
		await duration.selectOption("8");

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
		const body = {
			duration: 8,
			...output,
			audio: true,
			watermark: false,
			prompt_extend: true,
			disable_nsfw: false,
			model,
			...(draftPrompt && { prompt }),
			...(framed && { image_with_roles }),
			metadata: { negative_prompt: negative },
		};
		// No business ID: ToAPIs offers no lookup on this page.
		expect(reply.preview).toEqual({
			...body,
			...(framed && {
				image_with_roles: image_with_roles.map(({ role }, i) => ({ role, url: labels[i] })),
			}),
			metadata: { negative_prompt: "No rain [URL hidden]" },
		});
		expect(JSON.stringify(reply)).not.toContain("sig=private");
		const panel = page.getByRole("region", { name: "Review", exact: true });
		await expectVideoOutput(panel, `${output.resolution} · ${output.ratio}`);
		for (const sentence of [eligibility, lookup, count, container])
			await expect(panel.getByText(sentence, { exact: false })).toBeVisible();
		if (framed) {
			expect(reply.frames).toEqual(labels);
			await expect(panel.getByRole("list", { name: "Frames" }).getByRole("listitem")).toHaveText(
				labels,
			);
			await expect(panel).toContainText("Siluet never opens these links");
			await expect(panel).toContainText("whether the selected ratio or the starting frame");
			await expect(panel.getByText(/only frame example.*adaptive.*reference assets/)).toBeVisible();
			await expect(
				panel.getByText(`representative for ${operation} in offline fixtures`, { exact: false }),
			).toBeVisible();
			await expect(panel).not.toContainText("30 MB");
		} else
			await expect(
				panel.getByText(/verified ToAPIs representative for text-to-video with a ratio/),
			).toBeVisible();
		await expect(panel.getByText(/H\.264\/AAC MP4 files up to 30 seconds.+1 second/)).toBeVisible();
		await expect(panel.getByText(/1,920 px per edge and 2,073,600 total pixels/)).toBeVisible();
		await expect(
			page.getByRole("link", { name: "Wan 3.0 API reference · 2026-12-18" }),
		).toHaveAttribute(
			"href",
			"https://docs.toapis.com/docs/en/api-reference/videos/wan3.0/generation",
		);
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
				operation,
				prompt: draftPrompt,
				options: {
					duration: 8,
					...output,
					audio: true,
					watermark: false,
					prompt_extend: true,
					"metadata.negative_prompt": `  ${negative}  `,
				},
				...(framed && { frames }),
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
		// Unchecked consent, and a held cell forged after Review, send nothing.
		for (const refusal of [
			{ ...draftRequest, acceptUnknown: false },
			{
				...draftRequest,
				acceptUnknown: true,
				draft: {
					...draftRequest.draft,
					options: { ...draftRequest.draft.options, resolution: "1080p", ratio: "21:9" },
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
		if (framed) {
			await expect(job).not.toContainText("Fallback pricing unknown.");
			expect(await page.content()).not.toMatch(
				/first\.example|last\.example|private-first|private-last/,
			);
			expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
				/first\.example|last\.example|private-first|private-last/,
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
