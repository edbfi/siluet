import { mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { rssUnit } from "../../scripts/gallery/text-frame-measurement";
import { g13bBounds, galleryBoundsDirectory } from "../fixtures/gallery-bounds";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { pairJpegPins } from "../fixtures/video/pair-jpegs";
import { restrictToStudio } from "./gallery-capture-session";
import { mixedGallery } from "./mixed-gallery";
import { claimOwner, ownerRequest, signInOwner } from "./owner-session";
import { checkMixedClaims, checkMixedOffline } from "./pair-mixed-claims";
import { pairMixedProvider } from "./pair-mixed-provider";
import { test } from "./studio-test";
import { peakEnv, peakPath, readPeak } from "./text-frame-studio";
import { decoderSupport, pairBuild, wideRun } from "./wide-qualification";

type Source = Awaited<ReturnType<typeof pairMixedProvider>>;
test.skip(process.platform !== "linux", "Paired measurements require Linux /proc");
test.skip(process.env.SILUET_PAIR_MIXED_TEST !== "1", "Guarded mixed pair qualification");

async function refreshPair(page: Page, origin: string, source: Source, index: 0 | 1, id: string) {
	await page.goto(`${origin}/jobs/${id}`);
	const refresh = page.getByRole("button", { name: "Refresh status", exact: true });
	await expect(refresh).toBeEnabled({ timeout: 30000 });
	expect(source.videos[index].statusSent()).toBe(false);
	await refresh.press("Enter");
	await expect.poll(source.images[index].started).toBe(true);
}

async function overlapTransfers(directory: string, { videos, images }: Source) {
	const marker = async (name: string) => {
		const path = join(directory, name);
		await expect
			.poll(() => Bun.file(path).size, { intervals: [20], timeout: 20000 })
			.toBeGreaterThan(0);
		return Number(await readFile(path, "utf8"));
	};
	await videos[0].release.promise;
	await marker("d6-closed");
	const exportAtD6 = await marker("copy-at-d6");
	expect(videos[0].sent()).toBe(videos[0].size);
	const imagesAtD6 = images.map((item) => item.sent());
	expect(imagesAtD6).toEqual(images.map((item) => item.heldBytes));
	await expect.poll(videos[1].sent, { intervals: [30], timeout: 20000 }).toBe(videos[1].heldBytes);
	expect(images.map((item) => item.sent())).toEqual(imagesAtD6);
	// Let the two full-size captures sync together while holding the D5 frame.
	videos[1].release.resolve();
	images[1].release.resolve();
	const [exportAtVideoSync, exportAtJpegSync] = await Promise.all([
		marker("copy-at-video-sync"),
		marker("copy-at-jpeg-sync"),
	]);
	expect(images[0].sent()).toBe(imagesAtD6[0]);
	// Only the final 20 MP decode can release the paused export.
	images[0].release.resolve();
	return { exportAtD6, imagesAtD6, exportAtVideoSync, exportAtJpegSync };
}

async function publications(page: Page, origin: string, first: string, second: string) {
	for (const [id, status] of [
		[first, "Verified"],
		[second, "Preview unavailable · File too large for preview"],
	]) {
		await page.goto(`${origin}/jobs/${id}`);
		await expect(page.getByRole("list", { name: "Original files" }).locator("legend")).toHaveText(
			[
				`File 1 · Video · Original saved · ${status}`,
				`File 2 · Last frame · Original saved · ${status}`,
			],
			{ timeout: 30000 },
		);
	}
	await page.goto(`${origin}/gallery`);
	await expect(page.locator(`a[href="/gallery/${first}"]`)).toBeVisible();
	await expect(page.locator(`a[href="/gallery/${second}"]`)).toHaveCount(0);
}

for (const mode of ["landscape", "portrait"] as const) {
	test(`HappyWan mixed ${mode}`, async ({ page, browser, browserName }) => {
		test.setTimeout(240000);
		page.setDefaultTimeout(30000);
		const { startStudio, reportWide, sample } = await wideRun(browser);
		const { pair } = await pairBuild();
		const unit = await rssUnit();
		const scratch = await createOwnerDirectory("siluet-pair-");
		const directory = join(scratch, "studio");
		const bounds = await galleryBoundsDirectory();
		let provider: Source | undefined;
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			await mkdir(directory, { mode: 0o700 });
			const source = await pairMixedProvider(join(scratch, "input.mp4"), mode);
			provider = source;
			const { fixture, images, videos } = source;
			const {
				files: { png67 },
			} = await bounds.generate(["png67"]);
			expect(png67.size).toBe(g13bBounds.bytes);
			const { savedMedia }: typeof import("./saved-clip") = await import(
				resolve(pair, "tests/browser/saved-clip.ts")
			);
			const { clip, clipBytes, image } = await savedMedia(directory, png67);
			if (!image) throw Error("Missing prior image.");
			const env = peakEnv(directory, { ...source.env, XDG_CACHE_HOME: join(scratch, "cache") });
			studio = await startStudio(
				directory,
				"0",
				false,
				{
					...env,
					SILUET_PAIR_MIXED: "1",
					SILUET_PAIR_CHANNEL_SHA256: pairJpegPins.maximum.channelSha256,
					SILUET_H3_OVERLAP: videos[0].header.toString("hex"),
					SILUET_H3_PADDING_OFFSET: String(videos[0].paddingOffset),
					BUN_OPTIONS: `${env.BUN_OPTIONS} --preload ./tests/fixtures/gallery-export-overlap.ts`,
				},
				pair,
			);
			let { origin } = studio.origin;
			const outbound = await restrictToStudio(page, () => origin);
			const password = crypto.randomUUID();
			await claimOwner(page, studio, password);
			const started = performance.now();
			// Queue both before opening any stream. The production stall clock keeps running during the hold.
			const first = await source.queue(page, origin, 0);
			const second = await source.queue(page, origin, 1);
			expect(second.id).not.toBe(first.id);
			await refreshPair(page, origin, source, 0, first.id);
			await expect.poll(videos[0].started).toBe(true);
			await refreshPair(page, origin, source, 1, second.id);
			const jobs = [first, second];
			const { result, browserRSS } = await sample(async () => {
				const held = [...images, videos[0]];
				const heldBytes = held.map((item) => item.heldBytes);
				await expect
					.poll(() => held.map((item) => item.sent()), { timeout: 30000 })
					.toEqual(heldBytes);
				expect(videos[1].started()).toBe(false);
				const [{ detail, decoding, ...overlap }, markers] = await Promise.all([
					mixedGallery(page, directory, origin, clip, image, png67, videos[0].release, true),
					overlapTransfers(directory, source),
				]);
				for (const size of [
					markers.exportAtD6,
					markers.exportAtVideoSync,
					markers.exportAtJpegSync,
				])
					expect(size).toBe(overlap.exportAtVerify);
				await detail.close();
				await publications(page, origin, first.id, second.id);
				return {
					heldBytes,
					playback: decoding ? "frame presented" : "explicit refusal",
					...markers,
					...overlap,
				};
			});
			const mixedMs = Math.round(performance.now() - started);
			const calls = source.goOffline();
			const requests = source.requests.length;
			ownerRequest(page).reset();
			await page.goto("about:blank");
			await studio.stop();
			studio = undefined;
			const serverPeakBytes = await readPeak(directory, unit);
			await rm(peakPath(directory));
			const claims = await checkMixedClaims(pair, directory, jobs, source);
			const restart = performance.now();
			studio = await startStudio(directory, "0", false, env, pair);
			origin = studio.origin.origin;
			await signInOwner(page, origin, password);
			const viewing = [await checkMixedOffline(page, origin, jobs, source, claims)];
			await page.goto("about:blank");
			await studio.stop();
			studio = undefined;
			const offlineMs = Math.round(performance.now() - restart);
			const offlinePeakBytes = await readPeak(directory, unit);
			expect(source.requests).toHaveLength(requests);
			expect(outbound).toEqual([]);
			const decoder = await decoderSupport(page);
			const expected =
				browserName === "firefox" && !decoder.baseline && !decoder.wide
					? "explicit refusal"
					: "frame presented";
			expect(result.playback).toBe(expected);
			expect(viewing).toEqual([expected]);
			const readings = (items: ReturnType<typeof import("./mixed-provider").heldTransfer>[]) =>
				items.map((item, i) => ({
					...item.identity(),
					...item.timing(),
					unknownLength: true,
					verified: i === 0,
				}));
			await reportWide("GALLERY-PAIR-MIXED", {
				build: "pair-candidate",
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
			});
		} finally {
			await provider?.stop();
			await studio?.stop();
			await bounds.remove();
			await rm(scratch, { force: true, recursive: true });
		}
	});
}
