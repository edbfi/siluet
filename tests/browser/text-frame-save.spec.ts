import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { reportTextFrame, rssUnit } from "../../scripts/gallery/text-frame-measurement";
import { imageJobStore } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { candidateFor, measurementModels } from "../fixtures/video/text-frame-candidate";
import {
	allMaxima,
	type TextFrameScenario,
	textFrameCases,
} from "../fixtures/video/text-frame-cases";
import { fileIdentity, writeTextFrameClip } from "../fixtures/video/text-frame-mp4";
import { startStudio } from "./built-studio";
import { signedInPage } from "./owner-session";
import {
	framesShown,
	loadSavedVideo,
	noteShown,
	playsH264,
	startPlayback,
	watchNote,
} from "./saved-video-playback";
import { test } from "./studio-test";
import { originalVideo } from "./text-frame-original";
import { buildRoot, clipProvider, connectVideo, queueClip, readPeak } from "./text-frame-studio";

test.skip(!process.env.SILUET_G14C_BUILD, "Runs in the dedicated G14c qualification build.");
const fallback = process.env.SILUET_G14C_FALLBACK === "1";
if (fallback)
	test.use({
		launchOptions: {
			firefoxUserPrefs: {
				"media.mp4.enabled": false,
				"media.ffmpeg.enabled": false,
				"media.gmp-gmpopenh264.enabled": false,
			},
		},
	});
const budgeted = measurementModels.flatMap((model) => [allMaxima(model), allMaxima(model, true)]);
const scenarios: TextFrameScenario[] = [
	...textFrameCases.filter(({ model }) => measurementModels.includes(model)),
	...(process.env.SILUET_G14C_SAVE_BUDGET === "1" ? budgeted : []),
];

for (const scenario of scenarios) {
	const { model, ratio, shape, allowance } = scenario;
	const combined = shape.fps === 60;
	test(`${model} ${ratio} ${combined ? "combined maximum" : "24 fps"} saves and reopens original bytes`, async ({
		page,
		browserName,
	}) => {
		test.setTimeout(120_000);
		const scratch = await createOwnerDirectory("siluet-text-save-");
		const directory = join(scratch, "studio");
		await mkdir(directory, { mode: 0o700 });
		const path = join(scratch, "video.mp4");
		const provider = clipProvider(path);
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			const fixture = await writeTextFrameClip(path, shape);
			const unit = combined ? await rssUnit() : null;
			const opened = await connectVideo(page, directory, provider);
			server = opened.server;
			const origin = server.origin.origin;
			const port = server.origin.port;
			if (!combined && ratio === "21:9") {
				await page.goto(`${origin}/video`);
				await page.getByLabel("Video model and provider").selectOption(model);
				await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("1080p");
				const seedance = model === "seedance-2";
				await expect(
					page.getByRole("radio", { name: seedance ? "1:1" : "21:9", exact: true }),
				).toBeChecked();
				await expect(page.getByLabel("Duration (seconds)", { exact: true })).toHaveValue(
					seedance ? "4" : "5",
				);
				await expect(
					page.getByRole("checkbox", { name: seedance ? "Generate audio" : "Sound", exact: false }),
				).toBeChecked({ checked: !seedance });
			}
			const { jobId, elapsed } = await queueClip(page, origin, scenario);
			await page.goto(`${origin}/jobs/${jobId}`);
			const link = page.getByRole("link", { name: "Open saved video" });
			await expect(link).toBeVisible({ timeout: 35_000 });
			const saveElapsedMs = elapsed();
			expect(await link.getAttribute("href")).toBe(`/gallery/${jobId}`);
			await server.stop();
			server = undefined;
			expect(provider.submissions).toEqual([
				{
					model,
					input: {
						prompt: "A runner crosses an empty bridge at sunrise",
						resolution: "1080p",
						aspect_ratio: ratio,
						duration: model === "seedance-2" ? 15 : 20,
						...(model === "seedance-2" ? { generate_audio: false } : { sound: true }),
						enable_safety_checker: false,
					},
				},
			]);
			expect(provider.requests.filter(({ path }) => path === "/media/video")).toHaveLength(1);
			const db = await openInstallation(directory);
			try {
				const [job] = await imageJobStore(db).list();
				expect(job.id).toBe(jobId);
				expect(job.save_seconds).toBe(candidateFor(model).save?.seconds as number);
				expect(JSON.parse(job.billing ?? "{}")).toMatchObject({ credits: "7", status: "reported" });
				const contract = JSON.parse(job.contract ?? "{}");
				expect(contract.rowDigest).toBe(candidateFor(model).contract);
				expect(contract.frameAllowance).toBe(allowance);
			} finally {
				await db.close();
			}
			if (unit)
				await reportTextFrame(
					model,
					candidateFor(model).contract,
					"automaticSave",
					!allowance,
					await readPeak(directory, unit),
					{ fixture, saveElapsedMs },
				);
			const outbound = provider.requests.length;
			provider.goOffline();
			server = await startStudio(directory, port, false, opened.env, buildRoot());

			const galleryPath = `/gallery/${jobId}`;
			await page.goto(origin + galleryPath);
			await expect(page.locator("[data-read-cap]")).toHaveAttribute(
				"data-read-cap",
				String(594 * 1024 * 1024),
			);
			const video = await loadSavedVideo(page);
			await expect(video).toBeVisible();
			if (!combined) {
				const capable = await playsH264(video);
				if (browserName === "chromium" || browserName === "webkit") expect(capable).toBe(true);
				if (fallback) expect(capable).toBe(false);
				if (capable) {
					await expect
						.poll(() => video.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight]))
						.toEqual([shape.width, shape.height]);
					await watchNote(video);
					await video.evaluate((v: HTMLVideoElement) => {
						v.addEventListener("seeked", () => {
							v.dataset.seeked = "yes";
						});
						v.currentTime = v.duration / 2;
					});
					await expect(video).toHaveAttribute("data-seeked", "yes");
					const sought = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
					const framesAtSeek = await framesShown(video);
					await startPlayback(video);
					await expect
						.poll(() => video.evaluate((v: HTMLVideoElement) => (v.paused ? 0 : v.currentTime)))
						.toBeGreaterThan(sought);
					await expect.poll(() => framesShown(video)).toBeGreaterThan(framesAtSeek);
					expect(await noteShown(video)).toBe(false);
					await video.evaluate((v: HTMLVideoElement) => v.pause());
				} else {
					await expect(
						page.getByText("This browser can't play this video.", { exact: false }),
					).toBeVisible();
				}
			}
			const resumed = await signedInPage(page, "resume", "/owner/resume", {}, "key");
			expect(resumed.status).toBe(200);
			await originalVideo(path, `${origin}${galleryPath}/media`, resumed.body.bearer, origin);
			const download = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download video", exact: true }).click();
			expect(await fileIdentity(await (await download).path())).toEqual({
				sha256: fixture.sha256,
				bytes: fixture.bytes,
			});
			await server.stop();
			server = undefined;
			expect(provider.requests).toHaveLength(outbound);
		} finally {
			await server?.stop();
			await provider.stop();
			await rm(scratch, { recursive: true, force: true });
		}
	});
}
