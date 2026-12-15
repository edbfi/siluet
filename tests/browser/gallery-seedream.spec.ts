import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import { report } from "../../scripts/gallery/measure-video-save";
import { rssUnit, runner } from "../../scripts/gallery/text-frame-measurement";
import { g13bBounds, galleryBoundsDirectory } from "../fixtures/gallery-bounds";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { browserSampler } from "./browser-memory";
import { startStudio } from "./built-studio";
import { removeFixtureKey, restrictToStudio } from "./gallery-capture-session";
import { exportImage, fileIdentity, mixedGallery } from "./mixed-gallery";
import { claimOwner, connectProvider, signInOwner } from "./owner-session";
import { savedMedia } from "./saved-clip";
import { seedreamProvider } from "./seedream-transfers";
import { test } from "./studio-test";
import { peakEnv, peakPath, readPeak } from "./text-frame-studio";

const oversized = "Original saved · Preview unavailable · File too large for preview";
type Identity = { size: number; sha256: string };

// Two equal-size PNGs can be swapped without changing the URL or dimensions.
async function checkView(image: Locator, index: number, thumbnail: boolean) {
	const pixel = await image.evaluate(async (img: HTMLImageElement) => {
		await img.decode();
		const canvas = document.createElement("canvas");
		canvas.width = canvas.height = 1;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("Missing pixel reader.");
		context.drawImage(img, 0, 0, 1, 1, 0, 0, 1, 1);
		return Array.from(context.getImageData(0, 0, 1, 1).data);
	});
	const expected = index === 0 ? [66, 99, 136, 255] : [136, 164, 187, 255];
	// Allow small color shifts from lossy WebP compression on the grid.
	for (const [channel, value] of expected.entries())
		expect(Math.abs(pixel[channel] - value)).toBeLessThanOrEqual(thumbnail ? 5 : 0);
}

async function checkLibrary(page: Page, origin: string, ids: string[], guarded: boolean) {
	await page.goto(`${origin}/jobs`);
	for (const [i, id] of ids.entries()) {
		await expect(page.locator(`#job-${id}-library`)).toHaveText(
			guarded && i === 1 ? oversized : "Saved",
			{ timeout: 60_000 },
		);
	}
	await page.goto("about:blank");
	const reads: string[] = [];
	const record = (request: { url(): string }) => {
		const path = new URL(request.url()).pathname;
		if (path.endsWith("/media") || path.endsWith("/thumbnail")) reads.push(path);
	};
	page.on("request", record);
	await page.goto(`${origin}/gallery`);
	const verified = guarded ? ids.slice(0, 1) : ids;
	for (const [i, id] of verified.entries()) {
		const tile = page.locator(`a[href="/gallery/${id}"] img`);
		await expect(tile).toHaveAttribute("src", /^blob:/, { timeout: 30_000 });
		await checkView(tile, i, true);
		expect(reads).toContain(`/gallery/${id}/thumbnail`);
	}
	if (guarded) await expect(page.locator(`a[href^="/gallery/${ids[1]}"]`)).toHaveCount(0);
	expect(reads.filter((path) => path.endsWith("/media"))).toEqual([]);
	page.off("request", record);
}

async function verifiedImage(
	page: Page,
	origin: string,
	directory: string,
	id: string,
	index: number,
	source: Identity,
) {
	const url = `${origin}/gallery/${id}`;
	const read = page.waitForResponse((response) => response.url() === `${url}/media`);
	await page.goto(url);
	expect((await read).headers()["x-siluet-length"]).toBe(String(source.size));
	const image = page.getByRole("img", { name: `Saved image from job ${id.slice(0, 8)}` });
	await expect
		.poll(() => image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]), {
			timeout: 30_000,
		})
		.toEqual([2048, 2048]);
	await checkView(image, index, false);
	const [file] = await Promise.all([
		page.waitForEvent("download"),
		page.getByRole("link", { name: "Download image", exact: true }).press("Enter"),
	]);
	expect(await fileIdentity(await file.path())).toEqual(source);
	expect(await exportImage(page, directory, id)).toEqual(source);
}

async function exportUnchecked(
	page: Page,
	origin: string,
	directory: string,
	id: string,
	source: Identity,
) {
	await page.goto(`${origin}/jobs/${id}`);
	const row = page.locator(`#job-${id}`);
	const files = row.getByRole("list", { name: "Original files" });
	await expect(files).toContainText(oversized);
	await expect(row).toContainText("may be unsafe");
	await expect(row.locator("img,video,a[href*='/original/'],a[href*='/gallery/']")).toHaveCount(0);
	await files.getByRole("button", { name: "Export on this machine" }).click();
	await expect(files).toContainText("Exported to", { timeout: 30_000 });
	const folder = join(directory, "exports");
	const names = (await readdir(folder)).filter((name) =>
		name.startsWith(`siluet-original-${id.slice(0, 8)}-1-`),
	);
	expect(names).toHaveLength(1);
	expect(names[0]).toMatch(/\.bin$/);
	await expect(files).toContainText(names[0]);
	expect(await fileIdentity(join(folder, names[0]))).toEqual(source);
}

const fixture = process.env.SILUET_CAPTURE_FIXTURE_BUILD;
test.skip(!fixture, "Run the paired offline Gallery qualification.");
for (const guarded of [false, true]) {
	test(
		guarded
			? "Seedream mixed delivery under guarded capture"
			: "Seedream mixed delivery on ordinary Save",
		async ({ page, browserName, browser }) => {
			test.setTimeout(240_000);
			page.setDefaultTimeout(30_000);
			const sample = await browserSampler();
			const unit = await rssUnit();
			const directory = await createOwnerDirectory();
			const bounds = await galleryBoundsDirectory();
			const provider = await seedreamProvider(guarded);
			const { images } = provider;
			const password = crypto.randomUUID();
			const build = guarded ? fixture : undefined;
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
						BUN_OPTIONS: `${env.BUN_OPTIONS} --preload ./tests/fixtures/gallery-export-overlap.ts`,
					},
					build,
				);
				let { origin } = studio.origin;
				const outbound = await restrictToStudio(page, () => origin);
				await claimOwner(page, studio, password);
				await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
				const started = performance.now();
				const ids = await provider.queue(page, origin);
				const accesses: string[] = [];
				page.context().on("request", (request) => {
					const path = new URL(request.url()).pathname;
					if (guarded && (path.includes("/original/") || path.startsWith(`/gallery/${ids[1]}`)))
						accesses.push(`${request.method()} ${path}`);
				});
				const workload = async () => {
					const heldBytes = images.map((img) => img.heldBytes);
					await expect
						.poll(() => images.map((img) => img.sent()), { timeout: 60_000 })
						.toEqual(heldBytes);
					const { detail, decoding, ...overlap } = await mixedGallery(
						page,
						directory,
						origin,
						clip,
						image,
						png67,
						images[0].release,
						true,
					);
					expect(images[0].sent()).toBe(images[0].size);
					expect(images[1].sent()).toBe(heldBytes[1]);
					images[1].release.resolve();
					await detail.close();
					await checkLibrary(page, origin, ids, guarded);
					return {
						heldBytes,
						playback: decoding ? "frame presented" : "explicit refusal",
						...overlap,
					};
				};
				const { result, browserRSS } = sample
					? await sample(workload)
					: { result: await workload(), browserRSS: null };
				const mixedMs = Math.round(performance.now() - started);
				await removeFixtureKey(page, origin);
				const requests = provider.goOffline();
				await studio.stop();
				studio = undefined;
				const serverPeakBytes = await readPeak(directory, unit);
				expect(Number.isSafeInteger(serverPeakBytes)).toBe(true);
				expect(serverPeakBytes).toBeGreaterThan(0);
				await rm(peakPath(directory));
				await provider.checkClaims(directory, ids);
				const restart = performance.now();
				studio = await startStudio(directory, "0", false, env, build);
				origin = studio.origin.origin;
				await signInOwner(page, origin, password);
				await checkLibrary(page, origin, ids, guarded);
				for (const [i, id] of ids.entries()) {
					const source = images[i].identity();
					if (guarded && i === 1) {
						expect(accesses).toEqual([]);
						await exportUnchecked(page, origin, directory, id, source);
					} else await verifiedImage(page, origin, directory, id, i, source);
				}
				if (guarded)
					expect(accesses).toEqual([
						expect.stringMatching(new RegExp(`^POST /jobs/${ids[1]}/original/1/[a-f0-9]{32}$`)),
					]);
				await page.goto("about:blank");
				await studio.stop();
				studio = undefined;
				const offlineMs = Math.round(performance.now() - restart);
				const offlinePeakBytes = await readPeak(directory, unit);
				expect(Number.isSafeInteger(offlinePeakBytes)).toBe(true);
				expect(offlinePeakBytes).toBeGreaterThan(0);
				expect(provider.requests).toHaveLength(requests);
				expect(outbound).toEqual([]);
				const commit = (await Bun.$`git rev-parse HEAD`.text()).trim();
				const run = process.env.GITHUB_RUN_ID;
				const measurements = {
					...runner(),
					commit,
					runLink: run
						? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${run}`
						: null,
					browserName,
					browserVersion: browser.version(),
					sharp: sharp.versions.sharp,
					vips: sharp.versions.vips,
					journey: test.info().title,
					images: images.map((img, i) => ({
						...img.identity(),
						unknownLength: true,
						verified: !guarded || i === 0,
					})),
					clipBytes,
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
				await report(`seedream-mixed ${JSON.stringify(measurements)}`);
			} finally {
				await provider.stop();
				await studio?.stop();
				await bounds.remove();
				await rm(directory, { force: true, recursive: true });
			}
		},
	);
}
