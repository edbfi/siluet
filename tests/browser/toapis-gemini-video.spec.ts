import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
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

async function samplingJourney(
	page: Page,
	check: typeof flash,
	duration: number,
	resolution: string,
) {
	test.setTimeout(80000);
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
		const prompt = "Clouds move across the moon.";
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		const temperature = page.getByLabel("Temperature (optional)");
		const topP = page.getByLabel("Top P (optional)");
		const review = page.getByRole("button", { name: "Review request" });
		const panel = page.getByRole("region", { name: "Review", exact: true });
		await expect(temperature).toHaveValue("");
		await expect(topP).toHaveValue("");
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
		const consent = panel.getByRole("checkbox");
		await consent.check();
		await temperature.clear();
		await expect(consent).not.toBeVisible();
		await topP.fill(" 0.6789 ");
		await expect(topP).toHaveValue(" 0.6789 ");
		await temperature.fill("1.2345");
		const reviewing = page.waitForResponse("**/video/review");
		await review.click();
		const reply = await (await reviewing).json();
		const body = {
			model,
			prompt,
			duration,
			aspect_ratio: "16:9",
			resolution,
			disable_nsfw: false,
			metadata: { temperature: 1.2345, topP: 0.6789 },
		};
		expect(reply.preview).toEqual(body);
		await expect(panel.locator("pre")).not.toBeVisible();
		for (const text of [
			"Temperature 1.2345.",
			"Top P 0.6789.",
			"MiniMax-Hailuo-02",
			"2026-12-09",
			"without media or a task override",
			"infers the mode from the prompt and any input media",
			"omits the previous interaction ID",
			model,
			"happyhorse-1.1",
			"no lookup",
			"disable_nsfw: false",
		])
			await expect(panel).toContainText(text);
		await expect(consent).not.toBeChecked();
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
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
		const count = fixture.requests.length;
		await server.stop();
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
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cache, { recursive: true, force: true });
	}
}
