import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { rssUnit } from "../../scripts/gallery/text-frame-measurement";
import { openInstallation } from "../../src/lib/server/db/installation";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { poyoVideoProvider, task } from "../fixtures/poyo-video";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { restrictToStudio } from "./gallery-capture-session";
import { verifiedH3 } from "./h3-library";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { test } from "./studio-test";
import { peakEnv, readPeak } from "./text-frame-studio";
import { checkWideClaims, queueWide, saveVideo, wideCalls } from "./wide-mixed-transfers";
import { wideBuild, wideRun } from "./wide-qualification";

test.skip(process.platform !== "linux", "Wide measurements require Linux /proc");
test.skip(process.env.SILUET_WIDE_SAVE !== "1", "Guarded wide Save qualification only");
test.skip(({ browserName }) => browserName !== "chromium", "Match the HappyWan Save control");

for (const mode of ["landscape", "portrait"] as const) {
	test(`Wide automatic Save ${mode}`, async ({ page, browser }) => {
		test.setTimeout(120_000);
		page.setDefaultTimeout(30_000);
		const build = "shared-video";
		const archive = await wideBuild(build);
		const { startStudio, reportWide } = await wideRun(browser);
		const unit = await rssUnit();
		const scratch = await createOwnerDirectory();
		const directory = join(scratch, "studio");
		let provider: ReturnType<typeof startProviderFixtures> | undefined;
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			const { fixture, video, file } = await saveVideo(join(scratch, "input.mp4"), mode, task);
			const submissions: unknown[] = [];
			const respond = poyoVideoProvider(file, submissions);
			let offline = false;
			provider = startProviderFixtures((request, route) =>
				offline ? new Response(null, { status: 503 }) : respond(request, route),
			);
			const cache = join(scratch, "cache");
			await writeBundledPricing(cache);
			const env = { ...provider.env, XDG_CACHE_HOME: cache };
			await mkdir(directory, { mode: 0o700 });
			studio = await startStudio(directory, "0", false, peakEnv(directory, env), archive);
			let { origin } = studio.origin;
			const outbound = await restrictToStudio(page, () => origin);
			const password = crypto.randomUUID();
			await claimOwner(page, studio, password);
			await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);

			const job = await queueWide(page, origin, video, "isolated");
			await page.goto(`${origin}/jobs/${job.jobId}`);
			await expect(page.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
				"href",
				`/gallery/${job.jobId}`,
				{ timeout: 30_000 },
			);
			const saveElapsedMs = performance.now() - job.queuedAt;
			await studio.stop();
			studio = undefined;
			const serverPeakBytes = await readPeak(directory, unit);
			offline = true;
			const requests = provider.requests.length;
			const calls = wideCalls(provider.requests);
			expect(submissions).toEqual([video.post]);
			const key = providerFixtureKeys.poyo;
			expect(provider.requests.filter(({ path }) => path !== "/poyo/balance")).toEqual([
				{ path: "/poyo/submit", method: "POST", key },
				{ path: `/poyo/status/${task}`, method: "GET", key },
				{ path: "/media/video", method: "GET", key: null },
			]);
			expect(calls.balance).toBe(3);
			ownerRequest(page).reset();
			await page.goto("about:blank");
			const db = await openInstallation(directory);
			try {
				await providerStore(db).remove("poyo");
			} finally {
				await db.close();
			}
			await checkWideClaims(directory, [video], [job]);

			studio = await startStudio(directory, "0", false, env, await wideBuild(build));
			origin = studio.origin.origin;
			await signInOwner(page, origin, password);
			await page.goto(`${origin}/settings/providers/poyo`);
			await expect(page.getByText("No key is saved.", { exact: true })).toBeVisible();
			await job.replay(origin);
			const viewing = await verifiedH3(page, origin, directory, job.jobId, video);
			expect(viewing).toBe("frame presented");
			await page.goto("about:blank");
			await studio.stop();
			studio = undefined;
			expect(provider.requests).toHaveLength(requests);
			expect(outbound).toEqual([]);
			await reportWide("GALLERY-WIDE-SAVE", {
				build,
				mode,
				fixture,
				calls,
				viewing,
				saveElapsedMs,
				unit,
				serverPeakBytes,
			});
		} finally {
			await provider?.stop();
			await studio?.stop();
			await rm(scratch, { force: true, recursive: true });
		}
	});
}
