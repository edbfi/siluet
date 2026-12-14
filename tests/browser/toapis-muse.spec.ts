import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo, playAfterSeek, seekThenPlay } from "./saved-video-playback";
import { test } from "./studio-test";
import { expectVideoOutput } from "./video-output";

const model = "muse-video";
const key = providerFixtureKeys.restricted;
const prompt = "A sailboat crosses the harbour at dawn.";
const first = "https://boat.example.org/hull.png?sig=private-boat%2B#bow";
const second = "https://sky.example.org/dawn.jpg?sig=private-sky%2F+blue#cloud";
const privateData = /hull\.png|dawn\.jpg|private-boat|private-sky|#bow|#cloud/;
const privateHosts = /boat\.example|sky\.example|private-result/;

function museProvider(bytes: Buffer) {
	const bodies: unknown[] = [];
	const task = { object: "generation.task", model, id: "muse_clip", client_business_id: "" };
	let offline = false;
	const fixture = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (path === "/toapis/video-submit") {
			const body = await request.json();
			bodies.push(body);
			task.client_business_id = body.client_business_id;
			return Response.json({ ...task, status: "queued" });
		}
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
		bodies,
		goOffline: () => {
			offline = true;
		},
	};
}

async function reviewRequest(page: Page, references?: string[]) {
	const reviewing = page.waitForResponse("**/video/review");
	await page.getByRole("button", { name: "Review request" }).click();
	const reviewed = await reviewing;
	expect(reviewed.ok()).toBe(true);
	expect(await reviewed.text()).not.toMatch(privateData);
	const input = reviewed.request().postDataJSON();
	const reply = await reviewed.json();
	const operation = references ? "image-reference-to-video" : "text-to-video";
	expect(input).toEqual({
		batch: {
			composer: expect.stringMatching(/^[a-f0-9-]{36}$/),
			revision: expect.any(Number),
			attachments: [],
		},
		operationKey: { provider: "toapis", model, route: "POST /v1/videos/generations", operation },
		draft: {
			model,
			operation,
			prompt: ` ${prompt} `,
			options: references
				? { duration: 2, aspect_ratio: "3:2" }
				: { duration: 10, aspect_ratio: "16:9" },
			...(references && { references }),
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	expect(reply.batch).toEqual({
		position: 1,
		status: [],
		terms: {
			batch: expect.stringMatching(/^[a-f0-9-]{36}$/),
			revision: input.batch.revision,
			requiresUploadConsent: false,
			slots: [],
		},
	});
	const accepted = {
		...input,
		batch: { ...input.batch, terms: reply.batch.terms, acceptUploadCost: false },
		token: reply.token,
		acceptUnknown: true,
	};
	const panel = page.getByRole("region", { name: "Review", exact: true });
	await expect(panel).toContainText("ToAPIs does not document disable_nsfw");
	await expect(panel).toContainText(references ? "Standard Seedance 2 Mini" : "Seedance 2.5");
	await expect(panel).toContainText("Muse Video was not tested individually against ToAPIs");
	await expect(panel).toContainText("2026-12-13");
	await expect(panel).toContainText("bf1cf11");
	await expect(panel).toContainText("metadata.nsfw_check");
	await expect(panel).toContainText("metadata.language");
	if (references) await expect(panel).toContainText("720p · 3:2 · 3 reference images.");
	else await expectVideoOutput(panel, "720p · 16:9");
	await expect(panel).not.toContainText(/Siluet expects|exact pixel sizes|\d+ × \d+/);
	await expect(panel).toContainText("64 MiB, 1,920 px per edge and 2,073,600 total pixels");
	await expect(panel).toContainText("Gallery saves complete H.264/AAC MP4 files up to 10 seconds");
	const consent = panel.getByRole("checkbox", { name: "I accept the unknown total charge." });
	const queue = panel.getByRole("button", { name: "Queue 1 request" });
	await expect(consent).not.toBeChecked();
	await expect(queue).toBeDisabled();
	await consent.check();
	await expect(queue).toBeEnabled();
	await panel.getByText("Outgoing request", { exact: true }).click();
	const preview = panel.locator("pre");
	await expect(preview).toBeVisible();
	return { panel, queue, accepted, body: JSON.parse((await preview.textContent()) ?? "") };
}

test("Muse Video reviews text, then saves one ordered reference request and reopens it offline", async ({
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
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption(`toapis:${model}`);
		const duration = page.getByLabel("Duration (seconds)", { exact: true });
		const ratio = (name: string) => page.getByRole("radio", { name, exact: true });
		const fields = { model, prompt, resolution: "720p", n: 1, disable_nsfw: false };
		const correlation = "[Siluet assigns a correlation ID at Queue]";

		const textRequest =
			await test.step("Text starts at 10 seconds and 16:9 with no reference slots", async () => {
				await page.getByRole("radio", { name: "Text to video", exact: true }).check();
				await expect(page.getByRole("group", { name: "Reference images" })).toHaveCount(0);
				await expect(duration).toHaveValue("10");
				await expect(ratio("16:9")).toBeChecked();
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(` ${prompt} `);
				const text = await reviewRequest(page);
				expect(text.body).toEqual({
					...fields,
					duration: 10,
					aspect_ratio: "16:9",
					client_business_id: correlation,
				});
				return text.accepted;
			});

		await page.getByRole("radio", { name: "Guide with reference images" }).check();
		await expect(page.getByRole("button", { name: "Queue 1 request" })).toHaveCount(0);
		await ratio("21:9").check();
		await expect(duration.locator('option[value="2"]')).toBeDisabled();
		await ratio("3:2").check();
		await duration.selectOption("2");
		for (const name of ["5:4", "4:5", "21:9"]) await expect(ratio(name)).toBeDisabled();
		await expect(duration).toHaveValue("2");
		const references = page.getByRole("group", { name: "Reference images" });
		await expect(references.locator('input[type="file"]')).toHaveCount(0);
		for (const [index, url] of [second, first, first].entries()) {
			if (index) await references.getByRole("button", { name: "Add a reference image" }).click();
			await references.getByRole("textbox", { name: `Reference image ${index + 1}` }).fill(url);
		}
		await references.getByRole("button", { name: "Move up reference image 2" }).click();
		const { panel, queue, body, accepted } = await reviewRequest(page, [first, second, first]);
		await expect(
			panel.getByRole("list", { name: "Reference images" }).getByRole("listitem"),
		).toHaveText([
			"Reference image 1 · boat.example.org",
			"Reference image 2 · sky.example.org",
			"Reference image 3 · boat.example.org",
		]);
		await expect(panel).toContainText("combined 11 MiB limit");
		await expect(panel).toContainText("whether it uses that order or accepts repeated links");
		await expect(panel).not.toContainText(privateData);
		const request = { ...fields, duration: 2, aspect_ratio: "3:2" };
		expect(body).toEqual({
			...request,
			image_urls: [
				"[Reference image 1 URL hidden]",
				"[Reference image 2 URL hidden]",
				"[Reference image 3 URL hidden]",
			],
			client_business_id: correlation,
		});
		const submit = (data: typeof accepted) =>
			ownerRequest(page).post(`${origin}/video/queue`, { headers: { origin }, data });
		expect(accepted.batch.composer).toBe(textRequest.batch.composer);
		expect(accepted.batch.revision).toBeGreaterThan(textRequest.batch.revision);
		expect((await submit(textRequest)).status()).toBe(409);
		const modified = { ...accepted.draft, references: [second, first, first] };
		expect((await submit({ ...accepted, draft: modified })).status()).toBe(400);
		expect((await submit({ ...accepted, acceptUnknown: false })).status()).toBe(400);
		expect(provider.bodies).toEqual([]);
		const queuing = page.waitForResponse("**/video/queue");
		await queue.click();
		const queued = await queuing;
		expect(queued.ok()).toBe(true);
		expect(queued.request().postDataJSON()).toEqual(accepted);
		const { jobId } = await queued.json();
		await viewQueuedJob(page, jobId);
		const job = page.locator(`#job-${jobId}`);
		const gallery = `/gallery/${jobId}`;
		await expect(job.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
			"href",
			gallery,
			{ timeout: 30_000 },
		);
		await expect(job).toContainText("Reference image 1 · Reference image 2 · Reference image 3");
		expect(provider.bodies).toEqual([
			{
				...request,
				image_urls: [first, second, first],
				client_business_id: expect.stringMatching(/^siluet-[a-f0-9-]{36}$/),
			},
		]);
		expect(await page.content()).not.toMatch(privateHosts);
		await server.stop();
		expect(server.diagnostics()).not.toMatch(privateHosts);
		server = undefined;

		const outbound = provider.requests.length;
		provider.goOffline();
		server = await startStudio(directory, port, false, env);
		await page.goto(origin + gallery);
		ownerRequest(page).reset();
		const replay = await submit(accepted);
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
			{ path: "/toapis/video-submit", method: "POST", key },
			{ path: "/toapis/video-status/muse_clip", method: "GET", key },
			{ path: "/media/video", method: "GET", key: null },
		]);
	} finally {
		await server?.stop();
		await provider.stop();
		await rm(scratch, { recursive: true, force: true });
	}
});
