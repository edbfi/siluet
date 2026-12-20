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

const model = "happywan";
const key = providerFixtureKeys.restricted;
const first = "https://first.example.com/start.png?sig=private-first%2B#opening";
const last = "https://last.example.com/end.jpg?sig=private-last#closing";
const audioLink = "http://audio.example.com/take.mp3?sig=private-audio#cue";
const privateData =
	/private-audio|audio\.example|take\.mp3|start\.png|end\.jpg|private-first|private-last|secret-result|provider-echo|first\.example|last\.example/;

function clipProvider(file: string, listed = model) {
	const bodies: unknown[] = [];
	let offline = false;
	const task = { object: "generation.task", model, id: "happywan_clip" };
	const fixture = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: listed }] });
		if (
			path === "/toapis/video-submit" &&
			request.headers.get("content-type") === "application/json"
		) {
			const body = await request.json();
			bodies.push(body);
			return Response.json({ ...task, status: "queued" });
		}
		if (path === `/toapis/video-status/${task.id}`)
			return Response.json({
				...task,
				status: "completed",
				progress: 100,
				prompt: "provider-echo",
				billing: { status: "settled", credits: "5", cost_usd: "0.025" },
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
		listStandard: () => {
			listed = model;
		},
		goOffline: () => {
			offline = true;
		},
	};
}

for (const [operation, ratio, mode, frames, imageCount] of [
	["text-to-video", "16:9", "Text to video", []],
	["first-frame-to-video", "1:1", "Animate a still", [first]],
	["first-and-last-frame-to-video", "9:16", "First and last frame", [first, last]],
	["multimodal-reference-to-video", "16:9", "Guide with images and optional audio", [], 2],
	["multimodal-reference-to-video", "1:1", "Guide with images and optional audio", [], 50],
] as const) {
	test(`HappyWan Standard saves 45 s ${operation} at ${ratio} and reopens offline`, async ({
		page,
		browserName,
	}) => {
		test.setTimeout(90_000);
		const scratch = await createOwnerDirectory("siluet-happywan-");
		const directory = join(scratch, "studio");
		const file = join(scratch, "clip.mp4");
		const provider = clipProvider(file, imageCount === 2 ? "happywan-prime" : model);
		const env = { ...provider.env, XDG_CACHE_HOME: join(scratch, "cache") };
		const external: string[] = [];
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			await mkdir(directory, { mode: 0o700 });
			const shape = happyWanClips[ratio];
			const { bytes, sha256 } = await writeTextFrameClip(file, shape, { interleave: true });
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
			await page.getByRole("radio", { name: mode, exact: true }).check();
			const references: string[] = imageCount
				? Array.from({ length: imageCount }, (_, i) => (i === 1 ? last : first))
				: [];
			const referenceAudio = imageCount === 50 ? audioLink : undefined;
			if (imageCount) {
				const group = page.getByRole("group", { name: "Reference images" });
				await expect(group.locator('input[type="file"]')).toHaveCount(0);
				const add = group.getByRole("button", { name: "Add a reference image" });
				for (const [i, url] of references.entries()) {
					if (i) await add.press("Enter");
					await group
						.getByRole("textbox", {
							name: `Reference image ${i + 1} · prompt name Image ${i + 1}`,
							exact: true,
						})
						.fill(url);
				}
				await group
					.getByRole("button", { name: "Move up reference image 2", exact: true })
					.press("Enter");
				[references[0], references[1]] = [references[1], references[0]];
				const sound = page.getByRole("textbox", {
					name: /Reference audio 1 · prompt name Audio 1/,
				});
				if (referenceAudio) {
					await expect(add).toHaveCount(0);
					await sound.fill(first);
					await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
					await sound.fill(referenceAudio);
				}
			}
			const prompt =
				frames.length === 1 || imageCount === 2
					? ""
					: referenceAudio
						? "Image 2 follows Audio 1."
						: "A paper boat sails through the reeds.";
			if (prompt)
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(` ${prompt} `);
			if (frames.length) await page.getByRole("textbox", { name: "Starting frame" }).fill(first);
			if (frames.length === 2) await page.getByRole("textbox", { name: "Ending frame" }).fill(last);
			await page.getByLabel("Ratio", { exact: true }).selectOption(ratio);
			const duration = page.getByLabel("Duration (seconds)", { exact: true });
			await expect(duration).toHaveValue("5");
			await duration.selectOption({ label: "Smart" });

			const panel = page.getByRole("region", { name: "Review", exact: true });
			const smart = panel.getByText(
				/Smart duration.*ToAPIs chooses.*reserves credits.*45 seconds.*actual duration/,
			);
			const inspect = page.waitForResponse("**/video/review");
			await page.getByRole("button", { name: "Review request" }).click();
			let review = await inspect;
			if (imageCount === 2) {
				const blocked = await review.json();
				expect(blocked).not.toHaveProperty("token");
				expect(blocked).not.toHaveProperty("batch");
				expect(blocked.preview.reference_images[0]).toBe("[Reference image 1 URL hidden]");
				await expect(page.locator("#video-access")).toContainText("did not list happywan ");
				await expect(page.getByRole("button", { name: "Queue 1 request" })).toHaveCount(0);
				await expect(smart).toBeVisible();
				await expect(panel.getByRole("checkbox")).toHaveCount(0);
				provider.listStandard();
				const renewed = page.waitForResponse("**/video/review");
				await page.getByRole("button", { name: "Check again: ToAPIs model access" }).click();
				review = await renewed;
			}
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
					options: { duration: -1, resolution: "1080p", ratio, audio: true, watermark: false },
					...(frames.length && { frames }),
					...(imageCount && { references, ...(referenceAudio && { referenceAudio }) }),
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
			await expect(panel).toContainText(
				`HappyWan Standard is the ToAPIs representative for ${operation}`,
			);
			await expect(panel).toContainText("45-second limit allows one extra second for rounding");
			await expect(smart).toBeVisible();
			await expect(panel).toContainText("lost or unexpected reply");
			await expect(panel).toContainText("no documented lookup");
			await expect(panel).toContainText("never sends the request again");
			await expect(panel).toContainText("If it returns more than one, Siluet saves none.");
			if (frames.length) {
				await expect(panel.getByRole("list", { name: "Frames" }).getByRole("listitem")).toHaveText(
					labels,
				);
				await expect(panel).toContainText("may crop or pad");
			}
			if (imageCount) {
				await expect(panel.getByText(new RegExp(`${imageCount} reference images`))).toBeVisible();
				await expect(panel).toContainText("ToAPIs lists");
				await expect(panel).toContainText(
					ratio === "1:1" ? "1,440 × 1,440 pixels" : "1,920 × 1,080 pixels",
				);
				await expect(panel).not.toContainText("starting frame");
				await expect(
					panel.getByText(/Input video is 0 seconds.*Reference audio pricing/),
				).toBeVisible();
				await expect(panel).toContainText("240–8,000 px per side");
				await expect(panel).toContainText("WAV or MP3 up to 15 MB, 2–45 seconds");
				if (!referenceAudio) await expect(panel).toContainText("0 audio references");
				await expect(
					panel
						.getByRole("list", { name: "Reference images and optional audio" })
						.getByRole("listitem"),
				).toHaveText([
					...references.map((url, i) => `Reference image ${i + 1} · ${new URL(url).hostname}`),
					...(referenceAudio ? ["Reference audio 1 · audio.example.com"] : []),
				]);
				expect(JSON.stringify(reply)).not.toMatch(/private-audio|take.mp3/);
				expect(reply.preview.reference_images.at(-1)).toBe(
					`[Reference image ${imageCount} URL hidden]`,
				);
				if (referenceAudio) {
					await expect(panel).toContainText("1 audio reference");
					expect(reply.preview.audio_with_roles).toEqual([
						{ role: "reference_audio", url: "[Reference audio 1 URL hidden]" },
					]);
				}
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
			if (operation === "text-to-video" || imageCount) {
				const refuse = async (action: "review" | "queue", data: unknown) => {
					const refused = await ownerRequest(page).post(`${origin}/video/${action}`, {
						headers: { origin },
						data,
					});
					expect(refused.status()).toBe(400);
					expect(await refused.json()).toEqual({ error: "invalid" });
				};
				for (const missing of [{ acceptUnknown: false }, { acceptTerms: false }])
					await refuse("queue", { ...accepted, ...missing });
				// Before admission only omission selects the single-video contract.
				if (operation === "text-to-video") {
					for (const return_last_frame of [true, false]) {
						const draft = {
							...input.draft,
							options: { ...input.draft.options, return_last_frame },
						};
						await refuse("review", { ...input, draft });
					}
				}
			}
			expect(provider.bodies).toEqual([]);
			const queuing = page.waitForResponse("**/video/queue");
			await queue.click();
			const queued = await queuing;
			expect(queued.ok()).toBe(true);
			expect(queued.request().postDataJSON()).toEqual(accepted);
			const { jobId } = await queued.json();
			expect(jobId[14]).toBe("7");
			await viewQueuedJob(page, jobId);
			const job = page.locator(`#job-${jobId}`);
			await expect(job.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
				"href",
				`/gallery/${jobId}`,
				{ timeout: 30_000 },
			);
			await expect(job).toContainText("5 ToAPIs credits");
			if (imageCount)
				await expect(job).toContainText(
					`Reference image ${imageCount}${referenceAudio ? " · Reference audio 1" : ""}`,
				);
			expect(provider.bodies).toEqual([
				{
					model,
					duration: -1,
					resolution: "1080p",
					ratio,
					reference_task_type: imageCount ? "reference" : "auto",
					...(imageCount && { reference_images: references }),
					...(referenceAudio && {
						audio_with_roles: [{ url: referenceAudio, role: "reference_audio" }],
					}),
					audio: true,
					watermark: false,
					output_format: "mp4",
					return_last_frame: false,
					disable_nsfw: false,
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
			server = await startStudio(directory, port, false, env);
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
