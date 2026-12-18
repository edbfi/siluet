import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { m1Clip } from "../fixtures/video/m1-mp4";
import { m2Clip, trimmedLowRateClip } from "../fixtures/video/m2-mp4";
import { retimeClip } from "../fixtures/video/mp4-boxes";
import { fileIdentity, writeTextFrameClip } from "../fixtures/video/text-frame-mp4";
import { startStudio } from "./built-studio";
import { listFlash } from "./flash-mp4";
import { claimOwner, connectProvider } from "./owner-session";
import { checkViewerFit, playAfterSeek, seekThenPlay } from "./saved-video-playback";
import { test } from "./studio-test";

const build = process.env.SILUET_EXTENSION_BUILD;
test.skip(!build, "M8a requires the guarded offline extension build.");

const prompt = "Continue the sunrise over the harbour.";
const hosted = "https://files.example.org/private-upload.mp4?sig=private-receipt%2F";
const privateData =
	/private-take|private-upload|private-receipt|secret-result|fixture-toapis-restricted-secret/;

function extensionFixture(model: string, result: Buffer | Bun.BunFile) {
	const bodies: unknown[] = [];
	const uploads: File[] = [];
	const provider = seedanceProvider(
		result,
		async (request) => {
			const body = await request.json();
			bodies.push(body);
			return body.client_business_id;
		},
		model,
	);
	const fixture = startProviderFixtures(async (request, path) => {
		if (path !== "/toapis/video-upload") return provider(request, path);
		const file = (await request.formData()).get("file");
		if (!(file instanceof File)) return new Response(null, { status: 400 });
		uploads.push(file);
		return Response.json({
			success: true,
			data: { id: "private-receipt", url: hosted, mime_type: file.type, size: file.size },
		});
	});
	return { ...fixture, bodies, uploads };
}

// Install before Studio wraps fetch. Let the server finish sending within its idle
// timeout, then hold the download's 64 MiB reservation until playback has advanced.
function holdDownload() {
	const tab: Window = window;
	const send = tab.fetch.bind(tab);
	let held = false;
	tab.fetch = async (input, init) => {
		const response = await send(input, init);
		if (
			held ||
			response.status !== 200 ||
			!response.body ||
			new URL(response.url).pathname !== `${location.pathname}/media`
		)
			return response;
		held = true;
		const body = response.body.pipeThrough(
			new TransformStream({
				flush() {
					document.documentElement.dataset.download = "held";
					return new Promise<void>((done) =>
						window.addEventListener("release-download", () => done(), { once: true }),
					);
				},
			}),
		);
		return new Response(body, { headers: response.headers });
	};
}

const maxPlayback = process.env.SILUET_EXTENSION_MAX_PLAYBACK === "1";
for (const [model, width] of [
	["seedance-2-5", 1100],
	["seedance-2-5", 320],
	["seedance-2-5-flash", 320],
] as const) {
	const flash = model === "seedance-2-5-flash";
	if (maxPlayback && !flash && width === 320) continue;
	const playback = maxPlayback ? " with maximum D6 playback" : "";
	test(`M8a ${model} keyboard extension at ${width}px saves and reopens offline${playback}`, async ({
		browserName,
		page,
	}) => {
		test.setTimeout(120_000);
		const narrow = width === 320;
		// The desktop clip plays for two seconds but its full AAC timeline counts.
		const counted = narrow ? 4 : 15;
		const minimum = counted + 1;
		const duration = narrow ? 6 : 16;
		const resolution = narrow ? "480p" : "720p";
		const root = await createOwnerDirectory();
		const path = join(root, "result.mp4");
		const result = maxPlayback ? Bun.file(path) : retimeClip(m1Clip(), duration, 4);
		const fixture = extensionFixture(model, result);
		const env = { ...fixture.env, XDG_CACHE_HOME: join(root, "pricing") };
		const start = (port: string) => startStudio(join(root, "studio"), port, false, env, build);
		const external: string[] = [];
		const release = Promise.withResolvers<void>();
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			const size = flash ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
			if (maxPlayback) {
				const clip = await writeTextFrameClip(
					path,
					{ ...size, seconds: 31, fps: 60 },
					{ frameLength: flash ? 1024 : 960, interleave: true },
				);
				expect(clip).toMatchObject({
					bytes: 64 * 1024 * 1024,
					moovBytes: 4 * 1024 * 1024,
					videoSamples: 1860,
					audioSamples: flash ? 1471 : 1567,
				});
			}
			server = await start("0");
			const { origin, port } = server.origin;
			await page.route(
				(url) => url.origin !== origin,
				(route) => {
					external.push(route.request().url());
					return route.abort();
				},
			);
			await claimOwner(page, server, crypto.randomUUID());
			if (narrow) await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
			else await listFlash(page, origin);
			let preflight = fixture.requests.length;
			await page.setViewportSize({ width, height: 800 });
			await page.goto(`${origin}/video?model=toapis:${model}`);
			const extend = page.getByRole("radio", { name: "Extend video" });
			await extend.press("Space");
			await expect(extend).toBeChecked();
			await page.keyboard.press("Tab");
			await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toBeFocused();
			await page.keyboard.type(`  ${prompt}  `);
			const attach = page.getByLabel("Attach MP4", { exact: true });
			// WebKit on macOS may skip file inputs on Tab.
			if (browserName === "webkit") await attach.focus();
			else await page.keyboard.press("Tab");
			await expect(attach).toBeFocused();
			await expect(page.getByRole("textbox", { name: "Source clip" })).toHaveCount(0);
			const choose = (buffer: Buffer) =>
				attach.setInputFiles({
					name: "private-take.mp4",
					mimeType: "video/mp4",
					buffer,
				});
			const panel = page.getByRole("region", { name: "Review", exact: true });
			const review = panel.getByRole("button", { name: "Review request" });
			let reviewing: ReturnType<typeof page.waitForResponse> | undefined;
			const recoverAccess = async () => {
				const checking = page.waitForResponse("**/video/file-review");
				await review.press("Enter");
				const missing = await checking;
				expect(missing.status()).toBe(409);
				expect(await missing.json()).toMatchObject({ error: "access", access: { queues: false } });
				await expect(panel.locator("#video-access")).toHaveText("Check ToAPIs model access.");
				await expect(panel.getByRole("checkbox")).toHaveCount(0);
				await expect(panel.getByRole("button", { name: /Queue/ })).toHaveCount(0);
				expect(fixture.requests).toHaveLength(preflight);
				const recovered = page.waitForResponse("**/video/file-review");
				await panel
					.getByRole("button", { name: "Check again: ToAPIs model access" })
					.press("Enter");
				await recovered;
				expect(fixture.requests.slice(preflight).map(({ path }) => path)).toEqual([
					"/toapis/video-models",
				]);
				preflight = fixture.requests.length;
				return recovered;
			};
			const wait = panel.getByRole("button", { name: "Review when ready" });
			const holdPreparation = () =>
				page.route("**/video/files/*/video", async (route) => {
					if (route.request().method() === "POST") await release.promise;
					await route.continue();
				});
			if (!narrow) await holdPreparation();
			await choose(narrow ? m2Clip() : trimmedLowRateClip());
			if (!narrow) {
				await expect(review).toBeEnabled();
				const provisional = page.waitForResponse("**/video/file-review");
				await review.press("Enter");
				const first = await provisional;
				expect(first.status(), await first.text()).toBe(200);
				expect(await first.json()).toMatchObject({
					provisional: true,
					files: [],
					token: expect.any(String),
					unresolved: expect.arrayContaining(["video properties"]),
				});
				await expect(panel.getByRole("checkbox")).toHaveCount(0);
				await expect(panel.getByRole("button", { name: /Queue/ })).toHaveCount(0);
				await expect(wait).toBeVisible();
				await wait.press("Enter");
				await panel.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
				await expect(panel).toContainText("Review cancelled.");
				await wait.press("Enter");
				await expect(panel).toContainText("Preparing files · will open Review when ready");
				expect(fixture.requests).toHaveLength(preflight);
				reviewing = page.waitForResponse("**/video/file-review");
				release.resolve();
			}
			const total = page.getByRole("combobox", { name: "Total output length (seconds)" });
			await expect(total).toHaveValue(String(minimum));
			await expect(total.locator("option")).toHaveText(
				Array.from({ length: 31 - minimum }, (_, i) => String(minimum + i)),
			);
			// Native WebKit selects can open a menu on macOS instead of stepping.
			const direct = narrow && browserName === "webkit";
			if (direct) await total.selectOption(String(duration));
			else if (narrow) await total.press("ArrowDown");
			await expect(total).toHaveValue(String(duration));
			if (narrow && model === "seedance-2-5") {
				const remove = page.getByRole("button", { name: "Remove the source clip file" });
				await remove.press("Enter");
				await holdPreparation();
				await choose(trimmedLowRateClip());
				expect((await recoverAccess()).status()).toBe(200);
				await expect(wait).toBeVisible();
				release.resolve();
				await expect(total).toBeEnabled();
				await expect(total).toHaveValue("");
				await expect(wait).toHaveCount(0);

				await expect(review).toBeDisabled();
				await total.press("End");
				await expect(total).toHaveValue("30");
				await expect(review).toBeEnabled();
				await remove.press("Enter");
				await choose(m2Clip());
				await expect(total).toHaveValue("30");
				await total.press("Home");
				await total.press("ArrowDown");
				await expect(total).toHaveValue(String(duration));
			}
			const tier = page.getByRole("combobox", { name: "Resolution" });
			await expect(tier.locator("option")).toHaveText(["480p", "720p"]);
			await expect(tier).toHaveValue("720p");
			if (direct) await tier.selectOption(resolution);
			else if (narrow) await tier.press("ArrowUp");
			await expect(tier).toHaveValue(resolution);
			await page.getByText("Advanced options", { exact: true }).press("Enter");
			const audio = page.getByRole("checkbox", { name: "Generate audio" });
			const watermark = page.getByRole("checkbox", { name: "Watermark" });
			const seed = page.getByLabel("Seed (optional)");
			await expect(audio).toBeChecked();
			await expect(watermark).not.toBeChecked();
			await expect(seed).toHaveValue("");
			if (narrow) {
				await audio.press("Space");
				await watermark.press("Space");

				await seed.fill("1.0000000000000001");
				await expect(page.getByText("Invalid seed.", { exact: false })).toBeVisible();
				await expect(review).toBeDisabled();
				await seed.fill("");
				await expect(review).toBeEnabled();
				await seed.press("0");
				if (model === "seedance-2-5-flash") reviewing = recoverAccess();
				else {
					reviewing = page.waitForResponse("**/video/file-review");
					await review.press("Enter");
				}
			}
			if (!reviewing) throw new Error("Missing extension Review.");
			const response = await reviewing;
			expect(response.status(), await response.text()).toBe(200);
			expect(await response.text()).not.toMatch(privateData);
			const terms = await response.json();
			await expect(panel).toContainText(
				`Counted source ${counted} s. Minimum total ${minimum} s. Selected total ${duration} s. ${resolution} · Adaptive.`,
			);
			await expect(panel).toContainText("The total output length includes the source.");
			await expect(panel).toContainText("BytePlus");
			await expect(panel).toContainText("Siluet blocks results on the upload host");
			await expect(panel).toContainText("1 potentially billable video extension");
			await expect(panel).not.toContainText("per million total tokens");
			if (flash) await expect(panel).toContainText(/Standard is the reference.*2026-12-15/);
			await panel.getByText("Outgoing request", { exact: true }).press("Enter");
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
				width,
			);
			const queue = panel.getByRole("button", { name: "Queue 1 request" });
			await expect(panel.getByRole("checkbox")).toHaveCount(3);
			for (const name of [
				/unknown cost of the new uploads/,
				/total extension charge is unknown/,
				/Gallery cannot save.*multiple clips/,
			]) {
				const consent = panel.getByRole("checkbox", { name });
				await expect(consent).not.toBeChecked();
				await expect(queue).toBeDisabled();
				await consent.press("Space");
			}
			await expect(queue).toBeEnabled();
			expect(fixture.requests).toHaveLength(preflight);
			const queued = page.waitForResponse("**/video/file-queue");
			await queue.press("Enter");
			const submission = await queued;
			expect(submission.status(), await submission.text()).toBe(200);
			const { jobId } = await submission.json();
			await page.getByRole("link", { name: "View job", exact: true }).press("Enter");
			await expect(page).toHaveURL(`${origin}/jobs/${jobId}`);
			const open = page.getByRole("link", { name: "Open saved video" });
			await expect(open).toBeVisible({ timeout: 25_000 });
			await expect(page.locator("body")).not.toContainText(privateData);
			expect(
				fixture.requests.filter(
					({ method, path }) => method === "POST" && !path.startsWith("/dns/"),
				),
			).toEqual([
				{ path: "/toapis/video-upload", method: "POST", key: providerFixtureKeys.restricted },
				{ path: "/toapis/video-submit", method: "POST", key: providerFixtureKeys.restricted },
			]);
			const [file] = fixture.uploads;
			expect([file.name, file.type]).toEqual(["source.mp4", "video/mp4"]);
			expect(
				createHash("sha256")
					.update(Buffer.from(await file.arrayBuffer()))
					.digest("hex"),
			).toBe(terms.files[0].stage.digest);
			expect(fixture.bodies).toEqual([
				{
					model,
					prompt,
					duration,
					resolution,
					video_operation: "extend",
					aspect_ratio: "adaptive",
					generate_audio: !narrow,
					watermark: narrow,
					...(narrow && { seed: 0 }),
					output_format: "mp4",
					return_last_frame: false,
					disable_nsfw: false,
					video_with_roles: [{ role: "reference_video", url: hosted }],
					client_business_id: `siluet-${jobId}`,
				},
			]);
			await open.press("Enter");
			await expect(page).toHaveURL(/\/gallery\/[a-f0-9-]+$/);
			const gallery = page.url();
			await server.stop();
			expect(server.diagnostics()).not.toMatch(privateData);
			server = undefined;
			await fixture.stop();
			server = await start(port);
			if (maxPlayback) await page.addInitScript(holdDownload);
			await page.goto(gallery);
			const download = page.getByRole("link", { name: "Download video" });
			if (maxPlayback) {
				await download.press("Enter");
				await expect(page.locator("html")).toHaveAttribute("data-download", "held");
			}
			await page.getByRole("button", { name: "Load video", exact: true }).press("Enter");
			const video = page.getByLabel("Saved video playback");
			if (maxPlayback) {
				await expect
					.poll(
						() =>
							video.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight, v.duration]),
						{ timeout: 10_000 },
					)
					.toEqual([size.width, size.height, 31]);
				await checkViewerFit(page, video);
				await playAfterSeek(video, 28);
			} else await seekThenPlay(page, video);
			const downloading = page.waitForEvent("download");
			if (maxPlayback) {
				await expect(download).toHaveAttribute("aria-busy", "true");
				await page.evaluate(() => window.dispatchEvent(new Event("release-download")));
			} else await download.press("Enter");
			const downloaded = await (await downloading).path();
			if (Buffer.isBuffer(result)) expect((await readFile(downloaded)).equals(result)).toBe(true);
			else expect(await fileIdentity(downloaded)).toEqual(await fileIdentity(path));
			expect(external).toEqual([]);
		} finally {
			release.resolve();
			await server?.stop();
			await fixture.stop();
			await rm(root, { recursive: true, force: true });
		}
	});
}
