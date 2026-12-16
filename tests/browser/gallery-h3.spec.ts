import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import sharp from "sharp";
import manifest from "../../package.json";
import { report } from "../../scripts/gallery/measure-video-save";
import { rssUnit, runner } from "../../scripts/gallery/text-frame-measurement";
import { g13bBounds, galleryBoundsDirectory } from "../fixtures/gallery-bounds";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { browserSampler } from "./browser-memory";
import { startStudio } from "./built-studio";
import { removeFixtureKey, restrictToStudio } from "./gallery-capture-session";
import { h3Library, verifiedH3 } from "./h3-library";
import { checkH3Claims, h3Transfer, queueH3 } from "./h3-transfers";
import { mixedGallery } from "./mixed-gallery";
import { claimOwner, connectProvider, signInOwner } from "./owner-session";
import { savedMedia } from "./saved-clip";
import { exportUnchecked, verifiedImage } from "./seedream-library";
import { seedreamProvider } from "./seedream-transfers";
import { test } from "./studio-test";
import { peakEnv, peakPath, readPeak } from "./text-frame-studio";

const ordinary = process.env.SILUET_H3_ORDINARY_BUILD;
const candidate = process.env.SILUET_H3_CANDIDATE_BUILD;
test.skip(!ordinary || !candidate, "Run both guarded H3 archives.");

// Preparation stamps each guard-checked build with its immutable archive object.
async function archiveSource() {
	if (!ordinary || !candidate) throw new Error("Missing H3 fixture builds.");
	const source = await readFile(join(ordinary, "h3-source"), "utf8");
	expect(await readFile(join(candidate, "h3-source"), "utf8")).toBe(source);
	expect(source).toMatch(/^[a-f0-9]{40}$/);
	if (process.env.GITHUB_SHA) expect(source).toBe(process.env.GITHUB_SHA);
	return source;
}

test("H3 Max production Save preserves an original beside an identical legacy request", async ({
	page,
}) => {
	test.setTimeout(90_000);
	await archiveSource();
	const directory = await createOwnerDirectory();
	const videos = [h3Transfer("ordinary", 0, true), h3Transfer("production", 1, true)];
	const provider = await seedreamProvider("h3-twins", videos);
	const [image] = provider.images;
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		const frozen = { ...provider.env, SILUET_TEST_PROVIDER_FIXED_TIME: String(Date.now()) };
		studio = await startStudio(directory, "0", false, frozen, ordinary);
		const { origin, port } = studio.origin;
		const outbound = await restrictToStudio(page, () => origin);
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		const legacy = await queueH3(page, origin, videos[0]);
		await studio.stop();
		studio = undefined;
		expect(
			provider.requests.filter((call) => call.path !== "/poyo/balance").map((call) => call.path),
		).toEqual(["/poyo/submit"]);
		studio = await startStudio(directory, port, false, provider.env, candidate);
		await legacy.replay();
		await expect.poll(videos[0].sent, { timeout: 30_000 }).toBe(videos[0].heldBytes);
		const marked = await queueH3(page, origin, videos[1]);
		expect(marked.jobId).not.toBe(legacy.jobId);
		expect(videos[0].post).toEqual(videos[1].post);
		const imageJob = await provider.queue(page, origin, 0);
		await expect.poll(image.sent, { timeout: 30_000 }).toBe(image.heldBytes);
		await page.goto(`${origin}/jobs`);
		await expect(page.locator(`#job-${marked.jobId}-library`)).toHaveText("Waiting to download", {
			timeout: 15_000,
		});
		expect(videos[1].statusSent()).toBe(true);
		expect(videos[1].started()).toBe(false);
		videos[0].release.resolve();
		await expect.poll(videos[1].sent, { timeout: 15_000 }).toBe(videos[1].heldBytes);
		expect(image.sent()).toBe(image.heldBytes);
		videos[1].release.resolve();
		image.release.resolve();
		await expect(page.locator(`#job-${imageJob.jobId}-library`)).toHaveText("Saved", {
			timeout: 30_000,
		});
		const unsupported = "Original saved · Preview unavailable · Unsupported file format";
		const refused = "Not saved · WebM or Matroska. Gallery keeps MP4 files only.";
		await expect(page.locator(`#job-${legacy.jobId}-library`)).toHaveText(refused, {
			timeout: 30_000,
		});
		await expect(page.locator(`#job-${marked.jobId}-library`)).toHaveText(unsupported, {
			timeout: 30_000,
		});
		await removeFixtureKey(page, origin);
		const count = provider.goOffline();
		await exportUnchecked(page, origin, directory, marked.jobId, videos[1].identity(), unsupported);
		await page.goto(`${origin}/jobs/${legacy.jobId}`);
		await expect(page.locator(`#job-${legacy.jobId}-library`)).toHaveText(refused);
		await expect(page.getByRole("list", { name: "Original files" })).toHaveCount(0);
		await studio.stop();
		studio = undefined;
		expect(provider.requests).toHaveLength(count);
		expect(outbound).toEqual([]);
		await checkH3Claims(directory, videos, [legacy, marked], true);
		await provider.checkClaims(directory, [imageJob.jobId]);
	} finally {
		await provider.stop();
		await studio?.stop();
		await rm(directory, { force: true, recursive: true });
	}
});

for (const route of ["ordinary", "production"] as const) {
	const marked = route === "production";
	const build = marked ? candidate : ordinary;
	test(
		marked ? "H3 Max mixed delivery on production Save" : "H3 Max mixed delivery on ordinary Save",
		async ({ page, browser, browserName }) => {
			test.setTimeout(240_000);
			const source = await archiveSource();
			page.setDefaultTimeout(30_000);
			const sample = await browserSampler();
			const unit = await rssUnit();
			const directory = await createOwnerDirectory();
			const bounds = await galleryBoundsDirectory();
			const videos = [h3Transfer(route, 0), h3Transfer(route, 1)];
			const provider = await seedreamProvider("production", videos);
			const { images } = provider;
			const password = crypto.randomUUID();
			const env = peakEnv(directory, provider.env);
			let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
			try {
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
						SILUET_H3_OVERLAP: videos[0].header.toString("hex"),
						SILUET_H3_PADDING_OFFSET: String(videos[0].paddingOffset),
						BUN_OPTIONS: `${env.BUN_OPTIONS} --preload ./tests/fixtures/gallery-export-overlap.ts`,
					},
					build,
				);
				let { origin } = studio.origin;
				const outbound = await restrictToStudio(page, () => origin);
				await claimOwner(page, studio, password);
				await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
				const started = performance.now();
				const imageJobs = [];
				for (const i of images.keys()) imageJobs.push(await provider.queue(page, origin, i));
				const imageIds = imageJobs.map((job) => job.jobId);
				const first = await queueH3(page, origin, videos[0]);
				await expect.poll(videos[0].started, { timeout: 30_000 }).toBe(true);
				const second = await queueH3(page, origin, videos[1]);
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
						images[0].release.resolve();
						return { exportAtD6, imagesAtD6 };
					};
					const [{ detail, decoding, ...overlap }, atD6] = await Promise.all([
						mixedGallery(page, directory, origin, clip, image, png67, videos[0].release, true),
						duringExport(),
					]);
					expect(images[0].sent()).toBe(images[0].size);
					expect(images[1].sent()).toBe(images[1].heldBytes);
					await expect.poll(videos[1].sent, { timeout: 15_000 }).toBe(videos[1].heldBytes);
					videos[1].release.resolve();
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
				const { result, browserRSS } = sample
					? await sample(workload)
					: { result: await workload(), browserRSS: null };
				const mixedMs = Math.round(performance.now() - started);
				expect(result.exportAtD6).toBe(result.exportAtVerify);
				await removeFixtureKey(page, origin);
				const requests = provider.goOffline();
				// One connection check and two wallet reads for each single request.
				const calls = {
					submits: provider.requests.filter((r) => r.path === "/poyo/submit").length,
					status: provider.requests.filter((r) => r.path.startsWith("/poyo/status/")).length,
					downloads: provider.requests.filter((r) => r.path.startsWith("/media/")).length,
					balance: provider.requests.filter((r) => r.path === "/poyo/balance").length,
				};
				expect(calls).toEqual({ submits: 4, status: 4, downloads: 4, balance: 9 });
				await studio.stop();
				studio = undefined;
				const serverPeakBytes = await readPeak(directory, unit);
				await rm(peakPath(directory));
				await provider.checkClaims(directory, imageIds);
				await checkH3Claims(directory, videos, jobs);
				const restart = performance.now();
				studio = await startStudio(directory, "0", false, env, build);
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
				if (marked)
					await exportUnchecked(page, origin, directory, videoIds[1], videos[1].identity());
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
				const kind = (await Bun.$`git cat-file -t ${source}`.text()).trim();
				expect(["commit", "tree"]).toContain(kind);
				const run = process.env.GITHUB_RUN_ID;
				for (const ms of [mixedMs, offlineMs, result.exportMs]) expect(ms).toBeGreaterThan(0);
				const readings = (items: typeof images) =>
					items.map((item, i) => ({
						...item.identity(),
						...item.timing(),
						unknownLength: true,
						verified: i === 0 || (item.kind === "video" && !marked),
					}));
				const measurements = {
					...runner(),
					commit: kind === "commit" ? source : null,
					tree: (await Bun.$`git rev-parse ${`${source}^{tree}`}`.text()).trim(),
					runLink: run
						? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${run}`
						: null,
					browserName,
					browserVersion: browser.version(),
					playwright: manifest.devDependencies["@playwright/test"],
					turso: manifest.dependencies["@tursodatabase/database"],
					sharp: sharp.versions.sharp,
					vips: sharp.versions.vips,
					journey: test.info().title,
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
				await report(`h3-mixed ${JSON.stringify(measurements)}`);
			} finally {
				await provider.stop();
				await studio?.stop();
				await bounds.remove();
				await rm(directory, { force: true, recursive: true });
			}
		},
	);
}
