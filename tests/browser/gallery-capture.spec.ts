import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { report } from "../../scripts/gallery/measure-video-save";
import { rssUnit, runner } from "../../scripts/gallery/text-frame-measurement";
import { createSeedreamDraft } from "../../src/lib/shared/image-studio/seedream";
import { h3MaxOperation } from "../../src/lib/shared/media-catalog/registry";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { recordBrowserMemory } from "./browser-memory";
import { startStudio } from "./built-studio";
import { captureProvider, captureTrial } from "./gallery-capture-fixture";
import { removeFixtureKey, restrictToStudio } from "./gallery-capture-session";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { test } from "./studio-test";
import { peakEnv, peakPath, readPeak } from "./text-frame-studio";

const build = process.env.SILUET_CAPTURE_FIXTURE_BUILD;
test.skip(!build, "Run prepare-capture-fixture-build.ts for the offline capture trial.");

async function queue(page: Page, origin: string, kind: "image" | "video") {
	const prompt = "Birds over a quiet lake.";
	const input = {
		count: 1,
		retryLimit: 0,
		...(kind === "image"
			? { draft: { ...createSeedreamDraft("poyo"), prompt }, acceptUnknown: false }
			: {
					draft: { prompt, duration: 5, resolution: "768p", aspect_ratio: "16:9" },
					operationKey: h3MaxOperation.key,
					acceptTerms: false,
				}),
	};
	const post = (path: string, data: unknown) =>
		ownerRequest(page).post(`${origin}/${kind}/${path}`, { data, headers: { origin } });
	const review = await (await post("review", input)).json();
	expect(review.token).toBeTruthy();
	const consent =
		kind === "image" ? { acceptUnknown: review.requiresConsent } : { acceptTerms: true };
	const queued = await post("queue", { ...input, ...consent, token: review.token });
	expect(queued.status()).toBe(200);
	const { jobId } = await queued.json();
	expect(jobId).toMatch(/^[a-f0-9-]{36}$/);
	return String(jobId);
}

async function digest(path: string) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest("hex");
}

test("Jobs exports three unknown-length originals at the capture limit after restart without a key", async ({
	page,
	browserName,
}) => {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const provider = await captureProvider();
	const env = peakEnv(directory, provider.env);
	const unit = await rssUnit();
	const password = crypto.randomUUID();
	const status = "Original saved · Preview unavailable · File too large for preview";
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	const start = () => startStudio(directory, "0", false, env, build);
	const requests: string[] = [];
	try {
		studio = await start();
		let { origin } = studio.origin;
		const outbound = await restrictToStudio(page, () => origin);
		page.on("request", (request) => {
			const path = new URL(request.url()).pathname;
			if (
				path.includes("/original/") ||
				(path.startsWith("/gallery/") && path !== "/gallery/__data.json")
			)
				requests.push(`${request.method()} ${path}`);
		});
		await claimOwner(page, studio, password);
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		const started = performance.now();
		const ids = {
			image: await queue(page, origin, "image"),
			second: await queue(page, origin, "image"),
			video: await queue(page, origin, "video"),
		};
		await page.goto(`${origin}/jobs`);
		for (const id of Object.values(ids))
			await expect(page.locator(`#job-${id}-library`)).toHaveText(status, { timeout: 60_000 });
		const saveMs = Math.round(performance.now() - started);
		expect(provider.requests.filter((r) => r.path === "/poyo/submit")).toHaveLength(3);
		expect(
			provider.requests
				.filter((r) => r.path.startsWith("/media/"))
				.map((r) => r.path)
				.sort(),
		).toEqual(["/media/image", "/media/image", "/media/video"]);
		expect(provider.requests.some((r) => r.path === "/unexpected")).toBe(false);
		expect(new Set(provider.digests.values()).size).toBe(3);
		const captureBrowserMiB = await recordBrowserMemory();
		if (captureBrowserMiB) expect(captureBrowserMiB.length).toBeGreaterThan(0);
		await removeFixtureKey(page, origin);
		await studio.stop();
		expect(studio.diagnostics()).not.toMatch(/image-private|poyo-private|fixture-poyo-main-secret/);
		const capturePeakBytes = await readPeak(directory, unit);
		await rm(peakPath(directory));
		provider.goOffline();
		const calls = provider.requests.length;
		studio = await start();
		origin = studio.origin.origin;
		await signInOwner(page, origin, password);
		await page.goto(`${origin}/gallery`);
		await expect(page.getByText(/No saved media yet/)).toBeVisible();
		expect(requests).toEqual([]);
		const exports = join(directory, "exports");
		let count = 0;
		const exportJourneyStarted = performance.now();
		for (const kind of ["image", "second", "video"] as const) {
			const id = ids[kind];
			await page.goto(`${origin}/jobs/${id}`);
			const row = page.locator(`#job-${id}`);
			const file = row.getByRole("list", { name: "Original files" });
			await expect(file).toContainText(status);
			await expect(row).toContainText("may be unsafe");
			await expect(row.locator("img,video,a[href*='/original/'],a[href*='/gallery/']")).toHaveCount(
				0,
			);
			expect(requests).toHaveLength(count);
			await file.getByRole("button", { name: "Export on this machine" }).click();
			await expect(file).toContainText("Exported to", { timeout: 30_000 });
			const names = (await readdir(exports)).filter((name) =>
				name.startsWith(`siluet-original-${id.slice(0, 8)}-1-`),
			);
			expect(names).toHaveLength(1);
			expect(names[0]).toMatch(/\.bin$/);
			await expect(file).toContainText(names[0]);
			const path = join(exports, names[0]);
			expect((await stat(path)).size).toBe(captureTrial.bytes);
			expect(await digest(path)).toBe(provider.digests.get(kind));
			expect(requests.at(-1)).toMatch(new RegExp(`^POST /jobs/${id}/original/1/[a-f0-9]{32}$`));
			count++;
			expect(requests).toHaveLength(count);
		}
		const exportJourneyMs = Math.round(performance.now() - exportJourneyStarted);
		const journeyBrowserMiB = await recordBrowserMemory();
		if (journeyBrowserMiB) expect(journeyBrowserMiB.length).toBeGreaterThan(0);
		await page.goto("about:blank");
		await studio.stop();
		expect(studio.diagnostics()).not.toMatch(/image-private|poyo-private|fixture-poyo-main-secret/);
		studio = undefined;
		const exportPeakBytes = await readPeak(directory, unit);
		expect(capturePeakBytes).toBeGreaterThan(0);
		expect(exportPeakBytes).toBeGreaterThan(0);
		expect(provider.requests).toHaveLength(calls);
		expect(outbound).toEqual([]);
		await report(
			`gallery-capture ${JSON.stringify({
				...runner(),
				commit: process.env.GITHUB_SHA ?? null,
				browserName,
				captureTrial,
				imageBytes: 2 * captureTrial.bytes,
				videoBytes: captureTrial.bytes,
				capturePeakBytes,
				exportPeakBytes,
				captureBrowserMiB,
				journeyBrowserMiB,
				saveMs,
				exportJourneyMs,
				sha256: Object.fromEntries(provider.digests),
			})}`,
		);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
