import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import {
	happyWanControl,
	happyWanControlKey,
	reportHappyWan,
} from "../../scripts/gallery/happywan-measurement";
import { rssUnit } from "../../scripts/gallery/text-frame-measurement";
import type { ImageJob } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import { hasOriginalClaim } from "../../src/lib/server/services/queue/contracts/original-claim";
import { reviewIdV4, tokenFormat } from "../../src/lib/server/services/queue/review-signature";
import { createDerivedVideoDraft } from "../../src/lib/shared/video-studio/derived-video";
import { generateGalleryBounds } from "../fixtures/gallery-bounds";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { poyoVideoProvider, task } from "../fixtures/poyo-video";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { happyWanClips } from "../fixtures/video/happywan";
import { writeTextFrameClip } from "../fixtures/video/text-frame-mp4";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest, signedInPage } from "./owner-session";
import { loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";
import { publishDelivery } from "./text-frame-delivery-fixture";
import { deliveryLoad } from "./text-frame-delivery-load";
import { originalVideo } from "./text-frame-original";
import { peakEnv, peakPath, readPeak } from "./text-frame-studio";
import { verifyGalleryTab } from "./text-frame-tab";
import { ordinaryBuild } from "./wide-qualification";

test.skip(!process.env.SILUET_HAPPYWAN_PASSED, "Run the guarded HappyWan measurement suite.");
const { model, provider } = happyWanControlKey;
const poyo = provider === "poyo";
const key = poyo ? providerFixtureKeys.poyo : providerFixtureKeys.restricted;

async function queueControl(page: Page, origin: string) {
	await connectProvider(page, origin, provider, key);
	const post = (path: string, data: unknown) =>
		ownerRequest(page).post(origin + path, { data, headers: { origin } });
	if (!poyo) expect((await post("/providers/inventory", { scope: "video" })).ok()).toBe(true);
	const draft = createDerivedVideoDraft(happyWanControl(), "A cloud crosses a lake.");
	draft.options.duration = 45;
	const input = {
		batch: { composer: crypto.randomUUID(), revision: 0, attachments: [] },
		operationKey: happyWanControlKey,
		draft,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	const review = await post("/video/review", input);
	expect(review.ok()).toBe(true);
	const reviewed = await review.json();
	expect(reviewed.blockers).toEqual([]);
	expect(reviewed.token).toMatch(tokenFormat);
	const start = performance.now();
	const queued = await post("/video/queue", {
		...input,
		batch: { ...input.batch, terms: reviewed.batch.terms, acceptUploadCost: false },
		token: reviewed.token,
		acceptUnknown: true,
		...(poyo ? { acknowledgeD4: true } : { acceptTerms: true }),
	});
	expect(queued.ok()).toBe(true);
	const { jobId } = await queued.json();
	expect(jobId).toBe(reviewed.token.split(".")[0]);
	await page.goto(`${origin}/jobs/${jobId}`);
	await expect(page.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
		"href",
		`/gallery/${jobId}`,
		{ timeout: 30_000 },
	);
	return { id: String(jobId), saveElapsedMs: performance.now() - start };
}

async function resume(page: Page) {
	const session = await signedInPage(page, "resume", "/owner/resume", {}, "key");
	expect(session.status).toBe(200);
	return session.body.bearer;
}

test(`${provider} HappyWan 46 s control measures automatic Save and offline four-stream and mixed delivery`, async ({
	page,
}) => {
	test.setTimeout(240_000);
	const scratch = await createOwnerDirectory("siluet-happywan-control-");
	const directory = join(scratch, "studio");
	const path = join(scratch, "control.mp4");
	const submissions: unknown[] = [];
	const respond = poyo
		? poyoVideoProvider(Bun.file(path), submissions)
		: seedanceProvider(
				Bun.file(path),
				async (request) => {
					const body = await request.json();
					submissions.push(body);
					return body.client_business_id;
				},
				model,
			);
	let offline = false;
	const fixture = startProviderFixtures((request, route) =>
		offline ? new Response(null, { status: 503 }) : respond(request, route),
	);
	const env = { ...fixture.env, XDG_CACHE_HOME: join(scratch, "cache") };
	const startControl = async (port: string, measure = false) =>
		startStudio(
			directory,
			port,
			false,
			measure ? peakEnv(directory, env) : env,
			await ordinaryBuild(),
		);
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		const video = await writeTextFrameClip(path, happyWanClips.control);
		const unit = await rssUnit();
		await mkdir(directory, { mode: 0o700 });
		server = await startControl("0", true);
		const { origin, port } = server.origin;
		const external: string[] = [];
		await page.route("**/*", (route) => {
			const url = new URL(route.request().url());
			if (url.origin === origin) return route.continue();
			external.push(url.origin);
			return route.abort();
		});
		await claimOwner(page, server, crypto.randomUUID());
		const { id, saveElapsedMs } = await queueControl(page, origin);
		await server.stop();
		server = undefined;
		const savePeak = await readPeak(directory, unit);
		const db = await openInstallation(directory);
		try {
			const job = await db.use((tx) =>
				tx.get<ImageJob>(sql`SELECT * FROM image_job WHERE id=${id}`),
			);
			if (!job?.contract) throw Error("Missing control contract.");
			expect(job.id).toMatch(reviewIdV4);
			expect(JSON.parse(job.contract)).toMatchObject({
				operationKey: happyWanControlKey,
				rowDigest: happyWanControl().contract,
			});
			expect(hasOriginalClaim(job)).toBe(false);
		} finally {
			await db.close();
		}

		expect(submissions[0]).not.toHaveProperty("client_business_id");
		expect(submissions).toEqual([
			poyo
				? {
						model,
						input: {
							duration: 45,
							resolution: "1080p",
							aspect_ratio: "16:9",
							generate_audio: true,
							return_last_frame: false,
							output_format: "mp4",
							reference_task_type: "auto",
							prompt: "A cloud crosses a lake.",
						},
					}
				: expect.objectContaining({ model, duration: 45, resolution: "1080p", ratio: "16:9" }),
		]);
		expect(
			fixture.requests.filter(
				({ path }) =>
					!(poyo ? ["/poyo/balance"] : ["/toapis/models", "/toapis/video-models"]).includes(path),
			),
		).toEqual([
			{ path: poyo ? "/poyo/submit" : "/toapis/video-submit", method: "POST", key },
			{ path: poyo ? `/poyo/status/${task}` : "/toapis/video-status/clip_1", method: "GET", key },
			{ path: "/media/video", method: "GET", key: null },
		]);
		const outbound = fixture.requests.length;
		offline = true;
		const media = (id: string) => `${origin}/gallery/${id}/media`;
		server = await startControl(port);
		await page.goto(`${origin}/gallery/${id}`);
		await expect(await loadSavedVideo(page)).toBeVisible();
		await originalVideo(path, media(id), await resume(page), origin);
		await server.stop();
		server = undefined;
		expect(fixture.requests).toHaveLength(outbound);
		await reportHappyWan("automaticSave", "control", video, savePeak, { saveElapsedMs });

		// Read the actual saved original in each fresh process. Only the scripted readers
		// should contribute to the peak, so suppress the Gallery's own tile requests.
		const tile = (url: URL) => url.pathname.endsWith("/thumbnail");
		await page.route(tile, (route) => route.abort());

		const measure = async (images: Awaited<ReturnType<typeof publishDelivery>>["images"]) => {
			const scenario = images.length ? "mixedDelivery" : "videoDelivery";
			await rm(peakPath(directory));
			server = await startControl(port, true);
			await page.goto(`${origin}/gallery`);
			const cap = page.locator("[data-read-cap]");
			await expect(cap).toHaveAttribute("data-read-cap", String(594 * 1024 * 1024));
			const readCap = Number(await cap.getAttribute("data-read-cap"));
			const observed = await deliveryLoad(
				{ ...video, url: media(id) },
				images.map((image) => ({ ...image, url: media(image.id) })),
				await resume(page),
				readCap,
			);
			await server.stop();
			server = undefined;
			expect(fixture.requests).toHaveLength(outbound);
			await reportHappyWan(scenario, "control", video, await readPeak(directory, unit), {
				images: images.map(({ bytes, sha256 }) => ({ bytes, sha256 })),
				readCap,
				...observed,
			});
		};
		await measure([]);

		const bounds = await generateGalleryBounds(["png67"]);
		// Three additional copies let the tab exercise its queue alongside the saved item.
		const extra = await publishDelivery(
			directory,
			path,
			model,
			video,
			bounds.files.png67,
			3,
			provider,
		).finally(bounds.remove);
		await measure(extra.images);
		await page.unroute(tile);
		server = await startControl(port);
		await verifyGalleryTab(
			page,
			origin,
			extra.images.map(({ id }) => id),
			[id, ...extra.videos],
		);
		await server.stop();
		server = undefined;
		expect(fixture.requests).toHaveLength(outbound);
		expect(external).toEqual([]);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(scratch, { recursive: true, force: true });
	}
});
