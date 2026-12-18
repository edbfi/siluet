import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { installMuseTask } from "./muse-fixture";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { loadSavedVideo, playAfterSeek, seekThenPlay } from "./saved-video-playback";
import { test } from "./studio-test";

const model = "muse-video";
const key = providerFixtureKeys.restricted;
const privateHosts = /one\.example|two\.example|private-result/;

function museProvider(bytes: Buffer) {
	const task = { object: "generation.task", model, id: "muse_clip" };
	let offline = false;
	const fixture = startProviderFixtures(async (_request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/toapis/video-models")
			return Response.json({
				success: true,
				object: "list",
				data: [{ id: model }, { id: "muse-video-2" }],
			});
		if (path === `/toapis/video-status/${task.id}`)
			return Response.json({
				...task,
				status: "completed",
				progress: 100,
				result: {
					type: "video",
					data: [{ url: "https://93.184.216.34/result/video?key=private-result", format: "mp4" }],
				},
			});
		if (path === "/media/video") return new Response(new Uint8Array(bytes));
		return null;
	});
	return {
		...fixture,
		goOffline: () => {
			offline = true;
		},
	};
}

test("ToAPIs holds both Muse Video IDs and saves a prior reference task once", async ({
	browserName,
	page,
}) => {
	test.setTimeout(60_000);
	const scratch = await createOwnerDirectory("siluet-muse-");
	const directory = join(scratch, "studio");
	const bytes = h264Aac();
	const provider = museProvider(bytes);
	const env = { ...provider.env, XDG_CACHE_HOME: join(scratch, "cache") };
	const external: string[] = [];
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		await mkdir(directory, { mode: 0o700 });
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await page.route("**/*", (route) => {
			const url = route.request().url();
			if (new URL(url).origin === origin) return route.continue();
			external.push(url);
			return route.abort();
		});
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", key);
		await page.goto(`${origin}/settings/providers/toapis/models`);
		const checking = page.waitForResponse("**/providers/inventory");
		await page.getByRole("button", { name: "Check again: video models" }).click();
		expect((await checking).ok()).toBe(true);

		const picker = page.getByLabel("Video model and provider");
		for (const id of [model, "muse-video-2"]) {
			await page.goto(`${origin}/video?model=toapis:${id}`);
			await expect(picker).toBeVisible();
			await expect(picker.locator(`option[value="toapis:${id}"]`)).toHaveCount(0);
		}
		await server.stop();
		server = undefined;
		const prior = await installMuseTask(directory, "image-reference-to-video", "muse_clip");
		const jobId = prior.id;
		server = await startStudio(directory, port, false, env);
		await page.goto(`${origin}/jobs/${jobId}`);
		ownerRequest(page).reset();
		const submit = (data: typeof prior.click) =>
			ownerRequest(page).post(`${origin}/video/queue`, { headers: { origin }, data });
		expect(
			(
				await ownerRequest(page).post(`${origin}/video/review`, {
					headers: { origin },
					data: prior.request,
				})
			).status(),
		).toBe(400);
		expect((await submit(prior.unused)).status()).toBe(409);
		expect((await submit({ ...prior.click, acceptUnknown: false })).status()).toBe(400);
		const job = page.locator(`#job-${jobId}`);
		const gallery = `/gallery/${jobId}`;
		await expect(job.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
			"href",
			gallery,
			{ timeout: 30_000 },
		);
		await expect(job).toContainText("Reference image 1 · Reference image 2 · Reference image 3");
		expect(await page.content()).not.toMatch(privateHosts);
		await server.stop();
		expect(server.diagnostics()).not.toMatch(privateHosts);
		server = undefined;

		const outbound = provider.requests.length;
		provider.goOffline();
		server = await startStudio(directory, port, false, env);
		await page.goto(origin + gallery);
		ownerRequest(page).reset();
		const replay = await submit(prior.click);
		expect(replay.status()).toBe(200);
		expect(await replay.json()).toEqual({ jobId });
		const video = await loadSavedVideo(page);
		await expect(video).toBeVisible();
		expect(await page.content()).not.toMatch(privateHosts);
		if (browserName === "webkit") {
			// WebKit does not seek the native player with ArrowRight. Require a decoded
			// frame after a paused midpoint seek, as in the HappyWan and C2 journeys.
			await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration)).toBe(2);
			await playAfterSeek(video, 1);
		} else await seekThenPlay(page, video);
		const downloading = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).click();
		expect(await readFile(await (await downloading).path())).toEqual(bytes);
		expect(provider.requests).toHaveLength(outbound);
		expect(external).toEqual([]);
		expect(
			provider.requests.filter(
				({ path }) => !["/toapis/models", "/toapis/video-models"].includes(path),
			),
		).toEqual([
			{ path: "/toapis/video-status/muse_clip", method: "GET", key },
			{ path: "/media/video", method: "GET", key: null },
		]);
	} finally {
		await server?.stop();
		await provider.stop();
		await rm(scratch, { recursive: true, force: true });
	}
});
