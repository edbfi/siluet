import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { measureAuto, measureFluxAuto } from "../fixtures/video/text-frame-candidate";
import { allMaxima } from "../fixtures/video/text-frame-cases";
import { writeTextFrameClip } from "../fixtures/video/text-frame-mp4";
import { test } from "./studio-test";
import { clipProvider, connectVideo, queueClip } from "./text-frame-studio";

test.skip(process.env.SILUET_G14C_SAVE_BUDGET !== "1", "Runs with the dedicated G14c Save checks.");

// The ordinary pass already exercises the shared transfer retry. Check the frame on each candidate.
for (const shortBody of measureAuto ? [false] : [false, true])
	test(`G14c ${shortBody ? "short transfer enables only Retry download" : "complete adjacent frame stays held"}`, async ({
		page,
	}) => {
		test.setTimeout(220_000);
		const scratch = await createOwnerDirectory("siluet-text-refusal-");
		const directory = join(scratch, "studio");
		const rejected = join(scratch, "refusal.mp4");
		const valid = join(scratch, "valid.mp4");
		const provider = clipProvider(rejected);
		const scenario = allMaxima(measureFluxAuto ? "flux-3/text-to-video" : "seedance-2");
		let server: Awaited<ReturnType<typeof connectVideo>>["server"] | undefined;
		try {
			const shape = { ...scenario.shape, seconds: 1, fps: 24 as const };
			if (shortBody) {
				await writeTextFrameClip(valid, shape, { bytes: 32 * 1024 });
				const full = await readFile(valid);
				await writeFile(rejected, full.subarray(0, -1));
			} else if (measureFluxAuto) {
				// The nearest taller authored frame at 2,176 px wide is 960 px high.
				await writeTextFrameClip(
					rejected,
					{ ...shape, height: 960, fps: 60 },
					{ bytes: 32 * 1024, moovBytes: 4 * 1024 },
				);
			} else {
				await writeTextFrameClip(rejected, { ...shape, width: 2208 }, { bytes: 32 * 1024 });
			}
			({ server } = await connectVideo(page, directory, provider));
			const origin = server.origin.origin;
			const { jobId } = await queueClip(page, origin, scenario);
			await page.goto(`${origin}/jobs/${jobId}`);
			await expect(
				page.locator(`[data-library="${shortBody ? "failed" : "unsupported"}"]`),
			).toBeVisible({ timeout: shortBody ? 175_000 : 25_000 });
			const open = page.getByRole("link", { name: "Open saved video" });
			await expect(open).toHaveCount(0);
			const retry = page.getByRole("button", { name: "Retry download" });
			if (shortBody) {
				provider.deliver(valid);
				await retry.click();
				await expect(open).toBeVisible({ timeout: 25_000 });
			} else {
				await expect(retry).toHaveCount(0);
				await page.reload();
				await expect(page.locator('[data-library="unsupported"]')).toBeVisible();
				await expect(open).toHaveCount(0);
			}
			await server.stop();
			server = undefined;
			expect(provider.requests.filter(({ path }) => path === "/poyo/submit")).toHaveLength(1);
			expect(provider.requests.filter(({ path }) => path === "/media/video")).toHaveLength(
				shortBody ? 4 : 1,
			);
		} finally {
			await server?.stop();
			await provider.stop();
			await rm(scratch, { recursive: true, force: true });
		}
	});
