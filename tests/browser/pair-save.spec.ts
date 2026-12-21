import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { rssUnit } from "../../scripts/gallery/text-frame-measurement";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { pairJpegPins } from "../fixtures/video/pair-jpegs";
import { fileIdentity } from "../fixtures/video/text-frame-mp4";
import { restrictToStudio } from "./gallery-capture-session";
import { claimOwner, ownerRequest, signInOwner } from "./owner-session";
import { checkSave, queueSave, type SavedFile, saveProvider } from "./pair-save-fixture";
import { loadSavedVideo, playAfterSeek } from "./saved-video-playback";
import { test } from "./studio-test";
import { peakEnv, peakPath, readPeak } from "./text-frame-studio";
import { saveVideo } from "./wide-mixed-transfers";
import { pairBuild, wideRun } from "./wide-qualification";

test.skip(process.platform !== "linux", "Pair Save requires Linux /proc");
test.skip(process.env.SILUET_PAIR_SAVE !== "1", "Guarded pair Save qualification only");
test.skip(({ browserName }) => browserName !== "chromium", "Match the wide Save control");

for (const build of ["shared-video", "pair-candidate"] as const) {
	for (const mode of ["landscape", "portrait"] as const) {
		test(`HappyWan Save ${build} ${mode}`, async ({ page, browser }) => {
			test.setTimeout(120_000);
			const paired = build === "pair-candidate";
			const { single, pair } = await pairBuild();
			const { startStudio, sample, reportWide } = await wideRun(browser);
			const { result, browserRSS } = await sample(async () =>
				measureSave(page, startStudio, paired ? pair : single, mode, paired),
			);
			expect(result.calls).toEqual({ submits: 1, status: 1, downloads: paired ? 2 : 1 });
			expect(result.statusWaitMs).toBeGreaterThan(0);
			expect(result.publicationMs).toBeGreaterThan(0);
			await reportWide("GALLERY-PAIR-SAVE", { build, mode, ...result, browserRSS });
		});
	}
}

test("HappyWan cold thumbnail from the maximum JPEG", async ({ page, browser }) => {
	test.setTimeout(120_000);
	const { pair } = await pairBuild();
	const { startStudio, sample, reportWide } = await wideRun(browser);
	const { result, browserRSS } = await sample(() =>
		measureSave(page, startStudio, pair, "landscape", true, true),
	);
	await reportWide("GALLERY-PAIR-THUMBNAIL", {
		build: "pair-candidate",
		mode: "landscape",
		...result,
		browserRSS,
	});
});

async function coldThumbnail(
	page: Page,
	origin: string,
	id: string,
	revision: string,
	path: string,
) {
	// This server has never opened the Gallery. No retained header, no grid prefetch.
	expect(await Bun.file(path).exists()).toBe(false);
	const response = await ownerRequest(page).get(`${origin}/gallery/${id}/thumbnail/2/${revision}`, {
		headers: { origin },
	});
	expect(response.status()).toBe(200);
	expect(response.headers()).toMatchObject({
		"content-type": "image/webp",
		"x-siluet-revision": revision,
	});
	const body = await response.body();
	const shape = await page.evaluate(async (data) => {
		const image = await createImageBitmap(
			new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "image/webp" }),
		);
		try {
			return [image.width, image.height];
		} finally {
			image.close();
		}
	}, body.toString("base64"));
	expect(shape).toEqual([640, 480]);
	const timing = await Bun.file(path).json();
	expect(timing).toMatchObject({ id, revision, webpBytes: body.length });
	const { thumbnailWaitMs, readWaitMs, verificationWaitMs, generationMs, webpBytes } = timing;
	return { thumbnailWaitMs, readWaitMs, verificationWaitMs, generationMs, webpBytes };
}

async function reopen(
	page: Page,
	origin: string,
	id: string,
	revisions: string[],
	files: SavedFile[],
	shape: { width: number; height: number },
) {
	await page.goto(`${origin}/settings/providers/toapis`);
	await expect(page.getByText("No key is saved.", { exact: true })).toBeVisible();
	const path = `/gallery/${id}`;
	const paired = files.length === 2;
	const poster = `${origin}${path}/poster${paired ? `/1/${revisions[0]}` : ""}`;
	const posted = page.waitForResponse((r) => r.request().method() === "POST" && r.url() === poster);
	await page.goto(origin + path);
	if (paired) {
		const still = page.getByAltText("Saved last frame");
		await expect
			.poll(() => still.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]))
			.toEqual([shape.width, shape.height]);
	}
	const player = await loadSavedVideo(page);
	await expect(player).toHaveAttribute(
		"src",
		`${path}/playback${paired ? `/1/${revisions[0]}` : ""}`,
	);
	await playAfterSeek(player, 1);
	// Include the detached decoder and completed poster write in both peaks.
	const posterStatus = (await posted).status();
	expect(posterStatus).toBe(204);
	for (const [index, file] of files.entries()) {
		const label = index ? "last frame" : "video";
		const link = page.getByRole("link", { name: `Download ${label}`, exact: true });
		const suffix = paired ? `/${index + 1}/${revisions[index]}` : "";
		await expect(link).toHaveAttribute("href", `${path}/media${suffix}?download=1`);
		const [download] = await Promise.all([page.waitForEvent("download"), link.press("Enter")]);
		expect(await fileIdentity(await download.path())).toEqual(file);
	}
	return posterStatus;
}

async function measureSave(
	page: Page,
	startStudio: Awaited<ReturnType<typeof wideRun>>["startStudio"],
	archive: string,
	mode: "landscape" | "portrait",
	paired: boolean,
	cold = false,
) {
	const unit = await rssUnit();
	const scratch = await createOwnerDirectory("siluet-pair-");
	const directory = join(scratch, "studio");
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	let provider: ReturnType<typeof saveProvider> | undefined;
	try {
		const { fixture, video, file } = await saveVideo(join(scratch, "input.mp4"), mode, "pair_wide");
		expect(video.identity()).toEqual({ size: fixture.bytes, sha256: video.expectedSha256 });
		const files = [{ bytes: fixture.bytes, sha256: fixture.sha256 }];
		const jpeg = cold ? "maximum" : mode;
		const frame = paired ? pairJpegPins[jpeg] : null;
		let image: Bun.BunFile | null = null;
		if (frame) {
			const root = process.env.SILUET_PAIR_JPEGS;
			if (!root) throw new Error("Missing guarded pair JPEG fixtures.");
			const path = join(root, `${jpeg}.jpg`);
			const identity = await fileIdentity(path);
			expect(identity).toEqual({ bytes: frame.bytes, sha256: frame.sha256 });
			if (!cold) expect(fixture).toMatchObject({ width: frame.width, height: frame.height });
			files.push(identity);
			image = Bun.file(path);
		}
		await mkdir(directory, { mode: 0o700 });
		provider = saveProvider(file, image);
		const env = peakEnv(directory, { ...provider.env, XDG_CACHE_HOME: join(scratch, "cache") });
		studio = await startStudio(directory, "0", false, env, archive);
		let { origin } = studio.origin;
		const outbound = await restrictToStudio(page, () => origin);
		const password = crypto.randomUUID();
		await claimOwner(page, studio, password);
		const job = await queueSave(page, origin, mode, paired);
		await page.goto(`${origin}/jobs/${job.id}`);
		const timeout = 30_000;
		if (paired) {
			const refresh = page.getByRole("button", { name: "Refresh status", exact: true });
			await expect(refresh).toBeEnabled({ timeout });
			expect(provider.statusAt()).toBe(0);
			await refresh.press("Enter");
			await expect(page.getByRole("list", { name: "Original files" }).locator("legend")).toHaveText(
				[
					"File 1 · Video · Original saved · Verified",
					"File 2 · Last frame · Original saved · Verified",
				],
				{ timeout },
			);
		} else {
			await expect(page.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
				"href",
				`/gallery/${job.id}`,
				{ timeout },
			);
		}
		const savedAt = performance.now();
		const saveElapsedMs = savedAt - job.queuedAt;
		const statusWaitMs = provider.statusAt() - job.queuedAt;
		const publicationMs = savedAt - provider.statusAt();
		const calls = provider.goOffline(job.settings);
		const requests = provider.requests.length;
		ownerRequest(page).reset();
		await page.goto("about:blank");
		await studio.stop();
		studio = undefined;
		const serverPeakBytes = await readPeak(directory, unit);
		await rm(peakPath(directory));
		const revisions = await checkSave(archive, directory, job, files);

		const path = join(scratch, "cold-thumbnail.json");
		const offlineEnv = cold ? { ...env, SILUET_PAIR_THUMBNAIL_TIMING: path } : env;
		studio = await startStudio(directory, "0", false, offlineEnv, archive);
		origin = studio.origin.origin;
		const start = performance.now();
		await signInOwner(page, origin, password);
		const thumbnail = cold
			? await coldThumbnail(page, origin, job.id, revisions[1], path)
			: undefined;
		const posterStatus = await reopen(page, origin, job.id, revisions, files, frame ?? fixture);
		const offlineElapsedMs = performance.now() - start;
		await page.goto("about:blank");
		await studio.stop();
		studio = undefined;
		const offlinePeakBytes = await readPeak(directory, unit);
		expect(provider.requests).toHaveLength(requests);
		expect(outbound).toEqual([]);
		return {
			fixture,
			frame,
			thumbnail,
			calls,
			viewing: "frame presented",
			posterStatus,
			statusTrigger: paired ? "manual-refresh" : "automatic",
			unit,
			serverPeakBytes,
			offlinePeakBytes,
			saveElapsedMs,
			statusWaitMs,
			publicationMs,
			offlineElapsedMs,
		};
	} finally {
		await studio?.stop();
		await provider?.stop();
		await rm(scratch, { force: true, recursive: true });
	}
}
