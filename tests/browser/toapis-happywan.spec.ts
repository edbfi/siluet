import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { happyWanClips } from "../fixtures/video/happywan";
import { fileIdentity, writeTextFrameClip } from "../fixtures/video/text-frame-mp4";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo, playAfterSeek, playsH264 } from "./saved-video-playback";
import { test } from "./studio-test";

const build = process.env.SILUET_TOAPIS_VIDEO_FIXTURE_BUILD;
test.skip(!build, "HappyWan is held. Run the isolated ToAPIs video fixture build.");
const model = "happywan";
const key = providerFixtureKeys.restricted;
const first = "https://first.example.com/start.png?sig=private-first%2B#opening";
const last = "https://last.example.com/end.jpg?sig=private-last#closing";
const privateData =
	/start\.png|end\.jpg|private-first|private-last|secret-result|provider-echo|first\.example|last\.example/;

function clipProvider(file: string) {
	const bodies: unknown[] = [];
	let offline = false;
	const task = { object: "generation.task", model, id: "happywan_clip", client_business_id: "" };
	const fixture = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (
			path === "/toapis/video-submit" &&
			request.headers.get("content-type") === "application/json"
		) {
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
				prompt: "provider-echo",
				result: {
					type: "video",
					data: [{ url: "https://93.184.216.34/result/video?key=secret-result", format: "mp4" }],
				},
			});
		if (path === "/media/video") return new Response(Bun.file(file));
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

for (const [operation, ratio, mode, frames] of [
	["text-to-video", "16:9", "Text to video", []],
	["first-frame-to-video", "1:1", "Animate a still", [first]],
	["first-and-last-frame-to-video", "9:16", "First and last frame", [first, last]],
] as const) {
	test(`HappyWan Standard saves 45 s ${operation} at ${ratio} and reopens offline`, async ({
		page,
		browserName,
	}) => {
		test.setTimeout(90_000);
		const scratch = await createOwnerDirectory("siluet-happywan-");
		const directory = join(scratch, "studio");
		const file = join(scratch, "clip.mp4");
		const provider = clipProvider(file);
		const env = { ...provider.env, XDG_CACHE_HOME: join(scratch, "cache") };
		const external: string[] = [];
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			await mkdir(directory, { mode: 0o700 });
			const shape = happyWanClips[ratio];
			const { bytes, sha256 } = await writeTextFrameClip(file, shape);
			server = await startStudio(directory, "0", false, env, build);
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
			await page.getByRole("radio", { name: mode, exact: true }).check();
			const prompt = frames.length === 1 ? "" : "A paper boat sails through the reeds.";
			if (prompt)
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(` ${prompt} `);
			if (frames.length) await page.getByRole("textbox", { name: "Starting frame" }).fill(first);
			if (frames.length === 2) await page.getByRole("textbox", { name: "Ending frame" }).fill(last);
			await page.getByLabel("Ratio", { exact: true }).selectOption(ratio);
			await page.getByLabel("Duration (seconds)", { exact: true }).selectOption("45");

			const reviewing = page.waitForResponse("**/video/review");
			await page.getByRole("button", { name: "Review request" }).click();
			const review = await reviewing;
			expect(review.ok()).toBe(true);
			const reply = await review.json();
			const input = review.request().postDataJSON();
			expect(input).toEqual({
				batch: {
					composer: expect.stringMatching(/^[a-f0-9-]{36}$/),
					revision: expect.any(Number),
					attachments: [],
				},
				operationKey: {
					provider: "toapis",
					model,
					route: "POST /v1/videos/generations",
					operation,
				},
				draft: {
					model,
					operation,
					prompt: prompt ? ` ${prompt} ` : "",
					options: { duration: 45, resolution: "1080p", ratio, audio: true, watermark: false },
					...(frames.length && { frames }),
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
			expect(reply.blockers).toEqual([]);
			const labels = [
				"Starting frame · first.example.com",
				"Ending frame · last.example.com",
			].slice(0, frames.length);
			expect(reply.frames).toEqual(labels);
			expect(JSON.stringify(reply)).not.toMatch(/start\.png|end\.jpg|private-first|private-last/);
			const panel = page.getByRole("region", { name: "Review", exact: true });
			await expect(panel).toContainText(
				`HappyWan Standard is the ToAPIs representative for ${operation}`,
			);
			await expect(panel).toContainText("45 seconds plus 1 second for rounding");
			await expect(panel).toContainText("lost or unexpected reply");
			await expect(panel).toContainText("If it returns more than one, Siluet saves none.");
			if (frames.length) {
				await expect(panel.getByRole("list", { name: "Frames" }).getByRole("listitem")).toHaveText(
					labels,
				);
				await expect(panel).toContainText("may crop or pad");
			}
			const queue = page.getByRole("button", { name: "Queue 1 request" });
			const risk = panel.getByRole("checkbox", {
				name: /risk of a charge for an unsaved clip.*no uploads and no submission retries/,
			});
			const total = panel.getByRole("checkbox", { name: "I accept the unknown total charge." });
			await expect(risk).not.toBeChecked();
			await expect(total).not.toBeChecked();
			await total.check();
			await expect(queue).toBeDisabled();
			await total.uncheck();
			await risk.check();
			await expect(queue).toBeDisabled();
			await total.check();
			await expect(queue).toBeEnabled();
			const accepted = {
				...input,
				batch: { ...input.batch, terms: reply.batch.terms, acceptUploadCost: false },
				token: reply.token,
				acceptUnknown: true,
				acceptTerms: true,
			};
			if (operation === "text-to-video") {
				for (const missing of [{ acceptUnknown: false }, { acceptTerms: false }]) {
					const refused = await ownerRequest(page).post(`${origin}/video/queue`, {
						headers: { origin },
						data: { ...accepted, ...missing },
					});
					expect(refused.status()).toBe(400);
					expect(await refused.json()).toEqual({ error: "invalid" });
				}
			}
			expect(provider.bodies).toEqual([]);
			const queuing = page.waitForResponse("**/video/queue");
			await queue.click();
			const queued = await queuing;
			expect(queued.ok()).toBe(true);
			expect(queued.request().postDataJSON()).toEqual(accepted);
			const { jobId } = await queued.json();
			await viewQueuedJob(page, jobId);
			const job = page.locator(`#job-${jobId}`);
			await expect(job.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
				"href",
				`/gallery/${jobId}`,
				{ timeout: 30_000 },
			);
			expect(provider.bodies).toEqual([
				{
					model,
					duration: 45,
					resolution: "1080p",
					ratio,
					reference_task_type: "auto",
					audio: true,
					watermark: false,
					output_format: "mp4",
					return_last_frame: false,
					disable_nsfw: false,
					client_business_id: expect.stringMatching(/^siluet-[a-f0-9-]{36}$/),
					...(prompt && { prompt }),
					...(frames.length && {
						image_with_roles: frames.map((url, index) => ({
							url,
							role: index ? "last_frame" : "first_frame",
						})),
					}),
				},
			]);
			expect(await page.content()).not.toMatch(privateData);
			expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
				privateData,
			);
			await server.stop();
			const diagnostics = server.diagnostics();
			server = undefined;
			expect(diagnostics).not.toMatch(privateData);
			for (const name of await readdir(directory)) {
				if (/^(studio|diagnostics)\.db/.test(name))
					expect(await readFile(join(directory, name), "latin1")).not.toMatch(privateData);
			}

			const outbound = provider.requests.length;
			provider.goOffline();
			server = await startStudio(directory, port, false, env, build);
			await page.goto(`${origin}/gallery/${jobId}`);
			expect(await page.content()).not.toMatch(privateData);
			const video = await loadSavedVideo(page);
			await expect(video).toBeVisible();
			if (browserName === "firefox" && !(await playsH264(video))) {
				await expect(
					page.getByText("This browser can't play this video.", { exact: false }),
				).toBeVisible();
			} else {
				await expect
					.poll(() =>
						video.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight, v.duration]),
					)
					.toEqual([shape.width, shape.height, 45]);
				await playAfterSeek(video, 45 / 2);
			}
			const download = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download video", exact: true }).click();
			expect(await fileIdentity(await (await download).path())).toEqual({ bytes, sha256 });
			expect(provider.requests).toHaveLength(outbound);
			expect(external).toEqual([]);
			expect(
				provider.requests.filter(
					({ path }) => !["/toapis/models", "/toapis/video-models"].includes(path),
				),
			).toEqual([
				{ path: "/toapis/video-submit", method: "POST", key },
				{ path: "/toapis/video-status/happywan_clip", method: "GET", key },
				{ path: "/media/video", method: "GET", key: null },
			]);
		} finally {
			await server?.stop();
			await provider.stop();
			await rm(scratch, { recursive: true, force: true });
		}
	});
}
