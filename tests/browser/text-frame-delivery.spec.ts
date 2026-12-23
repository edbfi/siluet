import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { reportTextFrame, rssUnit } from "../../scripts/gallery/text-frame-measurement";
import { generateGalleryBounds } from "../fixtures/gallery-bounds";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import {
	candidateFor,
	measureAuto,
	measurementModels,
} from "../fixtures/video/text-frame-candidate";
import { allMaxima } from "../fixtures/video/text-frame-cases";
import { startStudio } from "./built-studio";
import { claimOwner } from "./owner-session";
import { test } from "./studio-test";
import { seedDelivery } from "./text-frame-delivery-fixture";
import { deliveryLoad } from "./text-frame-delivery-load";
import { buildRoot, clipProvider, peakEnv, readPeak } from "./text-frame-studio";

test.skip(
	process.env.SILUET_G14C_DELIVERY !== "1",
	"Runs during G14c delivery budget measurement.",
);
type GalleryBounds = Awaited<ReturnType<typeof generateGalleryBounds<"png67">>>;
let bounds: GalleryBounds | undefined;
test.beforeAll(async () => {
	test.setTimeout(120_000);
	bounds = await generateGalleryBounds(["png67"]);
});
test.afterAll(async () => {
	await bounds?.remove();
});

for (const model of measurementModels)
	for (const control of [true, false])
		for (const mixed of [false, true])
			test(`${model} ${control ? "ordinary control" : "widest candidate"} ${mixed ? "mixed" : "four-video"} delivery`, async ({
				page,
			}) => {
				test.setTimeout(150_000);
				const scratch = await createOwnerDirectory("siluet-text-delivery-");
				const directory = join(scratch, "studio");
				const provider = clipProvider("");
				provider.goOffline();
				let server: Awaited<ReturnType<typeof startStudio>> | undefined;
				try {
					const fixture = await seedDelivery(
						directory,
						join(scratch, "video.mp4"),
						allMaxima(model, control),
						mixed ? bounds?.files.png67 : undefined,
					);
					const unit = await rssUnit();
					server = await startStudio(
						directory,
						"0",
						false,
						peakEnv(directory, provider.env),
						buildRoot(),
					);
					const session = await claimOwner(page, server, crypto.randomUUID());
					const origin = server.origin.origin;
					// The measurement uses only the scripted real readers, not the page's tile fetches.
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
						{ ...fixture.video, url: media(fixture.id) },
						fixture.images.map((image) => ({ ...image, url: media(image.id) })),
						session.bearer,
						readCap,
					);
					await server.stop();
					server = undefined;
					await reportTextFrame(
						model,
						candidateFor(model).contract,
						mixed ? "mixedDelivery" : "videoDelivery",
						control,
						await readPeak(directory, unit),
						{
							fixture: fixture.video,
							images: fixture.images.map(({ bytes, sha256 }) => ({ bytes, sha256 })),
							readCap,
							...observed,
						},
					);
				} finally {
					await server?.stop();
					await provider.stop();
					await rm(scratch, { recursive: true, force: true });
				}
			});

// This tab boundary uses stored files directly, independent of the candidate row.
if (!measureAuto)
	test("G14c Gallery reserves real mixed downloads at the 337 MiB share boundary", async ({
		page,
	}) => {
		test.setTimeout(150_000);
		const scratch = await createOwnerDirectory("siluet-text-tab-");
		const directory = join(scratch, "studio");
		const provider = clipProvider("");
		provider.goOffline();
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			const { verifyGalleryTab } = await import("./text-frame-tab");
			const fixture = await seedDelivery(
				directory,
				join(scratch, "video.mp4"),
				allMaxima("seedance-2"),
				bounds?.files.png67,
				4,
			);
			server = await startStudio(directory, "0", false, provider.env, buildRoot());
			await claimOwner(page, server, crypto.randomUUID());
			await verifyGalleryTab(
				page,
				server.origin.origin,
				fixture.images.map(({ id }) => id),
				fixture.videos,
			);
		} finally {
			await server?.stop();
			await provider.stop();
			await rm(scratch, { recursive: true, force: true });
		}
	});
