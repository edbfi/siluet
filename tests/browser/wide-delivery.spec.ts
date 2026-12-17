import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import { report } from "../../scripts/gallery/measure-video-save";
import { rssUnit, runner } from "../../scripts/gallery/text-frame-measurement";
import { filename } from "../../src/lib/server/services/gallery/reads/files";
import { g13bBounds, galleryBoundsDirectory } from "../fixtures/gallery-bounds";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { wideClips } from "../fixtures/video/wide-preview";
import { startStudio } from "./built-studio";
import { restrictToStudio } from "./gallery-capture-session";
import { fileIdentity } from "./mixed-gallery";
import { claimOwner } from "./owner-session";
import { savedMedia } from "./saved-clip";
import { test } from "./studio-test";
import { deliveryLoad } from "./text-frame-delivery-load";
import { peakEnv, readPeak } from "./text-frame-studio";

test.skip(process.env.SILUET_WIDE_PREVIEW !== "1", "Offline wide preview qualification only");
for (const clip of wideClips.filter(({ seconds }) => seconds === 46)) {
	test(`Gallery holds four ${clip.width} × ${clip.height} video streams during a machine export`, async ({
		page,
		browserName,
		browser,
	}) => {
		test.setTimeout(120_000);
		const unit = await rssUnit();
		const directory = await createOwnerDirectory();
		const bounds = await galleryBoundsDirectory();
		const provider = startProviderFixtures();
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			const {
				files: { png67 },
			} = await bounds.generate(["png67"]);
			expect(png67.size).toBe(g13bBounds.bytes);
			const saved = await savedMedia(directory, png67, clip);
			expect(saved.clipBytes).toBe(64 * 1024 * 1024);
			const env = peakEnv(directory, provider.env);
			studio = await startStudio(directory, "0", false, {
				...env,
				BUN_OPTIONS: `${env.BUN_OPTIONS} --preload ./tests/fixtures/wide-delivery-overlap.ts`,
				SILUET_WIDE_ORIGINAL: filename(saved.clip.slice("/gallery/".length)),
			});
			const { origin } = studio.origin;
			const outbound = await restrictToStudio(page, () => origin);
			const { bearer } = await claimOwner(page, studio, crypto.randomUUID());
			const cancelled = `${directory}/wide-cancelled`;
			let exportMs = 0;
			const observed = await deliveryLoad(
				{ url: `${origin}${saved.clip}/media`, bytes: saved.clipBytes, sha256: clip.sha256 },
				[],
				bearer,
				undefined,
				async () => {
					const started = performance.now();
					const response = await page.request.post(`${origin}/gallery/${saved.image}/export`, {
						headers: { origin, authorization: `Bearer ${bearer}` },
					});
					exportMs = performance.now() - started;
					expect(response.status()).toBe(200);
					const { path } = await response.json();
					expect(await fileIdentity(path)).toEqual({ size: png67.size, sha256: png67.sha256 });
				},
				() => expect.poll(() => Bun.file(cancelled).exists()).toBe(true),
			);
			const cancelledAtBytes = Number(await Bun.file(cancelled).text());
			expect(cancelledAtBytes).toBeGreaterThan(0);
			expect(cancelledAtBytes).toBeLessThan(saved.clipBytes);
			const { overlapBytes, offsets } = await Bun.file(`${directory}/wide-overlap`).json();
			expect(overlapBytes).toBeGreaterThan(0);
			expect(overlapBytes).toBeLessThan(png67.size);
			expect(offsets).toHaveLength(4);
			for (const offset of offsets) {
				expect(offset).toBeGreaterThan(0);
				expect(offset).toBeLessThan(saved.clipBytes);
			}
			expect(observed.deliveredBytes).toBe(4 * saved.clipBytes);
			await studio.stop();
			studio = undefined;
			expect(provider.requests).toEqual([]);
			expect(outbound).toEqual([]);
			const result = {
				runner: runner(),
				commit: process.env.GITHUB_SHA ?? null,
				browserName,
				browserVersion: browser.version(),
				clip,
				cancelledAtBytes,
				...observed,
				serverPeakBytes: await readPeak(directory, unit),
				exportBytes: png67.size,
				exportSha256: png67.sha256,
				overlapBytes,
				offsets,
				exportMs,
			};
			await report(`GALLERY-WIDE-DELIVERY ${JSON.stringify(result)}`);
		} finally {
			await studio?.stop();
			await provider.stop();
			await bounds.remove();
			await rm(directory, { recursive: true, force: true });
		}
	});
}
