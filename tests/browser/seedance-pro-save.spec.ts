import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { rssUnit } from "../../scripts/gallery/text-frame-measurement";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { poyoVideoProvider, task } from "../fixtures/poyo-video";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { seedanceProClips } from "../fixtures/video/seedance-pro";
import { writeWideClip } from "../fixtures/video/wide-preview";
import { storage } from "./archive-storage";
import { restrictToStudio } from "./gallery-capture-session";
import { verifiedH3 } from "./h3-library";
import { fileIdentity } from "./mixed-gallery";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { test } from "./studio-test";
import { peakEnv, readPeak } from "./text-frame-studio";
import { wideCalls } from "./wide-mixed-transfers";
import { proBuild, wideRun } from "./wide-qualification";

test.skip(process.platform !== "linux", "Wide measurements require Linux /proc");
test.skip(process.env.SILUET_WIDE_SAVE !== "1", "Guarded wide Save qualification only");
test.skip(({ browserName }) => browserName !== "chromium", "Match the HappyWan Save control");

const model = "seedance-1.0-pro";
const operation = "text-to-video";
const prompt = "Sunrise over the lake.";
const options = { duration: 10, resolution: "1080p" };
const key = providerFixtureKeys.poyo;

for (const mode of ["landscape", "portrait"] as const) {
	test(`Seedance Pro automatic Save ${mode}`, async ({ page, browser }) => {
		test.setTimeout(120_000);
		page.setDefaultTimeout(30_000);
		const archive = await proBuild();
		const { startStudio, reportWide } = await wideRun(browser);
		const unit = await rssUnit();
		// The archive opens only its own kind of directory.
		const scratch = await createOwnerDirectory("siluet-seedance-");
		const directory = join(scratch, "studio");
		let provider: ReturnType<typeof startProviderFixtures> | undefined;
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			const path = join(scratch, "input.mp4");
			const fixture = await writeWideClip(path, seedanceProClips[mode]);
			const file = Bun.file(path);
			const source = await fileIdentity(path);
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
			const start = (measured: Record<string, string>) =>
				startStudio(directory, "0", false, measured, archive, archive);
			studio = await start(peakEnv(directory, env));
			let { origin } = studio.origin;
			const outbound = await restrictToStudio(page, () => origin);
			const password = crypto.randomUUID();
			await claimOwner(page, studio, password);
			await connectProvider(page, origin, "poyo", key);

			// Match the composer work in the HappyWan automatic Save control.
			const post = async (action: "review" | "queue", data: unknown) => {
				const response = await ownerRequest(page).post(`${origin}/video/${action}`, {
					headers: { origin },
					data,
				});
				expect(response.status()).toBe(200);
				return response.json();
			};
			const batch = { composer: crypto.randomUUID(), revision: 0, attachments: [] };
			const input = {
				batch,
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
				draft: { model, operation, prompt, options },
				operationKey: { provider: "poyo", model, route: "POST /api/generate/submit", operation },
			};
			const sent = { model, input: { prompt, ...options, enable_safety_checker: false } };
			const review = await post("review", input);
			expect(review).toMatchObject({ blockers: [], preview: sent });
			const submit = {
				...input,
				batch: { ...batch, terms: review.batch.terms, acceptUploadCost: false },
				token: review.token,
			};
			const jobId: string = review.token.split(".")[0];
			const queuedAt = performance.now();
			expect(await post("queue", submit)).toEqual({ jobId });
			await page.goto(`${origin}/jobs/${jobId}`);
			await expect(page.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
				"href",
				`/gallery/${jobId}`,
				{ timeout: 30_000 },
			);
			const saveElapsedMs = performance.now() - queuedAt;
			await studio.stop();
			studio = undefined;
			const serverPeakBytes = await readPeak(directory, unit);
			offline = true;
			const requests = provider.requests.length;
			const calls = wideCalls(provider.requests);
			expect(submissions).toEqual([sent]);
			expect(provider.requests).toEqual([
				{ path: "/poyo/balance", method: "GET", key },
				{ path: "/poyo/balance", method: "GET", key },
				{ path: "/poyo/submit", method: "POST", key },
				{ path: `/poyo/status/${task}`, method: "GET", key },
				{ path: "/media/video", method: "GET", key: null },
			]);
			ownerRequest(page).reset();
			await page.goto("about:blank");
			const db = await (await storage(archive)).openInstallation(directory);
			try {
				await providerStore(db).remove("poyo");
				const [job] = await db.use((tx) =>
					tx.all(sql`SELECT binding,classification,reason,size,digest FROM image_job
						JOIN gallery_original ON job_id=id WHERE id=${jobId} AND available=1 AND candidate=0`),
				);
				expect(job).toEqual({
					binding: expect.stringMatching(/^original-shared-single-v6:[0-9a-f]{64}$/),
					classification: "verified",
					reason: null,
					size: source.size,
					digest: source.sha256,
				});
			} finally {
				await db.close();
			}

			studio = await start(env);
			origin = studio.origin.origin;
			await signInOwner(page, origin, password);
			await page.goto(`${origin}/settings/providers/poyo`);
			await expect(page.getByText("No key is saved.", { exact: true })).toBeVisible();
			expect(await post("queue", submit)).toEqual({ jobId });
			const viewing = await verifiedH3(page, origin, directory, jobId, {
				identity: () => source,
				first: Buffer.from(await file.slice(0, 32).arrayBuffer()),
				last: Buffer.from(await file.slice(source.size - 32).arrayBuffer()),
			});
			expect(viewing).toBe("frame presented");
			await page.goto("about:blank");
			await studio.stop();
			studio = undefined;
			expect(provider.requests).toHaveLength(requests);
			expect(outbound).toEqual([]);
			await reportWide("GALLERY-WIDE-SAVE", {
				build: "seedance-pro-candidate",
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
