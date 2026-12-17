import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openInstallation } from "../../src/lib/server/db/installation";
import { flashEditOperation } from "../../src/lib/shared/media-catalog/registry";
import {
	flashSourceAcceptance,
	flashTotalAcceptance,
} from "../../src/lib/shared/video-studio/source-edit";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { toapisFeed, toapisSnapshot } from "../fixtures/toapis-feed";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo, seekThenPlay } from "./saved-video-playback";
import { test } from "./studio-test";

const { model } = flashEditOperation.key;
const host = "source-sentinel.example.com";
const source = `https://${host}/private/take.mp4?sig=flash-fixture#t=2`;
const prompt = "Turn the afternoon into a blue-hour dusk.";
const provenance =
	"Same request path as the verified Seedance 2.5 source edit on ToAPIs. Options from ToAPIs' API reference read 2026-12-11 (d75d19f). This Flash edit was not individually live-tested.";
const pricingReference = {
	url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance/pricing.md",
	date: "2026-12-11",
	title: "ToAPIs Seedance pricing reference",
};
const fixtureBuild = process.env.SILUET_FLASH_EDIT_FIXTURE_BUILD;
const pricingFeed = toapisFeed({
	...toapisSnapshot,
	models: {
		...toapisSnapshot.models,
		[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
	},
	rates: [
		...toapisSnapshot.rates,
		{ model, tier: { resolution: "720p", has_video_input: "true" }, usd: "3.25" },
		{ model, tier: { resolution: "480p", has_video_input: "false" }, usd: "8" },
	],
});

for (const width of [1100, 320]) {
	test(`Flash public edit keyboard journey at ${width}px`, async ({ page }) => {
		test.skip(
			!fixtureBuild,
			"Public Flash sources are held in production. Run the isolated qualification build.",
		);
		test.setTimeout(90_000);
		const directory = await createOwnerDirectory();
		const cacheHome = await createOwnerDirectory("siluet-flash-pricing-");
		const bytes = await readFile("tests/fixtures/video/h264-aac.mp4");
		const bodies: Record<string, unknown>[] = [];
		const provider = seedanceProvider(
			bytes,
			async (request) => {
				const body = await request.json();
				bodies.push(body);
				return body.client_business_id;
			},
			model,
		);
		const fixture = startProviderFixtures(async (request, path) => {
			const response = await provider(request, path);
			if (path !== "/toapis/video-status/clip_1" || !response) return response;
			return Response.json({ ...(await response.json()), usage: { total_tokens: 87300 } });
		});
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		const external: string[] = [];
		try {
			const rate = await writeReviewPricing(cacheHome, undefined, undefined, {}, pricingFeed);
			const env = {
				...fixture.env,
				XDG_CACHE_HOME: cacheHome,
				SILUET_TEST_PROVIDER_TIME: String(rate.observedMs + 1000),
			};
			studio = await startStudio(directory, "0", false, env, fixtureBuild);
			const { origin, port } = studio.origin;
			await page.setViewportSize({ width, height: 800 });
			await page.route("**/*", (route) => {
				const url = route.request().url();
				if (new URL(url).origin === origin) return route.continue();
				external.push(url);
				return route.abort();
			});
			await expect.poll(studio.token).not.toBe("");
			await claimOwner(page, studio, crypto.randomUUID());
			await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
			await page.goto(`${origin}/settings/providers/toapis/models`);
			await page.getByRole("button", { name: "Check again: video models" }).press("Enter");
			await expect(
				page.getByRole("region", { name: "Video models" }).getByRole("status"),
			).toContainText("for this key at");

			await page.goto(`${origin}/video?model=toapis:${model}`);
			await page.getByRole("radio", { name: "Text to video" }).focus();
			for (const name of ["Animate a still", "First and last frame", "Edit video"]) {
				await page.keyboard.press("ArrowRight");
				await expect(page.getByRole("radio", { name })).toBeChecked();
			}
			await page.keyboard.press("Tab");
			const promptField = page.getByRole("textbox", { name: "Prompt" });
			await expect(promptField).toBeFocused();
			await page.keyboard.type(prompt);
			await page.keyboard.press("Tab");
			const sourceField = page.getByRole("textbox", { name: "Source clip" });
			await expect(sourceField).toBeFocused();
			await page.keyboard.type(source);
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
				true,
			);
			const resolution = width === 320 ? "480p" : "720p";
			const audio = width !== 320;
			const tier = page.getByRole("combobox", { name: "Resolution" });
			await expect(tier.locator("option")).toHaveText(["480p", "720p"]);
			await expect(tier).toHaveValue("720p");
			await expect(page.getByLabel("Duration (seconds)")).toHaveCount(0);
			await expect(page.getByRole("group", { name: "Aspect ratio" })).toHaveCount(0);
			if (!audio) {
				await tier.selectOption(resolution);
				await page.getByText("Advanced options", { exact: true }).press("Enter");
				const soundtrack = page.getByRole("checkbox", { name: "Generate audio" });
				await expect(soundtrack).toBeChecked();
				await soundtrack.press("Space");
			}
			const review = page.getByRole("button", { name: "Review request" });
			const queue = page.getByRole("button", { name: "Queue 1 request" });
			await expect(
				page.getByText(/^Poyo\.ai Seedance 2\.5 (can queue|is Review only)/),
			).toHaveCount(0);
			const risk = page.getByRole("checkbox", { name: flashSourceAcceptance });
			const total = page.getByRole("checkbox", { name: flashTotalAcceptance });
			await page.route("**/video/review", (route) => route.continue());
			for (let i = 0; i < (width === 1100 ? 3 : 2); i++) {
				const reply = page.waitForResponse(
					(response) => new URL(response.url()).pathname === "/video/review",
				);
				await review.press("Enter");
				const response = await reply;
				const text = await response.text();
				for (const secret of [source, "/private/", "sig=", "#t=2", prompt])
					expect(text).not.toContain(secret);
				expect(JSON.parse(text)).toMatchObject({
					frames: [`Source clip · ${host}`],
					access: { state: "listed" },
					quote:
						resolution === "720p"
							? { status: "unknown", advertisedUnitRate: { usd: "3.25" } }
							: { status: "unknown", reason: "rate-unavailable" },
				});
				await expect(page.getByText(/^Total unknown\./)).toBeVisible();
				await expect(page.getByText(provenance, { exact: true })).toBeVisible();
				await expect(
					page.getByRole("link", { name: `${pricingReference.title} · ${pricingReference.date}` }),
				).toHaveAttribute("href", pricingReference.url);
				const unitRate = page.getByText(/^Public rate ·/);
				if (resolution === "720p")
					await expect(unitRate).toContainText("$3.25 per million total tokens");
				else await expect(unitRate).toHaveCount(0);
				await expect(
					page.getByText("Edit video · Seedance 2.5 Flash · ToAPIs · MP4"),
				).toBeVisible();
				await expect(page.getByText(/ToAPIs chooses the framing for this edit/)).toBeVisible();
				await expect(
					page.getByText(/Gallery saves complete H.264\/AAC MP4 files up to 15 seconds/),
				).toBeVisible();
				await expect(risk).not.toBeChecked();
				await expect(total).not.toBeChecked();
				await expect(queue).toBeDisabled();
				const [first, second] = i === 0 ? [risk, total] : [total, risk];
				await first.press("Space");
				await expect(queue).toBeDisabled();
				await second.press("Space");
				await expect(queue).toBeEnabled();
				if (i === 0) {
					await sourceField.fill(source.replace("flash-fixture", "flash-fixture2"));
					await expect(queue).toHaveCount(0);
					await sourceField.fill(source);
				}
				if (i === 1 && width === 1100) {
					const session = ownerRequest(page);
					const reviewed = JSON.parse(text);
					const accepted = {
						token: reviewed.token,
						batch: {
							...response.request().postDataJSON().batch,
							terms: reviewed.batch.terms,
							acceptUploadCost: false,
						},
						operationKey: flashEditOperation.key,
						count: 1,
						retryLimit: 0,
						acceptTerms: true,
						acceptUnknown: true,
						draft: {
							prompt,
							resolution,
							generate_audio: audio,
							frames: [{ role: "reference_video", url: source }],
						},
					};
					for (const attempt of [
						{ ...accepted, acceptTerms: undefined },
						{ ...accepted, acceptUnknown: undefined },
						{
							...accepted,
							draft: {
								...accepted.draft,
								frames: [{ role: "reference_video", url: source.replace("#t=2", "#t=3") }],
							},
						},
					]) {
						const refused = await session.post(`${origin}/video/queue`, {
							headers: { origin, "content-type": "application/json" },
							data: attempt,
						});
						expect(refused.status()).toBe(400);
						expect(await refused.json()).toEqual({ error: "invalid" });
					}
					expect(bodies).toEqual([]);

					const { terms, acceptance, evidence, ...unpinnedReview } = reviewed;
					expect([terms, acceptance, evidence]).toEqual([
						flashSourceAcceptance,
						flashTotalAcceptance,
						pricingReference,
					]);
					const blocker = "Review needs the current ToAPIs Seedance pricing evidence.";
					await page.route(
						"**/video/queue",
						(route) =>
							route.fulfill({
								status: 409,
								json: {
									error: "stale",
									review: { ...unpinnedReview, disclosures: [], blockers: [blocker] },
								},
							}),
						{ times: 1 },
					);
					await queue.press("Enter");
					await expect(page.getByText(blocker)).toBeVisible();
					await expect(page.locator("#queue-terms").getByRole("checkbox")).toHaveCount(0);
					await expect(queue).toHaveCount(0);
					await expect(
						page.getByRole("button", { name: "Retry the interrupted request" }),
					).toHaveCount(0);
					await expect(
						page.getByRole("link", { name: /^ToAPIs Seedance pricing reference/ }),
					).toHaveCount(0);
					expect(fixture.requests.filter(({ method }) => method === "POST")).toEqual([]);
					expect(bodies).toEqual([]);
				}
			}
			const reply = page.waitForResponse(
				(response) => new URL(response.url()).pathname === "/video/queue",
			);
			await queue.press("Enter");
			const { jobId } = await (await reply).json();
			await viewQueuedJob(page, jobId);
			const job = page.locator(`#job-${jobId}`);
			await expect(job.getByText(/^Edit video · Created/)).toBeVisible();
			await expect(job.getByRole("link", { name: "Open saved video" })).toBeVisible({
				timeout: 25_000,
			});
			const billing = job.getByLabel("Billing");
			await expect(billing.getByText("Settled charge", { exact: true })).toBeVisible();
			await expect(billing.getByText("7 ToAPIs credits · $0.035 USD")).toBeVisible();
			await expect(billing.getByText("Provider-reported usage")).toBeVisible();
			await expect(billing.getByText("87,300 total tokens")).toBeVisible();
			await expect(job.getByRole("button", { name: /Retry/ })).toHaveCount(0);
			await expect(job.getByRole("link", { name: "Run again" })).toHaveCount(0);
			expect(bodies).toEqual([
				{
					model,
					prompt,
					video_operation: "edit",
					duration: -1,
					aspect_ratio: "adaptive",
					resolution,
					generate_audio: audio,
					output_format: "mp4",
					return_last_frame: false,
					disable_nsfw: false,
					video_with_roles: [{ url: source, role: "reference_video" }],
					client_business_id: expect.stringMatching(/^siluet-[a-f0-9-]{36}$/),
				},
			]);
			const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
			await studio.stop();
			const diagnostics = studio.diagnostics();
			studio = undefined;
			fixture.stop();
			const db = await openInstallation(directory);
			try {
				const rows = JSON.stringify(await db.use((tx) => tx.all(sql`SELECT * FROM image_job`)));
				for (const secret of [host, "take.mp4", "flash-fixture", "#t=2"]) {
					for (const content of [rows, diagnostics, storage]) expect(content).not.toContain(secret);
				}
			} finally {
				await db.close();
			}
			for (const name of await readdir(directory)) {
				if (!/^(?:studio|diagnostics)\.db(?:-(?:wal|shm))?$/.test(name)) continue;
				const data = await readFile(join(directory, name));
				for (const marker of [host, "take.mp4", "flash-fixture", "#t=2"])
					expect(data.includes(marker)).toBe(false);
			}
			studio = await startStudio(
				directory,
				port,
				false,
				{ ...env, SILUET_TEST_PROVIDER_TIME: String(rate.observedMs + 60_000) },
				fixtureBuild,
			);
			await page.goto(`${origin}/gallery/${jobId}`);
			const playback = await loadSavedVideo(page);
			await expect(playback).toBeVisible();
			await seekThenPlay(page, playback);
			const [file] = await Promise.all([
				page.waitForEvent("download"),
				page.getByRole("link", { name: "Download video" }).press("Enter"),
			]);
			expect(await readFile(await file.path())).toEqual(bytes);
			expect(external).toEqual([]);
			expect(
				fixture.requests.filter(
					({ path }) =>
						path === "/unexpected" || path.startsWith("/dns/") || path.includes("upload"),
				),
			).toEqual([]);
		} finally {
			await studio?.stop();
			fixture.stop();
			await rm(directory, { recursive: true, force: true });
			await rm(cacheHome, { recursive: true, force: true });
		}
	});
}

test("direct production Review explains the Flash public source hold while Flash text stays available", async ({
	page,
}) => {
	const directory = await createOwnerDirectory();
	const fixture = startProviderFixtures((_, path) =>
		path === "/toapis/video-models"
			? Response.json({ success: true, object: "list", data: [{ id: model }] })
			: null,
	);
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory, "0", false, fixture.env);
		const { origin } = studio.origin;
		await expect.poll(studio.token).not.toBe("");
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
		await page.goto(`${origin}/settings/providers/toapis/models`);
		await page.getByRole("button", { name: "Check again: video models" }).press("Enter");
		await expect(
			page.getByRole("region", { name: "Video models" }).getByRole("status"),
		).toContainText("for this key at");
		await page.goto(`${origin}/video?model=toapis:${model}`);
		await expect(page.getByRole("textbox", { name: "Prompt" })).toBeVisible();
		await expect(page.getByRole("button", { name: "Review request" })).toBeVisible();
		await page.getByRole("radio", { name: "Edit video" }).check();
		await expect(page.getByLabel("Attach MP4")).toBeVisible();
		await expect(page.getByRole("textbox", { name: "Source clip" })).toHaveCount(0);
		const body = {
			operationKey: flashEditOperation.key,
			count: 1,
			retryLimit: 0,
			draft: {
				prompt,
				resolution: "720p",
				generate_audio: true,
				frames: [{ role: "reference_video", url: source }],
			},
			acceptTerms: true,
			acceptUnknown: true,
		};
		const session = ownerRequest(page);
		const options = { headers: { origin, "content-type": "application/json" }, data: body };
		const review = await session.post(`${origin}/video/review`, options);
		expect(review.status()).toBe(200);
		const terms = await review.json();
		expect(terms.blockers).toContain(
			"Queue requires current reviewed Flash edit evidence and offline qualification.",
		);
		expect(terms.access).toMatchObject({ state: "listed" });
		expect(terms.blockers).toHaveLength(1);
		expect(terms.quote).toMatchObject({ status: "unknown" });
		expect(terms.disclosures).toContain(provenance);
		expect(terms.evidence).toEqual(pricingReference);
		expect(terms.disclosures.join(" ")).toContain(
			"30-second auto maximum, applicable source duration and a 10% buffer",
		);
		expect(terms.disclosures.join(" ")).toContain("ToAPIs documents 2–30 seconds");
		for (const [resolution, canonical] of [
			["480P", "480p"],
			["720P", "720p"],
		]) {
			const matching = await session.post(`${origin}/video/review`, {
				...options,
				data: { ...body, draft: { ...body.draft, resolution } },
			});
			expect(matching.status()).toBe(200);
			expect((await matching.json()).preview.resolution).toBe(canonical);
		}
		const unsupported = await session.post(`${origin}/video/review`, {
			...options,
			data: { ...body, draft: { ...body.draft, resolution: "1080P" } },
		});
		expect(unsupported.status()).toBe(400);
		expect(terms.disclosures.join(" ")).toContain("up to 15 seconds, Siluet’s limit");
		expect(terms.disclosures.join(" ")).not.toContain("the provider's documented maximum");
		expect(terms.terms).toContain(
			"I confirm this URL points to a public MP4 or MOV clip 2–15 seconds long",
		);
		for (const marker of ["/private/", "sig=", "#t=2", prompt])
			expect(JSON.stringify(terms)).not.toContain(marker);
		const queue = await session.post(`${origin}/video/queue`, {
			...options,
			data: { ...body, token: terms.token },
		});
		expect(queue.status()).toBe(409);
		expect(await queue.json()).toMatchObject({
			error: "stale",
			review: { blockers: terms.blockers, disclosures: terms.disclosures },
		});
		expect(fixture.requests.filter(({ method }) => method === "POST")).toEqual([]);
		await studio.stop();
		studio = undefined;
		const db = await openInstallation(directory);
		try {
			expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([]);
		} finally {
			await db.close();
		}
	} finally {
		await studio?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("Flash Run again requires a fresh source and keeps public links in the isolated build", async ({
	page,
}) => {
	test.skip(!fixtureBuild, "Run the isolated qualification build to create the original claim.");
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const sent: Record<string, unknown>[] = [];
	const fixture = startProviderFixtures(async (request, path) => {
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (path === "/toapis/video-submit") {
			sent.push(await request.json());
			return Response.json(
				{ success: false, error: { code: "invalid_private_assets" } },
				{ status: 400 },
			);
		}
		return null;
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory, "0", false, fixture.env, fixtureBuild);
		const { origin } = studio.origin;
		const password = crypto.randomUUID();
		await claimOwner(page, studio, password);
		const session = ownerRequest(page);
		await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
		await page.goto(`${origin}/settings/providers/toapis/models`);
		await page.getByRole("button", { name: "Check again: video models" }).click();
		await expect(
			page.getByRole("region", { name: "Video models" }).getByRole("status"),
		).toContainText("for this key at");
		const original = {
			operationKey: flashEditOperation.key,
			count: 1,
			retryLimit: 0,
			draft: {
				prompt,
				resolution: "480p",
				generate_audio: false,
				frames: [{ role: "reference_video", url: source }],
			},
			acceptTerms: true,
			acceptUnknown: true,
		};
		const headers = { origin, "content-type": "application/json" };
		const firstReview = await session.post(`${origin}/video/review`, { headers, data: original });
		expect(firstReview.ok()).toBe(true);
		const { token } = await firstReview.json();
		const firstQueue = await session.post(`${origin}/video/queue`, {
			headers,
			data: { ...original, token },
		});
		expect(firstQueue.ok()).toBe(true);
		const { jobId } = await firstQueue.json();
		await page.goto(`${origin}/jobs/${jobId}`);
		const job = page.locator(`#job-${jobId}`);
		await expect(job.getByText(/^Edit video · Created/)).toBeVisible();
		await expect(job.getByRole("link", { name: "Run again" })).toHaveAttribute(
			"href",
			`/video?from=${jobId}`,
		);

		const writes: string[] = [];
		page.on("request", (request) => {
			const { pathname } = new URL(request.url());
			if (request.method() === "POST" && pathname.startsWith("/video/")) writes.push(pathname);
		});
		await page.goto(`${origin}/video?from=${jobId}&keep=yes`);
		await expect(page).toHaveURL(`${origin}/video?keep=yes`);
		await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
		await expect(page.getByRole("radio", { name: "Edit video" })).toBeChecked();
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("480p");
		await page.getByText("Advanced options", { exact: true }).click();
		await expect(page.getByRole("checkbox", { name: "Generate audio" })).not.toBeChecked();
		const sourceField = page.getByRole("textbox", { name: "Source clip" });
		await expect(sourceField).toHaveValue("");
		await expect(
			page.getByText("Attach the files or links again. Siluet doesn't keep them."),
		).toBeVisible();
		const review = page.getByRole("button", { name: "Review request" });
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(review).toBeDisabled();
		await expect(queue).toHaveCount(0);
		expect(writes).toEqual([]);
		expect(sent).toHaveLength(1);

		const freshSource = "https://example.net/fresh-source.mov?signature=fresh";
		await sourceField.fill(freshSource);
		const reply = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/video/review",
		);
		await review.click();
		const freshReview = await reply;
		expect(freshReview.ok()).toBe(true);
		const fresh = await freshReview.json();
		expect(fresh.token.split(".")[0]).not.toBe(token.split(".")[0]);
		expect(fresh.frames).toEqual(["Source clip · example.net"]);
		const attestation = page.getByRole("checkbox", { name: flashSourceAcceptance });
		const consent = page.getByRole("checkbox", { name: flashTotalAcceptance });
		await expect(attestation).not.toBeChecked();
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await attestation.check();
		await expect(queue).toBeDisabled();
		await consent.check();
		await expect(queue).toBeEnabled();
		const queued = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/video/queue",
		);
		await queue.click();
		const next = await queued;
		expect(next.ok()).toBe(true);
		const { jobId: nextJobId } = await next.json();
		expect(nextJobId).not.toBe(jobId);
		await viewQueuedJob(page, nextJobId);
		await expect(
			page.locator(`#job-${nextJobId}`).getByRole("link", { name: "Run again" }),
		).toBeVisible();
		expect(writes).toEqual(["/video/review", "/video/queue"]);
		expect(sent).toHaveLength(2);
		expect(sent[1]).toMatchObject({
			prompt,
			resolution: "480p",
			generate_audio: false,
			video_with_roles: [{ role: "reference_video", url: freshSource }],
		});
		const replay = await session.post(`${origin}/video/queue`, {
			headers,
			data: { ...original, token },
		});
		expect(await replay.json()).toEqual({ jobId });
		expect(sent).toHaveLength(2);

		await studio.stop();
		studio = await startStudio(directory, "0", false, fixture.env);
		const ordinaryOrigin = studio.origin.origin;
		await signInOwner(page, ordinaryOrigin, password);
		await page.goto(`${ordinaryOrigin}/video?from=${jobId}`);
		await expect(page).toHaveURL(`${ordinaryOrigin}/video`);
		await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
		await expect(page.getByRole("radio", { name: "Edit video" })).toBeChecked();
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("480p");
		await expect(page.getByRole("heading", { name: "Seedance 2.5 Flash · ToAPIs" })).toBeVisible();
		await expect(
			page.getByText("Attach the files or links again. Siluet doesn't keep them."),
		).toBeVisible();
		await expect(page.getByLabel("Attach MP4")).toHaveValue("");
		await expect(sourceField).toHaveCount(0);
		await expect(review).toBeDisabled();
		await expect(queue).toHaveCount(0);
		expect(writes).toEqual(["/video/review", "/video/queue"]);
		expect(sent).toHaveLength(2);
	} finally {
		await studio?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
