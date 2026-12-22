import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { seedanceProClips } from "../fixtures/video/seedance-pro";
import { fileIdentity } from "../fixtures/video/text-frame-mp4";
import { wideClips } from "../fixtures/video/wide-preview";
import { restrictToStudio } from "./gallery-capture-session";
import { claimOwner, signInOwner } from "./owner-session";
import { savedMedia } from "./saved-clip";
import {
	checkViewerFit,
	loadSavedVideo,
	playAfterSeek,
	seekThenPlay,
} from "./saved-video-playback";
import { test } from "./studio-test";
import { decoderSupport, wideRun } from "./wide-qualification";

// Use 1 for HappyWan playback only. Run each padded clip separately for peak RSS, by orientation
// and length: landscape-46, portrait-46, and landscape-11 and portrait-11 for Seedance Pro.
// SILUET_WIDE_PREVIEW=landscape-46 bun run --bun test:browser tests/browser/wide-gallery.spec.ts --workers=1
const mode = process.env.SILUET_WIDE_PREVIEW;
const { landscape, portrait } = seedanceProClips;
const nameOf = ({ width, height, seconds }: { width: number; height: number; seconds: number }) =>
	`${width > height ? "landscape" : "portrait"}-${seconds}`;
const padded = [...wideClips, landscape, portrait].filter(({ seconds }) => seconds !== 45);
const [measured] = padded.filter((clip) => nameOf(clip) === mode);
const isolated = !!measured;
test.skip(!isolated && mode !== "1", "Offline wide preview qualification only");
for (const clip of measured ? [measured] : wideClips) {
	const { width, height, seconds, sha256 } = clip;
	test(`Gallery plays ${width} × ${height} for ${seconds}s without a provider key`, async ({
		browser,
		browserName,
		page,
	}) => {
		test.setTimeout(90000);
		const { startStudio, reportWide, sample } = await wideRun(browser);
		const directory = await createOwnerDirectory();
		const provider = startProviderFixtures();
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			const saved = await savedMedia(directory, undefined, clip);
			studio = await startStudio(directory, "0", false, provider.env);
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
			studio = await startStudio(directory, "0", false, provider.env);
			origin = studio.origin.origin;
			await signInOwner(page, origin, password);
			await page.goto(origin + settings);
			await expect(page.getByText("No key is saved.", { exact: true })).toBeVisible();
			const decoder = await decoderSupport(page);
			const downloadClip = async () => {
				const [download] = await Promise.all([
					page.waitForEvent("download"),
					page.getByRole("link", { name: "Download video", exact: true }).press("Enter"),
				]);
				expect(await fileIdentity(await download.path())).toEqual({
					sha256,
					bytes: 64 * 1024 * 1024,
				});
			};
			const workload = async () => {
				const started = performance.now();
				await page.goto(origin + saved.clip);
				const player = await loadSavedVideo(page);
				if (browserName === "firefox" && !decoder.baseline && !decoder.wide) {
					expect(await seekThenPlay(page, player)).toBe(false);
					await downloadClip();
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
			const { result, browserRSS } = isolated
				? await sample(workload)
				: { result: await workload(), browserRSS: null };
			if (result) await downloadClip();
			await studio.stop();
			studio = undefined;
			expect(provider.requests).toEqual([]);
			expect(external).toEqual([]);
			await reportWide("GALLERY-WIDE-PLAYBACK", {
				build: "ordinary",
				clip,
				decoder,
				played: !!result,
				timings: result,
				browserRSS,
			});
		} finally {
			await studio?.stop();
			await provider.stop();
			await rm(directory, { force: true, recursive: true });
		}
	});
}
