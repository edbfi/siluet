import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";
import manifest from "../../package.json";
import { report } from "../../scripts/gallery/measure-video-save";
import { checkSeedreamMemory } from "../../scripts/gallery/seedream-memory";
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

async function checkLibrary(page: Page, origin: string, ids: string[], captures: boolean) {
	await page.goto(`${origin}/jobs`);
	for (const [i, id] of ids.entries()) {
		await expect(page.locator(`#job-${id}-library`)).toHaveText(
			captures && i === 1 ? oversized : "Saved",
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
	const verified = captures ? ids.slice(0, 1) : ids;
	for (const [i, id] of verified.entries()) {
		const tile = page.locator(`a[href="/gallery/${id}"] img`);
		await expect(tile).toHaveAttribute("src", /^blob:/, { timeout: 30_000 });
		await checkView(tile, i, true);
		expect(reads).toContain(`/gallery/${id}/thumbnail`);
	}
	if (captures) await expect(page.locator(`a[href^="/gallery/${ids[1]}"]`)).toHaveCount(0);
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
	status = oversized,
) {
	await page.goto(`${origin}/jobs/${id}`);
	const row = page.locator(`#job-${id}`);
	const files = row.getByRole("list", { name: "Original files" });
	await expect(files).toContainText(status);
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

const guarded = process.env.SILUET_CAPTURE_FIXTURE_BUILD;
const ordinary = process.env.SILUET_ORDINARY_FIXTURE_BUILD;
test.skip(!guarded || !ordinary, "Run the offline Gallery qualification.");
for (const route of ["ordinary", "guarded", "production"] as const) {
	const captures = route !== "ordinary";
	const build = { ordinary, guarded, production: undefined }[route];
	test(
		{
			ordinary: "Seedream mixed delivery on ordinary Save",
			guarded: "Seedream mixed delivery under guarded capture",
			production: "Seedream mixed delivery on production Save",
		}[route],
		async ({ page, browserName, browser }) => {
			test.setTimeout(240_000);
			page.setDefaultTimeout(30_000);
			const sample = await browserSampler();
			const unit = await rssUnit();
			const directory = await createOwnerDirectory();
			const bounds = await galleryBoundsDirectory();
			const provider = await seedreamProvider(route);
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
						BUN_OPTIONS: `${env.BUN_OPTIONS} --preload ./tests/fixtures/gallery-export-overlap.ts`,
					},
					build,
				);
				let { origin } = studio.origin;
				const outbound = await restrictToStudio(page, () => origin);
				await claimOwner(page, studio, password);
				await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
				const started = performance.now();
				const ids: string[] = [];
				for (const i of images.keys()) ids.push((await provider.queue(page, origin, i)).jobId);
				expect(new Set(ids).size).toBe(2);
				const accesses: string[] = [];
				page.context().on("request", (request) => {
					const path = new URL(request.url()).pathname;
					if (captures && (path.includes("/original/") || path.startsWith(`/gallery/${ids[1]}`)))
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
					await checkLibrary(page, origin, ids, captures);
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
				await rm(peakPath(directory));
				await provider.checkClaims(directory, ids);
				const restart = performance.now();
				studio = await startStudio(directory, "0", false, env, build);
				origin = studio.origin.origin;
				await signInOwner(page, origin, password);
				await checkLibrary(page, origin, ids, captures);
				for (const [i, id] of ids.entries()) {
					const source = images[i].identity();
					if (captures && i === 1) {
						expect(accesses).toEqual([]);
						await exportUnchecked(page, origin, directory, id, source);
					} else await verifiedImage(page, origin, directory, id, i, source);
				}
				if (captures)
					expect(accesses).toEqual([
						expect.stringMatching(new RegExp(`^POST /jobs/${ids[1]}/original/1/[a-f0-9]{32}$`)),
					]);
				await page.goto("about:blank");
				await studio.stop();
				studio = undefined;
				const offlineMs = Math.round(performance.now() - restart);
				const offlinePeakBytes = await readPeak(directory, unit);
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
					playwright: manifest.devDependencies["@playwright/test"],
					turso: manifest.dependencies["@tursodatabase/database"],
					sharp: sharp.versions.sharp,
					vips: sharp.versions.vips,
					journey: test.info().title,
					images: images.map((img, i) => ({
						...img.identity(),
						unknownLength: true,
						verified: !captures || i === 0,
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
				checkSeedreamMemory(route, measurements);
			} finally {
				await provider.stop();
				await studio?.stop();
				await bounds.remove();
				await rm(directory, { force: true, recursive: true });
			}
		},
	);
}

test("Seedream production Save preserves an original beside an identical legacy request", async ({
	page,
}) => {
	test.setTimeout(90_000);
	const directory = await createOwnerDirectory();
	const provider = await seedreamProvider("twins");
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		// Keep the first poll in the future until the candidate restarts with a live clock.
		const frozen = { ...provider.env, SILUET_TEST_PROVIDER_FIXED_TIME: String(Date.now()) };
		studio = await startStudio(directory, "0", false, frozen, ordinary);
		const { origin, port } = studio.origin;
		const outbound = await restrictToStudio(page, () => origin);
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		const legacy = await provider.queue(page, origin, 0);
		await studio.stop();
		studio = undefined;
		expect(
			provider.requests
				.map(({ path }) => path)
				.filter(
					(path) =>
						path === "/poyo/submit" || path.startsWith("/poyo/status/") || path === "/media/image",
				),
		).toEqual(["/poyo/submit"]);

		studio = await startStudio(directory, port, false, provider.env);
		await legacy.replay();
		const marked = await provider.queue(page, origin, 1);
		expect(marked.jobId).not.toBe(legacy.jobId);
		await expect
			.poll(() => provider.images.map((image) => image.sent()), { timeout: 30_000 })
			.toEqual(provider.images.map((image) => image.heldBytes));
		for (const image of provider.images) image.release.resolve();
		await page.goto(`${origin}/jobs`);
		const unsupported = "Original saved · Preview unavailable · Unsupported dimensions";
		await expect(page.locator(`#job-${legacy.jobId}-library`)).toHaveText(
			"Not saved · this image is outside the Gallery profile",
			{ timeout: 30_000 },
		);
		await expect(page.locator(`#job-${marked.jobId}-library`)).toHaveText(unsupported, {
			timeout: 30_000,
		});
		await removeFixtureKey(page, origin);
		const count = provider.goOffline();
		await exportUnchecked(
			page,
			origin,
			directory,
			marked.jobId,
			provider.images[1].identity(),
			unsupported,
		);
		await page.goto(`${origin}/jobs/${legacy.jobId}`);
		await expect(page.locator(`#job-${legacy.jobId}-library`)).toHaveText(
			"Not saved · this image is outside the Gallery profile",
		);
		await expect(page.getByRole("list", { name: "Original files" })).toHaveCount(0);
		await studio.stop();
		studio = undefined;
		expect(provider.requests).toHaveLength(count);
		expect(outbound).toEqual([]);
		await provider.checkClaims(directory, [legacy.jobId, marked.jobId]);
	} finally {
		await provider.stop();
		await studio?.stop();
		await rm(directory, { force: true, recursive: true });
	}
});
