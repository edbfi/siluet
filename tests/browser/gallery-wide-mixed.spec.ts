import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { rssUnit } from "../../scripts/gallery/text-frame-measurement";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { g13bBounds, galleryBoundsDirectory } from "../fixtures/gallery-bounds";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { removeFixtureKey, restrictToStudio } from "./gallery-capture-session";
import { h3Library, verifiedH3 } from "./h3-library";
import { mixedGallery } from "./mixed-gallery";
import { claimOwner, connectProvider, signInOwner } from "./owner-session";
import { savedMedia } from "./saved-clip";
import { exportUnchecked, verifiedImage } from "./seedream-library";
import { seedreamProvider } from "./seedream-transfers";
import { test } from "./studio-test";
import { peakEnv, peakPath, readPeak } from "./text-frame-studio";
import { checkWideClaims, modes, queueWide, videoPair, wideCalls } from "./wide-mixed-transfers";
import { decoderSupport, wideBuild, wideRun } from "./wide-qualification";

test.skip(process.platform !== "linux", "Wide measurements require Linux /proc");
test.skip(process.env.SILUET_WIDE_MIXED_TEST !== "1", "Guarded wide mixed test");
for (const mode of modes) {
	const marked = mode !== "ordinary";
	test(`Wide mixed ${mode}`, async ({ page, browser, browserName }) => {
		const build = marked ? "shared-video" : "shared-control";
		test.setTimeout(240_000);

		page.setDefaultTimeout(30_000);
		const { startStudio, reportWide, sample } = await wideRun(browser);
		const unit = await rssUnit();
		const scratch = await createOwnerDirectory();
		const directory = join(scratch, "studio");
		const bounds = await galleryBoundsDirectory();
		let provider: Awaited<ReturnType<typeof seedreamProvider>> | undefined;
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			const { fixture, videos } = await videoPair(join(scratch, "input.mp4"), mode);
			provider = await seedreamProvider("production", videos);
			const { images } = provider;
			const password = crypto.randomUUID();
			const cache = join(scratch, "cache");
			await writeBundledPricing(cache);
			const env = peakEnv(directory, { ...provider.env, XDG_CACHE_HOME: cache });

			const {
				files: { png67 },
			} = await bounds.generate(["png67"]);
			expect(png67.size).toBe(g13bBounds.bytes);
			const { clip, clipBytes, image } = await savedMedia(directory, png67);
			if (!image) throw new Error("Missing prior image.");
			studio = await startStudio(
				directory,
				"0",
				false,
				{
					...env,
					SILUET_SEEDREAM_OVERLAP: "1",
					SILUET_WIDE_MIXED: marked ? "1" : "",
					SILUET_H3_OVERLAP: videos[0].header.toString("hex"),
					SILUET_H3_PADDING_OFFSET: String(videos[0].paddingOffset),
					BUN_OPTIONS: `${env.BUN_OPTIONS} --preload ./tests/fixtures/gallery-export-overlap.ts`,
				},
				await wideBuild(build),
			);
			let { origin } = studio.origin;
			const outbound = await restrictToStudio(page, () => origin);
			await claimOwner(page, studio, password);
			await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
			const started = performance.now();
			const imageJobs = [];
			for (const i of images.keys()) imageJobs.push(await provider.queue(page, origin, i));
			const imageIds = imageJobs.map((job) => job.jobId);
			const first = await queueWide(page, origin, videos[0], "mixed");
			await expect.poll(videos[0].started, { timeout: 30_000 }).toBe(true);
			const second = await queueWide(page, origin, videos[1], "mixed");
			const jobs = [first, second];
			const videoIds = jobs.map((job) => job.jobId);
			expect(new Set([...imageIds, ...videoIds]).size).toBe(4);
			const unchecked = [imageIds[1], ...(marked ? [videoIds[1]] : [])];
			const accesses: string[] = [];
			page.context().on("request", (request) => {
				const path = new URL(request.url()).pathname;
				if (
					path.includes("/original/") ||
					unchecked.some((id) => path.startsWith(`/gallery/${id}`))
				)
					accesses.push(`${request.method()} ${path}`);
			});
			const workload = async () => {
				const held = [...images, videos[0]];
				const heldBytes = held.map((item) => item.heldBytes);
				await expect
					.poll(() => held.map((item) => item.sent()), { timeout: 30_000 })
					.toEqual(heldBytes);
				await page.goto(`${origin}/jobs`);
				await expect(page.locator(`#job-${second.jobId}-library`)).toHaveText(
					"Waiting to download",
					{ timeout: 15_000 },
				);
				expect(videos[1].statusSent()).toBe(true);
				expect(videos[1].started()).toBe(false);
				const duringExport = async () => {
					await videos[0].release.promise;
					expect(videos[1].started()).toBe(false);
					const probe = join(directory, "copy-at-d6");
					await expect
						.poll(() => Bun.file(join(directory, "d6-closed")).size, {
							intervals: [20],
							timeout: 10_000,
						})
						.toBeGreaterThan(0);
					const exportAtD6 = Number(await readFile(probe, "utf8"));
					expect(exportAtD6).toBeGreaterThan(0);
					expect(exportAtD6).toBeLessThan(png67.size);
					expect(videos[0].sent()).toBe(videos[0].size);
					const imagesAtD6 = images.map((item) => item.sent());
					expect(imagesAtD6).toEqual(heldBytes.slice(0, 2));
					// Both image bodies are still held. Only the second video can sync 512 MiB.
					await expect
						.poll(videos[1].sent, { intervals: [30], timeout: 10_000 })
						.toBe(videos[1].heldBytes);
					videos[1].release.resolve();
					let exportAtCapture: number | null = null;
					if (marked) {
						const synced = join(directory, "copy-at-capture-sync");
						await expect
							.poll(() => Bun.file(synced).size, { intervals: [20], timeout: 6_000 })
							.toBeGreaterThan(0);
						exportAtCapture = Number(await readFile(synced, "utf8"));
						expect(exportAtCapture).toBe(exportAtD6);
						expect(videos[1].sent()).toBe(videos[1].size);
						expect(images.map((item) => item.sent())).toEqual(imagesAtD6);
					}
					images[0].release.resolve();
					return { exportAtD6, imagesAtD6, exportAtCapture };
				};
				const [{ detail, decoding, ...overlap }, atD6] = await Promise.all([
					mixedGallery(page, directory, origin, clip, image, png67, videos[0].release, true),
					duringExport(),
				]);
				expect(images[0].sent()).toBe(images[0].size);
				expect(images[1].sent()).toBe(images[1].heldBytes);

				images[1].release.resolve();
				await detail.close();
				await h3Library(page, origin, imageIds, videoIds, marked);
				return {
					heldBytes,
					playback: decoding ? "frame presented" : "explicit refusal",
					...atD6,
					...overlap,
				};
			};
			const { result, browserRSS } = await sample(workload);
			const mixedMs = Math.round(performance.now() - started);
			expect(result.exportAtD6).toBe(result.exportAtVerify);
			await removeFixtureKey(page, origin);
			const requests = provider.goOffline();
			// One connection check and two wallet reads for each single request.
			const calls = wideCalls(provider.requests);
			expect(calls).toEqual({ submits: 4, status: 4, downloads: 4, balance: 9 });
			await studio.stop();
			studio = undefined;
			const serverPeakBytes = await readPeak(directory, unit);
			await rm(peakPath(directory));
			await provider.checkClaims(directory, imageIds);

			await checkWideClaims(directory, videos, jobs);
			const restart = performance.now();
			studio = await startStudio(directory, "0", false, env, await wideBuild(build));
			origin = studio.origin.origin;
			await signInOwner(page, origin, password);
			for (const job of [...imageJobs, ...jobs]) await job.replay(origin);
			await h3Library(page, origin, imageIds, videoIds, marked);
			await verifiedImage(page, origin, directory, imageIds[0], 0, images[0].identity());
			const viewing = [];
			for (const [i, id] of videoIds.entries()) {
				if (!marked || i === 0)
					viewing.push(await verifiedH3(page, origin, directory, id, videos[i]));
			}
			expect(accesses).toEqual([]);
			await exportUnchecked(page, origin, directory, imageIds[1], images[1].identity());
			if (marked) await exportUnchecked(page, origin, directory, videoIds[1], videos[1].identity());
			expect(accesses).toEqual(
				unchecked.map((id) =>
					expect.stringMatching(new RegExp(`^POST /jobs/${id}/original/1/[a-f0-9]{32}$`)),
				),
			);
			await page.goto("about:blank");
			await studio.stop();
			studio = undefined;
			const offlineMs = Math.round(performance.now() - restart);
			const offlinePeakBytes = await readPeak(directory, unit);
			expect(provider.requests).toHaveLength(requests);
			expect(outbound).toEqual([]);
			expect(result.exportMs).toBeGreaterThan(0);
			const readings = (items: typeof images) =>
				items.map((item, i) => ({
					...item.identity(),
					...item.timing(),
					unknownLength: true,
					verified: i === 0 || (item.kind === "video" && !marked),
				}));
			const decoder = await decoderSupport(page);
			const expected =
				browserName === "firefox" && !decoder.baseline && !decoder.wide
					? "explicit refusal"
					: "frame presented";
			expect(result.playback).toBe(expected);
			expect(viewing).toEqual(marked ? [expected] : [expected, expected]);
			const measurements = {
				build,
				mode,
				fixture,
				decoder,
				calls,
				images: readings(images),
				videos: readings(videos),
				viewing,
				clipBytes,
				clipSha256: new Bun.CryptoHasher("sha256").update(h264Aac()).digest("hex"),
				exportBytes: png67.size,
				exportSha256: png67.sha256,
				...result,
				mixedMs,
				offlineMs,
				unit,
				serverPeakBytes,
				offlinePeakBytes,
				browserRSS,
			};
			await reportWide("wide-mixed", measurements);
		} finally {
			await provider?.stop();
			await studio?.stop();
			await bounds.remove();
			await rm(scratch, { force: true, recursive: true });
		}
	});
}
