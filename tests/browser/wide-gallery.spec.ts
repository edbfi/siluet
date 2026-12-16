import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import { report } from "../../scripts/gallery/measure-video-save";
import { runner } from "../../scripts/gallery/text-frame-measurement";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { fileIdentity } from "../fixtures/video/text-frame-mp4";
import { wideClips } from "../fixtures/video/wide-preview";
import { browserSampler } from "./browser-memory";
import { startStudio } from "./built-studio";
import { restrictToStudio } from "./gallery-capture-session";
import { claimOwner, signInOwner } from "./owner-session";
import { savedMedia } from "./saved-clip";
import {
	checkViewerFit,
	loadSavedVideo,
	playAfterSeek,
	playsH264,
	seekThenPlay,
} from "./saved-video-playback";
import { test } from "./studio-test";

// Use 1 for playback only. Run each padded orientation separately for peak RSS.
// SILUET_WIDE_PREVIEW=landscape bun run --bun test:browser tests/browser/wide-gallery.spec.ts --workers=1
// SILUET_WIDE_PREVIEW=portrait bun run --bun test:browser tests/browser/wide-gallery.spec.ts --workers=1
const mode = process.env.SILUET_WIDE_PREVIEW;
const isolated = mode === "landscape" || mode === "portrait";
test.skip(!isolated && mode !== "1", "Offline wide preview qualification only");
for (const clip of wideClips) {
	const { width, height, seconds, sha256 } = clip;
	if (isolated && (seconds !== 46 || (width > height ? "landscape" : "portrait") !== mode))
		continue;
	test(`Gallery plays ${width} × ${height} for ${seconds}s without a provider key`, async ({
		browser,
		browserName,
		page,
	}) => {
		test.setTimeout(90000);
		const sample = isolated ? await browserSampler() : null;
		const directory = await createOwnerDirectory();
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			const saved = await savedMedia(directory, undefined, clip);
			studio = await startStudio(directory);
			let { origin } = studio.origin;
			const external = await restrictToStudio(page, () => origin);
			const password = crypto.randomUUID();
			await claimOwner(page, studio, password);
			const settings = "/settings/providers/poyo";
			await page.goto(origin + settings);
			await page.getByRole("button", { name: "Remove key", exact: true }).press("Enter");
			await expect(page.getByRole("status")).toHaveText("Key removed.");
			await page.goto("about:blank");
			await studio.stop();
			studio = undefined;
			studio = await startStudio(directory);
			origin = studio.origin.origin;
			await signInOwner(page, origin, password);
			await page.goto(origin + settings);
			await expect(page.getByText("No key is saved.", { exact: true })).toBeVisible();
			const workload = async () => {
				const started = performance.now();
				await page.goto(origin + saved.clip);
				const player = await loadSavedVideo(page);
				if (browserName === "firefox" && !(await playsH264(player))) {
					expect(await seekThenPlay(page, player)).toBe(false);
					return null;
				}
				await expect
					.poll(
						() =>
							player.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight, v.duration]),
						{ timeout: 15000 },
					)
					.toEqual([width, height, seconds]);
				const loaded = performance.now();
				await checkViewerFit(page, player);
				const seek = performance.now();
				await playAfterSeek(player, seconds - 3);
				const played = performance.now();
				return { loadMs: loaded - started, resizeMs: seek - loaded, seekAndPlayMs: played - seek };
			};
			const { result, browserRSS } = sample
				? await sample(workload)
				: { result: await workload(), browserRSS: null };
			const [download] = await Promise.all([
				page.waitForEvent("download"),
				page.getByRole("link", { name: "Download video", exact: true }).press("Enter"),
			]);
			expect(await fileIdentity(await download.path())).toEqual({
				sha256,
				bytes: 64 * 1024 * 1024,
			});
			expect(external).toEqual([]);
			await report(
				`GALLERY-WIDE-PLAYBACK ${JSON.stringify({ runner: runner(), commit: process.env.GITHUB_SHA ?? null, browserName, browserVersion: browser.version(), clip, played: !!result, timings: result, browserRSS: result ? browserRSS : null })}`,
			);
		} finally {
			await studio?.stop();
			await rm(directory, { force: true, recursive: true });
		}
	});
}
