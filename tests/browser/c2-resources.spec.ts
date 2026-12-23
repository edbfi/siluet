import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { reportC2 } from "../../scripts/gallery/c2-measurement";
import { rssUnit } from "../../scripts/gallery/text-frame-measurement";
import { c2Key } from "../../src/lib/server/providers/poyo/c2-qualification";
import { writeBundledPricing } from "../fixtures/derived-pricing";
import { generateGalleryBounds } from "../fixtures/gallery-bounds";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { writeC2Measurement } from "../fixtures/video/c2-measurement";
import { startStudio } from "./built-studio";
import { c2Build, c2Provider, checkC2Claim, queueC2 } from "./c2-studio";
import { claimOwner, connectProvider, signedInPage } from "./owner-session";
import { test } from "./studio-test";
import { publishDelivery } from "./text-frame-delivery-fixture";
import { deliveryLoad } from "./text-frame-delivery-load";
import { originalVideo } from "./text-frame-original";
import { peakEnv, readPeak } from "./text-frame-studio";
import { verifyGalleryTab } from "./text-frame-tab";

test.skip(!process.env.SILUET_C2_BUILD, "Run prepare-c2-build.ts first.");

for (const kind of ["control", "maxima", "slices"] as const) {
	test(`C2 ${kind} automatic Save and offline restart`, async ({ page }) => {
		test.setTimeout(120_000);
		const scratch = await createOwnerDirectory("siluet-c2-save-");
		const directory = join(scratch, "studio");
		const path = join(scratch, "video.mp4");
		const provider = c2Provider(path);
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			const fixture = await writeC2Measurement(path, kind);
			const unit = await rssUnit();
			await mkdir(directory, { mode: 0o700 });
			const env = { ...provider.env, XDG_CACHE_HOME: join(scratch, "cache") };
			await writeBundledPricing(env.XDG_CACHE_HOME);
			server = await startStudio(directory, "0", false, peakEnv(directory, env), c2Build);
			const { origin, port } = server.origin;
			await claimOwner(page, server, crypto.randomUUID());
			await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
			const { id, saveElapsedMs } = await queueC2(page, origin, "measurement");
			await server.stop();
			server = undefined;
			provider.checkSubmission();
			expect(provider.requests.filter(({ path }) => path === "/media/video")).toHaveLength(1);
			const peak = await readPeak(directory, unit);
			await checkC2Claim(directory, id);
			const outbound = provider.requests.length;
			provider.goOffline();
			server = await startStudio(directory, port, false, env, c2Build);
			await page.goto(`${origin}/gallery`);
			await expect(
				page.getByRole("link", { name: new RegExp(`^Video ${id.slice(0, 8)}`) }),
			).toBeVisible();
			const resumed = await signedInPage(page, "resume", "/owner/resume", {}, "key");
			expect(resumed.status).toBe(200);
			await originalVideo(path, `${origin}/gallery/${id}/media`, resumed.body.bearer, origin);
			await server.stop();
			server = undefined;
			expect(provider.requests).toHaveLength(outbound);
			await reportC2("automaticSave", fixture, peak, { saveElapsedMs });
		} finally {
			await server?.stop();
			await provider.stop();
			await rm(scratch, { recursive: true, force: true });
		}
	});
}

test.describe("C2 delivery", () => {
	let bounds: Awaited<ReturnType<typeof generateGalleryBounds<"png67">>>;
	test.beforeAll(async () => {
		test.setTimeout(120_000);
		bounds = await generateGalleryBounds(["png67"]);
	});
	test.afterAll(async () => {
		await bounds?.remove();
	});

	for (const kind of ["control", "maxima"] as const)
		for (const load of ["videoDelivery", "mixedDelivery", "tab"] as const) {
			if (kind === "control" && load === "tab") continue;
			test(`${kind} ${load}`, async ({ page }) => {
				test.setTimeout(150_000);
				const scratch = await createOwnerDirectory("siluet-c2-delivery-");
				const directory = join(scratch, "studio");
				const path = join(scratch, "clip.mp4");
				const provider = c2Provider(path);
				provider.goOffline();
				let server: Awaited<ReturnType<typeof startStudio>> | undefined;
				try {
					const video = await writeC2Measurement(path, kind);
					const { id, videos, images } = await publishDelivery(
						directory,
						path,
						c2Key.model,
						video,
						load === "videoDelivery" ? undefined : bounds.files.png67,
						load === "tab" ? 4 : 1,
					);
					const unit = await rssUnit();
					server = await startStudio(
						directory,
						"0",
						false,
						peakEnv(directory, provider.env),
						c2Build,
					);
					const session = await claimOwner(page, server, crypto.randomUUID());
					const { origin } = server.origin;
					if (load === "tab") {
						await verifyGalleryTab(
							page,
							origin,
							images.map((image) => image.id),
							videos,
							"original",
						);
					} else {
						await page.route(
							(url) => url.pathname.endsWith("/thumbnail"),
							(route) => route.abort(),
						);
						await page.goto(`${origin}/gallery`);
						const cap = page.locator("[data-read-cap]");
						await expect(cap).toHaveAttribute("data-read-cap", String(594 * 1024 * 1024));
						const readCap = Number(await cap.getAttribute("data-read-cap"));
						const media = (id: string) => `${origin}/gallery/${id}/media`;
						const observed = await deliveryLoad(
							{ ...video, url: media(id) },
							images.map((image) => ({ ...image, url: media(image.id) })),
							session.bearer,
							readCap,
						);
						await server.stop();
						server = undefined;
						await reportC2(load, video, await readPeak(directory, unit), {
							images: images.map(({ bytes, sha256 }) => ({ bytes, sha256 })),
							readCap,
							...observed,
						});
					}
					expect(provider.requests).toHaveLength(0);
				} finally {
					await server?.stop();
					await provider.stop();
					await rm(scratch, { recursive: true, force: true });
				}
			});
		}
});
