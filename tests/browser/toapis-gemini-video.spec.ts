import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import flash11 from "../../src/lib/server/providers/toapis/gemini-omni-1.1-flash-preview-official.check.json";
import flash from "../../src/lib/server/providers/toapis/gemini-omni-flash-preview-official.check.json";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";

for (const [name, check, duration, resolution] of [
	["Flash", flash, 10, "720p"],
	["1.1 Flash", flash11, 6, "1080p"],
] as const) {
	test(`Gemini Omni ${name} signs independent decimal choices and reopens the saved clip offline`, async ({
		page,
	}) => {
		await samplingJourney(page, check, duration, resolution);
	});
}

test("Gemini Omni 1.1 Flash reviews a signed image and reopens the saved clip offline", async ({
	page,
}) => {
	await samplingJourney(page, flash11, 6, "1080p", true);
});

const frame = "https://moon.example.org/clouds.png?sig=private-final%2B#crop";
const signedParts = /clouds\.png|private-first|private-final|#crop/;
const privateData = new RegExp(`moon\\.example|secret-result|${signedParts.source}`);

async function expectFrameReview(panel: Locator) {
	await expect(panel.getByRole("list", { name: "Frames" }).getByRole("listitem")).toHaveText([
		"Starting frame · moon.example.org",
	]);
	for (const text of [
		"One clip, zero retries, zero new uploads",
		/\b6\s*(s\b|seconds)/i,
		"1080p",
		"9:16",
		/native\b.*audio|audio.*\bnative/i,
		/sync.*audio|audio.*sync/i,
		/image[_ -]to[_ -]video|image mode/i,
		/(complete|full) (?:image |starting (?:image|frame) )?(?:link|URL)/i,
		/(?:not |no |doesn['’]t ).*first frame|first frame.*(?:not |no |may differ)/i,
		"api.toapis.com",
		/H\.264\/AAC MP4 files up to 10 seconds.*1 second/,
		flash11.page.sha256,
	])
		await expect(panel).toContainText(text, { useInnerText: true });
	await expect(panel).not.toContainText(flash11.estimate.credits);
	await expect(panel).not.toContainText("without media or a task override");
	await expect(panel.getByRole("checkbox")).toHaveAccessibleName(/unknown price.*Gallery Save/i);
}

async function samplingJourney(
	page: Page,
	check: typeof flash,
	duration: number,
	resolution: string,
	imageMode = false,
) {
	test.setTimeout(80000);
	const sourceReads: string[] = [];
	await page.route("https://moon.example.org/**", (route) => {
		sourceReads.push(route.request().url());
		return route.abort();
	});
	const directory = await createOwnerDirectory();
	const cache = await createOwnerDirectory();
	const bytes = h264Aac();
	const { model, acknowledgement } = check;
	const task = acknowledgement.body.id;
	const bodies: unknown[] = [];
	const fixture = startProviderFixtures(async (request, path) => {
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (path === "/toapis/video-submit") {
			bodies.push(await request.json());
			return Response.json(acknowledgement.body);
		}
		if (path === `/toapis/video-status/${task}`)
			return Response.json({
				model,
				id: task,
				object: "generation.task",
				status: "completed",
				progress: 100,
				...(imageMode && { image_urls: [frame] }),
				result: {
					type: "video",
					data: [{ url: "https://93.184.216.34/result/video?key=secret-result", format: "mp4" }],
				},
			});
		if (path === "/media/video") return new Response(new Uint8Array(bytes));
		return null;
	});
	const env = { ...fixture.env, XDG_CACHE_HOME: cache };
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
		await page.goto(`${origin}/settings/providers/toapis/models`);
		const checking = page.waitForResponse("**/providers/inventory");
		await page.getByRole("button", { name: "Check again: video models" }).click();
		expect((await checking).ok()).toBe(true);
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption(`toapis:${model}`);
		const start = page.getByRole("textbox", { name: "Starting frame" });
		if (imageMode) {
			await page.getByRole("radio", { name: "Animate a still", exact: true }).check();
			await expect(page.locator('input[type="file"]')).toHaveCount(0);
			await expect(page.getByRole("textbox", { name: "Ending frame" })).toHaveCount(0);
			await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
			await page.getByRole("radio", { name: "9:16", exact: true }).check();
			await start.fill(frame.replace("private-final", "private-first"));
		}
		const prompt = "Clouds move across the moon.";
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		const temperature = page.getByLabel("Temperature (optional)");
		const topP = page.getByLabel("Top P (optional)");
		const review = page.getByRole("button", { name: "Review request" });
		const panel = page.getByRole("region", { name: "Review", exact: true });
		await expect(temperature).toHaveValue("");
		await expect(topP).toHaveValue("");
		const consent = panel.getByRole("checkbox");
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await temperature.fill("0.");
		await expect(temperature).toHaveValue("0.");
		for (const text of ["0.", "1e400", "1e-400", "0.10000000000000001", "2.01"]) {
			await temperature.fill(text);
			await expect(review).toBeDisabled();
		}
		await temperature.fill("0");
		await topP.fill("0.67890");
		await expect(topP).toHaveValue("0.67890");
		await topP.fill("  ");
		await expect(review).toBeEnabled();
		await review.click();
		await expect(panel).toContainText("Temperature 0.");
		await expect(panel).toContainText("Top P omitted (default unknown).");
		await consent.check();
		await temperature.clear();
		await expect(consent).not.toBeVisible();
		if (imageMode) {
			const blank = page.waitForResponse("**/video/review");
			await review.click();
			expect((await (await blank).json()).preview.metadata).toEqual({ task: "image_to_video" });
			await expect(panel).toContainText("Temperature omitted (default unknown).");
			await expect(panel).toContainText("Top P omitted (default unknown).");
		}
		await topP.fill(" 0.6789 ");
		await expect(topP).toHaveValue(" 0.6789 ");
		await temperature.fill("1.2345");
		if (imageMode) {
			await review.click();
			await expect(consent).not.toBeChecked();
			await consent.check();
			await expect(queue).toBeEnabled();
			// Only the signed query changes. The host, path, fragment and settings stay put.
			await start.fill(frame);
			await expect(queue).toHaveCount(0);
			await expect(consent).toHaveCount(0);
		}
		const reviewing = page.waitForResponse("**/video/review");
		await review.click();
		const reply = await (await reviewing).json();
		const body = {
			model,
			prompt,
			duration,
			aspect_ratio: imageMode ? "9:16" : "16:9",
			resolution,
			disable_nsfw: false,
			...(imageMode && { image_urls: [frame] }),
			metadata: {
				...(imageMode && { task: "image_to_video" }),
				temperature: 1.2345,
				topP: 0.6789,
			},
		};
		expect(reply.preview).toEqual({
			...body,
			...(imageMode && {
				prompt: expect.stringMatching(/^(Clouds move across the moon\.|\[Prompt hidden\])$/),
				image_urls: [expect.stringMatching(/Starting frame|URL hidden/i)],
			}),
		});
		await expect(panel.locator("pre")).not.toBeVisible();
		for (const text of [
			"Temperature 1.2345.",
			"Top P 0.6789.",
			"2026-12-09",
			model,
			"no lookup",
			"disable_nsfw: false",
		])
			await expect(panel).toContainText(text);
		if (imageMode) {
			expect(reply.quote.status).toBe("unknown");
			expect(JSON.stringify(reply)).not.toMatch(signedParts);
			await expectFrameReview(panel);
			await panel.getByText("Outgoing request", { exact: true }).click();
			await expect(panel.locator("pre")).toBeVisible();
			expect(JSON.parse(await panel.locator("pre").innerText())).toEqual(reply.preview);
			await expect(panel).not.toContainText(signedParts);
		} else {
			for (const text of [
				"MiniMax-Hailuo-02",
				"without media or a task override",
				"infers the mode from the prompt and any input media",
				"omits the previous interaction ID",
				"happyhorse-1.1",
			])
				await expect(panel).toContainText(text);
		}
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		expect(bodies).toEqual([]);
		await consent.check();
		// Intercept the POST so Chromium retains the signed request for replay.
		await page.route("**/video/queue", (route) => route.continue(), { times: 1 });
		const queuing = page.waitForResponse("**/video/queue");
		await queue.click();
		const queued = await queuing;
		const { jobId } = await queued.json();
		await viewQueuedJob(page, jobId);
		await expect(
			page.locator(`#job-${jobId}`).getByRole("link", { name: "Open saved video" }),
		).toHaveAttribute("href", `/gallery/${jobId}`, { timeout: 30000 });
		expect(bodies).toEqual([body]);
		expect(await page.content()).not.toMatch(privateData);
		const count = fixture.requests.length;
		await server.stop();
		expect(server.diagnostics()).not.toMatch(privateData);
		if (imageMode) {
			for (const name of await readdir(directory)) {
				if (/^(studio|diagnostics)\.db/.test(name))
					expect(await readFile(join(directory, name), "latin1")).not.toMatch(privateData);
			}
		}
		fixture.stop();
		server = await startStudio(directory, port, false, env);
		const replay = await ownerRequest(page).post(`${origin}/video/queue`, {
			headers: { origin },
			data: queued.request().postDataJSON(),
		});
		expect(await replay.json()).toEqual({ jobId });
		await page.goto(`${origin}/gallery/${jobId}`);
		await expect(await loadSavedVideo(page)).toBeVisible();
		const download = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).click();
		expect(await readFile(await (await download).path())).toEqual(bytes);
		expect(fixture.requests).toHaveLength(count);
		expect(await page.content()).not.toMatch(privateData);
		expect(sourceReads).toEqual([]);
		expect(fixture.requests.filter(({ path }) => path.startsWith("/media/"))).toEqual([
			{ path: "/media/video", method: "GET", key: null },
		]);
		expect(
			fixture.requests.filter(
				({ method, path }) => method === "POST" && path !== "/dns/93.184.216.34",
			),
		).toEqual([
			{ path: "/toapis/video-submit", method: "POST", key: providerFixtureKeys.restricted },
		]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
}
