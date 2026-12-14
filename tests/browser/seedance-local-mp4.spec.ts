import { createHash } from "node:crypto";
import { appendFile, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openDiagnosticStore } from "../../src/lib/server/db/diagnostic-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import { flashEditOperation } from "../../src/lib/shared/media-catalog/registry";
import { flashTotalAcceptance } from "../../src/lib/shared/video-studio/source-edit";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { toapisFeed, toapisSnapshot } from "../fixtures/toapis-feed";
import { m1Clip } from "../fixtures/video/m1-mp4";
import { writeMp4BudgetFixture } from "../fixtures/video/m1-mp4-bounds";
import { m2Clip, trimmedLowRateClip, unsupportedAacClip } from "../fixtures/video/m2-mp4";
import { box, declareAvcSize, h264Aac, payload, retimeClip } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import {
	flashComposer,
	flashModel,
	flashPrompt,
	listFlash,
	refuseFlashStaging,
	refusePublicFlash,
	timedSource,
} from "./flash-mp4";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo, seekThenPlay } from "./saved-video-playback";
import { test } from "./studio-test";

const build = process.env.SILUET_MP4_FIXTURE_BUILD;
const model = "seedance-2-5";
const mini = "seedance-2-mini";
const prompt = "Change the background to a harbour at dawn.";
const name = "private-take.mp4";
const marker = "private-mp4-metadata";
const hosted = "https://private-upload.example.org/hosted-take.mp4?sig=private-receipt";
const secondHosted = "https://private-upload.example.org/hosted-take-2.mp4?sig=private-receipt-2";
const uploadId = "private-upload-id";
const endpoint = "https://api.toapis.com/v1/uploads/videos";
const privateData =
	/private-take|private-mp4-metadata|private-upload|hosted-take|private-receipt|secret-result|private-source|source-sentinel|fixture-toapis-restricted-secret/;
const stageRoute = "**/video/files/*/video";

function waitForStage(page: Page) {
	return page.waitForResponse(
		(response) =>
			response.request().method() === "POST" &&
			response.url().endsWith("/video") &&
			response.url().includes("/video/files/"),
	);
}

async function edit(page: Page, origin: string) {
	await page.goto(`${origin}/video?model=toapis:${model}`);
	await page.getByRole("radio", { name: "Edit video" }).check();
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
}

async function miniReferences(page: Page, origin: string) {
	await page.goto(`${origin}/video?model=toapis:${mini}`);
	await page.getByRole("radio", { name: "Guide with reference videos" }).check();
	await expect(page.getByRole("textbox", { name: "Video reference", exact: true })).toBeVisible();
	await expect(page.locator('input[type="file"]')).toHaveCount(0);
	return page.getByRole("checkbox", { name: "Use local MP4 files" });
}

test("Standard and Mini offer optional AAC-LC and refuse malformed audio", async ({ page }) => {
	test.skip(!!build, "Exercise the ordinary build.");
	const directory = await createOwnerDirectory();
	const fixture = startProviderFixtures();
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await edit(page, origin);
		await expect(page.getByLabel("Attach MP4")).toHaveAccessibleDescription(
			/with optional AAC-LC audio/,
		);
		await expect(page.getByRole("textbox", { name: "Source clip" })).toBeVisible();
		await expect(await miniReferences(page, origin)).not.toBeChecked();
		const owner = ownerRequest(page);
		const data = unsupportedAacClip();
		for (const mini of [false, true]) {
			const response = await owner.post(`${origin}/video/files/${crypto.randomUUID()}/video`, {
				headers: {
					origin,
					"content-type": "application/octet-stream",
					"x-siluet-stage-generation": "1",
					...(mini && { "x-siluet-mini-mp4": "1" }),
				},
				data,
			});
			expect(response.status()).toBe(422);
			expect((await response.json()).error).toContain("AAC-LC");
		}
		expect(await readdir(join(directory, "scratch", "av"))).toEqual([]);
		expect(fixture.requests).toEqual([]);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("G11d production refuses Flash staging and public Queue with fresh access and all consents", async ({
	page,
}) => {
	test.skip(!!build, "Check the Flash hold on the ordinary build.");
	const directory = await createOwnerDirectory();
	const fixture = mp4Fixture(m1Clip(), flashModel);
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await listFlash(page, origin);
		const before = fixture.requests.length;
		await refusePublicFlash(page, origin);
		await refuseFlashStaging(page, origin);
		await server.stop();
		server = undefined;
		expect(fixture.requests).toHaveLength(before);
		const db = await openInstallation(directory);
		try {
			expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([]);
		} finally {
			await db.close();
		}
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

// The video-first M2 clip carries the encoder name in its first AAC access unit.
function aacEncoder(bytes: Buffer) {
	const offset = payload(bytes, "moov/trak#1/mdia/minf/stbl/stco").readUInt32BE(8);
	return bytes.subarray(offset + 2, offset + 14);
}

async function sourceClip(path: string, source: "limit" | "original" | "aac" | "flash") {
	const extra = box("free", Buffer.from(marker));
	if (source === "aac") {
		const clip = m2Clip();
		expect(aacEncoder(clip).toString()).toBe("Lavc63.1.102");
		await writeFile(path, clip);
	} else if (source === "limit") {
		// 900 independently coded frames at 60 fps. Sparse padding exercises the listener
		// at the attachment ceiling while the remux fits the separate upload limit.
		await writeMp4BudgetFixture(path, {
			attached: 60_000_000 - extra.length,
			sizes: [2048, ...Array<number>(899).fill(512)],
			fullTables: true,
		});
	} else await writeFile(path, source === "flash" ? timedSource(15) : m1Clip());
	await appendFile(path, extra);
}

function mp4Fixture(result: Buffer, requestedModel = model) {
	const bodies: unknown[] = [];
	const uploads: File[] = [];
	const provider = seedanceProvider(
		result,
		async (request) => {
			const body = await request.json();
			bodies.push(body);
			return body.client_business_id;
		},
		requestedModel,
	);
	const fixture = startProviderFixtures(async (request, path) => {
		if (path !== "/toapis/video-upload") return provider(request, path);
		const form = await request.formData();
		const file = form.get("file");
		if (!(file instanceof File) || [...form.keys()].length !== 1)
			return new Response(null, { status: 400 });
		const index = uploads.push(file);
		return Response.json({
			success: true,
			data: {
				id: `${uploadId}-${index}`,
				url: index === 1 ? hosted : secondHosted,
				mime_type: "video/mp4",
				size: file.size,
			},
		});
	});
	return { ...fixture, bodies, uploads };
}

async function checkRecords(directory: string, jobId: string, ...sizes: number[]) {
	const db = await openInstallation(directory);
	try {
		const jobs = await db.use((tx) => tx.all(sql`SELECT * FROM image_job`));
		expect(jobs).toMatchObject([{ id: jobId, save_seconds: 15 }]);
		expect(JSON.stringify(jobs)).not.toMatch(privateData);
	} finally {
		await db.close();
	}
	const { store } = await openDiagnosticStore(directory);
	if (!store) throw new Error("Missing upload diagnostics.");
	try {
		const events = await store.use((tx) => tx.page({ after: 0 }));
		expect(events.filter(({ type }) => type === "upload.succeeded")).toMatchObject(
			sizes.map((bytes, i) => ({
				http: { method: "POST", endpoint },
				detail: { bytes, mime: "video/mp4", position: i + 1, retriesUsed: 0 },
			})),
		);
		for (const event of events.filter(({ type }) => type.startsWith("upload.")))
			expect(event.detail).not.toHaveProperty("duration");
		expect(JSON.stringify(events)).not.toMatch(privateData);
		expect(JSON.stringify(events)).not.toContain(flashPrompt);
	} finally {
		await store.close();
	}
	for (const file of await readdir(directory)) {
		if (/^(?:studio|diagnostics)\.db(?:-(?:wal|shm))?$/.test(file))
			expect((await readFile(join(directory, file))).includes("private-receipt")).toBe(false);
	}
}

async function offlineOriginal(page: Page, gallery: string, result: Buffer) {
	await page.goto(gallery);
	const video = await loadSavedVideo(page);
	await expect(video).toBeVisible();
	if ((await seekThenPlay(page, video)) === false)
		test.info().annotations.push({
			type: "playback",
			description: "H.264 unavailable, verified fallback.",
		});
	const downloading = page.waitForEvent("download");
	await page.getByRole("link", { name: "Download video" }).press("Enter");
	expect((await readFile(await (await downloading).path())).equals(result)).toBe(true);
}

for (const scenario of [
	{
		source: "flash",
		seconds: 15,
		flashWidth: 1100,
		journey: "G11d fixture MP4 Flash keyboard edit at 1100px · 720p cleaned",
	},
	{
		source: "original",
		seconds: 4,
		flashWidth: 320,
		journey: "G11d fixture MP4 Flash keyboard edit at 320px · 480p original",
	},
	{ source: "limit", seconds: 15, journey: "M1b MP4 cleaned at 60 MB" },
	{ source: "original", seconds: 4, journey: "M1b MP4 original with Review when ready" },
	{
		source: "aac",
		seconds: 4,
		journey: "M2 MP4 cleaned with AAC-LC and Generate audio off",
	},
] as const) {
	const { source, seconds, journey } = scenario;
	const flashWidth = "flashWidth" in scenario ? scenario.flashWidth : undefined;
	const selectedModel = flashWidth ? flashModel : model;
	const resolution = flashWidth === 320 ? "480p" : "720p";
	const clean = source !== "original";
	const audio = source === "aac";
	const generateAudio = !audio && flashWidth !== 320;
	test(`${journey} reaches verified Save and reopens offline`, async ({ page }) => {
		test.skip(
			!!build !== !!flashWidth,
			"Exercise Standard in production and Flash in the isolated build.",
		);
		test.setTimeout(120_000);
		const root = await createOwnerDirectory();
		const directory = join(root, "studio");
		const path = join(root, name);
		const result = retimeClip(m1Clip(), seconds, 4);
		const fixture = mp4Fixture(result, selectedModel);
		const env = { ...fixture.env, XDG_CACHE_HOME: join(root, "pricing") };
		const external: string[] = [];
		const release = Promise.withResolvers<void>();
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			await writeReviewPricing(env.XDG_CACHE_HOME, 0);
			await sourceClip(path, source);
			server = await startStudio(directory, "0", false, env, build);
			const { origin, port } = server.origin;
			await page.route(
				(url) => url.origin !== origin,
				(route) => {
					external.push(route.request().url());
					return route.abort();
				},
			);
			await claimOwner(page, server, crypto.randomUUID());
			if (flashWidth) await listFlash(page, origin);
			else await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
			if (clean && !flashWidth) {
				await page.goto(`${origin}/settings/providers/toapis/models`);
				await page.getByRole("button", { name: "Check again: video models" }).click();
				await expect(page.getByText(/ToAPIs listed seedance-2-5 for this key/)).toBeVisible();
			} else if (!clean) {
				await page.goto(`${origin}/settings/privacy`);
				await page.getByRole("switch", { name: "Remove metadata before upload" }).press("Space");
				await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
			}
			let preflight = fixture.requests.length;
			if (flashWidth) {
				await refusePublicFlash(page, origin);
				expect(fixture.requests).toHaveLength(preflight);
				await flashComposer(page, origin, flashWidth);
			} else await edit(page, origin);
			const panel = page.getByRole("region", { name: "Review", exact: true });
			const review = panel.getByRole("button", { name: "Review request" });
			const attach = page.getByLabel("Attach MP4", { exact: true });
			const scratch = join(directory, "scratch", "av");
			if (audio) await expect(attach).toHaveAccessibleDescription(/with optional AAC-LC audio/);
			const outsideProfile =
				flashWidth === 320
					? [
							timedSource(4, -1),
							timedSource(15, 1),
							timedSource(15, 1, true),
							m2Clip(),
							declareAvcSize(m1Clip(), 100, 100),
						]
					: source === "limit"
						? [
								retimeClip(m1Clip(), 39, 40),
								retimeClip(m1Clip(), 151, 40),
								declareAvcSize(m1Clip(), 848, 480),
							]
						: [];
			for (const buffer of outsideProfile) {
				const refused = page.waitForResponse(
					(response) =>
						response.request().method() === "POST" && response.url().includes("/video/files/"),
				);
				await attach.setInputFiles({ name, mimeType: "video/mp4", buffer });
				const reply = await refused;
				if (flashWidth) expect(reply.request().headers()["x-siluet-flash-mp4"]).toBe("1");
				expect(reply.status()).toBe(422);
				await expect(page.getByText(/outside the supported MP4 profile/)).toBeVisible();
				await expect(page.getByText(/300–6,000 px per edge/).first()).toBeVisible();
				await expect(review).toBeDisabled();
				expect(await readdir(scratch)).toEqual([]);
				expect(fixture.requests).toHaveLength(preflight);
				await page.getByRole("button", { name: "Remove the source clip file" }).press("Enter");
				await expect(attach).toBeFocused();
			}
			if (!clean) {
				await page.route(stageRoute, async (route) => {
					if (route.request().method() === "POST") await release.promise;
					await route.continue();
				});
			}

			const staging = waitForStage(page);
			if (flashWidth) {
				const chooser = page.waitForEvent("filechooser");
				await attach.press("Enter");
				await (await chooser).setFiles(path);
			} else await attach.setInputFiles(path);
			await expect(page.getByRole("textbox", { name: "Source clip" })).toHaveCount(0);
			let reviewing = page.waitForResponse("**/video/file-review");
			let provisionalToken: string | undefined;
			if (!clean) {
				await expect(page.getByRole("progressbar", { name: / · Source clip$/ })).toBeVisible();
				await review.press("Enter");
				const provisional = await (await reviewing).json();
				provisionalToken = provisional.token;
				expect(provisional).toMatchObject({
					token: expect.any(String),
					provisional: true,
					files: [],
					unresolved: ["video properties"],
				});
				await expect(panel.getByRole("checkbox")).toHaveCount(0);
				await expect(panel.getByRole("button", { name: /Queue/ })).toHaveCount(0);
				reviewing = page.waitForResponse("**/video/file-review");
				const wait = panel.getByRole("button", { name: "Review when ready" });
				await expect(wait).toBeEnabled();
				await wait.press("Enter");
				await expect(panel).toContainText("Preparing files · will open Review when ready");
				expect(fixture.requests).toHaveLength(preflight);
				release.resolve();
			}

			const staged = await staging;
			if (flashWidth) expect(staged.request().headers()["x-siluet-flash-mp4"]).toBe("1");
			expect(staged.status()).toBe(200);
			await expect(
				page.getByText(clean ? "Cleaned copy ready." : "File checked · Not cleaned."),
			).toBeVisible();
			await expect(page.locator("#video-request")).toContainText(
				`${seconds}.000 seconds · 854 × 480 px · H.264 · ${audio ? "AAC-LC audio" : "Video only"}`,
			);
			if (audio) {
				await expect(
					page.getByText(/Turning off Generate audio leaves the source audio/),
				).toBeVisible();
				await page.getByText("Advanced options", { exact: true }).click();
				await page.getByRole("checkbox", { name: "Generate audio" }).uncheck();
			}
			if (clean) await review.press("Enter");
			let response = await reviewing;
			if (!clean && !flashWidth) {
				const blocked = await response.json();
				expect(blocked.blockers.length).toBeGreaterThan(0);
				expect(blocked.files).toHaveLength(1);
				await expect(panel.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
				expect(fixture.requests).toHaveLength(preflight);
				const checked = page.waitForResponse("**/video/file-review");
				await panel.getByRole("button", { name: "Check again: ToAPIs model access" }).click();
				response = await checked;
				preflight = fixture.requests.length;
			}
			expect(response.status(), await response.text()).toBe(200);
			expect(await response.text()).not.toMatch(privateData);
			expect(response.request().postData()).not.toMatch(privateData);
			// Chromium can evict the binary XHR from its inspector cache. Read the
			// descriptor the browser actually sent back for Review.
			const reviewed = response.request().postDataJSON();
			const [{ stage }] = reviewed.draft.frames;
			expect(await readdir(join(directory, "scratch", "source"))).toEqual([]);
			expect(await readdir(scratch)).toEqual([stage.handle]);
			const copy = join(scratch, stage.handle);
			expect((await stat(copy)).mode & 0o777).toBe(0o600);
			const prepared = await readFile(copy);
			expect(stage).toMatchObject({
				mime: "video/mp4",
				transform: clean ? "none" : "original",
				size: prepared.length,
				digest: createHash("sha256").update(prepared).digest("hex"),
			});
			expect(prepared.includes(marker)).toBe(!clean);
			if (clean) expect(prepared.includes("x264")).toBe(false);
			else expect(prepared.equals(await readFile(path))).toBe(true);
			expect(
				(
					await ownerRequest(page).get(`${origin}/image/files/${stage.draft}/${stage.handle}`)
				).status(),
			).toBe(404);
			const terms = await response.json();
			expect(terms).toMatchObject({
				uploadEndpoint: endpoint,
				preview: {
					generate_audio: generateAudio,
					video_with_roles: [{ role: "reference_video", url: "[Source clip MP4 upload]" }],
				},
				blockers: [],
				quote: { status: "unknown" },
				files: [{ position: 1, stage: { ...stage, deadline: expect.any(Number) } }],
				batch: {
					position: 1,
					status: ["upload"],
					terms: {
						requiresUploadConsent: true,
						slots: [{ position: 1, copy: 1, transfer: "first" }],
					},
				},
			});
			// Review renews the lease. Queue must carry the renewed descriptor.
			const reviewedStage = terms.files[0].stage;
			expect(reviewedStage.deadline).toBeGreaterThanOrEqual(stage.deadline);
			await expect(panel).toContainText(`Source clip · ${seconds}.000 seconds`);
			await expect(panel).toContainText("854 × 480");
			await expect(panel).toContainText("H.264");
			await expect(panel).toContainText(audio ? "cleaned MP4, AAC-LC audio" : "MP4, video only");
			if (audio)
				await expect(panel).toContainText(
					"ToAPIs receives the source audio even when Generate audio is off.",
				);
			await expect(panel).toContainText(
				clean ? /cleaned and verified/ : /keeps its metadata.*unchanged/,
			);
			await expect(panel).toContainText(`${prepared.length.toLocaleString("en-US")} bytes`);
			await expect(panel).toContainText("Slot 1 · Copy 1 · First upload");
			if (flashWidth) {
				expect(reviewed.operationKey).toEqual(flashEditOperation.key);
				expect(terms.access.state).toBe("listed");
				expect(terms.preview.prompt).toBe("[Prompt hidden]");
				expect(await response.text()).not.toContain(flashPrompt);
				await expect(panel).toContainText("Seedance 2.5 Flash");
				await expect(panel).toContainText("Total unknown.");
				await expect(panel).not.toContainText("per million total tokens");
				await expect(panel).toContainText("15 seconds");
				await expect(panel).toContainText(/not individually live-tested/);
				await expect(panel).toContainText(/adaptive framing/i);
				await expect(panel).toContainText(/result count/i);
			} else await expect(panel).toContainText("$6 per million total tokens");
			await expect(panel).not.toContainText(/complete source-clip URL|30-second Save limit/);
			await panel.getByText("Outgoing request", { exact: true }).press("Enter");
			if (flashWidth)
				expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
					flashWidth,
				);
			await expect(panel).toContainText(`1 upload · POST ${endpoint}`);
			const queue = panel.getByRole("button", { name: "Queue 1 request" });
			const editConsent = panel.getByRole("checkbox", {
				name: flashWidth
					? /Gallery/i
					: /let ToAPIs use this MP4.*unknown charge.*15-second Save limit/,
			});
			const transfer = panel.getByRole("checkbox", {
				name: "I accept the unknown cost of the new uploads.",
			});
			const consents = [editConsent, transfer];
			if (flashWidth) consents.push(panel.getByRole("checkbox", { name: flashTotalAcceptance }));
			await expect(panel.getByRole("checkbox")).toHaveCount(consents.length);
			for (const consent of consents) {
				await expect(consent).not.toBeChecked();
				await expect(queue).toBeDisabled();
				await consent.press("Space");
			}
			for (const consent of consents) {
				await consent.press("Space");
				await expect(queue).toBeDisabled();
				await consent.press("Space");
			}
			const accepted = {
				...reviewed,
				token: terms.token,
				acceptTerms: true,
				...(flashWidth && { acceptUnknown: true }),
				batch: { ...reviewed.batch, terms: terms.batch.terms, acceptUploadCost: true },
				draft: { ...reviewed.draft, frames: [{ kind: "file", stage: reviewedStage }] },
			};
			// The reviewed Generate audio setting is bound to the signed edit.
			const refused = await ownerRequest(page).post(`${origin}/video/file-queue`, {
				headers: { origin },
				data: audio
					? { ...accepted, draft: { ...accepted.draft, generate_audio: true } }
					: { ...accepted, batch: { ...accepted.batch, acceptUploadCost: false } },
			});
			expect(refused.status()).toBe(audio ? 400 : 409);
			if (flashWidth) {
				for (const change of [
					{ acceptTerms: false },
					{ acceptUnknown: false },
					...(provisionalToken ? [{ token: provisionalToken }] : []),
				]) {
					const missing = await ownerRequest(page).post(`${origin}/video/file-queue`, {
						headers: { origin },
						data: { ...accepted, ...change },
					});
					expect(missing.status()).toBe(400);
				}
			}
			await expect(queue).toBeEnabled();
			expect(fixture.requests).toHaveLength(preflight);
			const queued = page.waitForResponse("**/video/file-queue");
			const responses: Promise<string>[] = [];
			const collect = (response: import("@playwright/test").Response) => {
				if (
					response.ok() &&
					/application\/json|text\/html/.test(response.headers()["content-type"] ?? "")
				)
					responses.push(response.text());
			};
			if (flashWidth) page.on("response", collect);
			await queue.press("Enter");
			const submission = await queued;
			expect(submission.status(), await submission.text()).toBe(200);
			expect(submission.request().postDataJSON()).toEqual(accepted);
			const { jobId } = await submission.json();
			const receipt = page.getByRole("link", { name: "View job", exact: true });
			await expect(receipt).toHaveAttribute("href", `/jobs/${jobId}`);
			await receipt.press("Enter");
			await expect(page).toHaveURL(`${origin}/jobs/${jobId}`);
			const open = page.getByRole("link", { name: "Open saved video" });
			await expect(open).toBeVisible({ timeout: 25_000 });
			await expect(page.getByRole("list", { name: "File uploads" })).toContainText(
				"Source clip · File uploaded",
			);
			await expect(page.locator("body")).not.toContainText(privateData);
			await expect.poll(() => readdir(scratch)).toEqual([]);
			expect(
				fixture.requests.filter(
					({ method, path }) => method === "POST" && !path.startsWith("/dns/"),
				),
			).toEqual([
				{ path: "/toapis/video-upload", method: "POST", key: providerFixtureKeys.restricted },
				{ path: "/toapis/video-submit", method: "POST", key: providerFixtureKeys.restricted },
			]);
			expect(fixture.uploads).toHaveLength(1);
			const [uploaded] = fixture.uploads;
			expect([uploaded.name, uploaded.type, uploaded.size]).toEqual([
				"source.mp4",
				"video/mp4",
				prepared.length,
			]);
			const wire = Buffer.from(await uploaded.arrayBuffer());
			expect(prepared.equals(wire)).toBe(true);
			expect(createHash("sha256").update(wire).digest("hex")).toBe(reviewedStage.digest);
			if (audio) {
				expect(aacEncoder(wire)).toEqual(Buffer.alloc(12));
				expect(wire.includes("Lavc")).toBe(false);
			}
			expect(fixture.bodies).toEqual([
				{
					model: selectedModel,
					prompt: flashWidth ? flashPrompt : prompt,
					video_operation: "edit",
					duration: -1,
					aspect_ratio: "adaptive",
					resolution,
					generate_audio: generateAudio,
					output_format: "mp4",
					return_last_frame: false,
					disable_nsfw: false,
					video_with_roles: [{ url: hosted, role: "reference_video" }],
					client_business_id: `siluet-${jobId}`,
				},
			]);
			expect(fixture.requests.map(({ path }) => path).join(" ")).not.toMatch(privateData);
			expect(fixture.requests.map(({ path }) => path)).not.toContain("/unexpected");
			const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
			expect(storage).not.toMatch(privateData);
			await open.press("Enter");
			await expect(page).toHaveURL(/\/gallery\/[a-f0-9-]+$/);
			if (flashWidth) {
				page.off("response", collect);
				expect(responses.length).toBeGreaterThan(0);
				for (const body of await Promise.all(responses)) expect(body).not.toMatch(privateData);
			}
			const gallery = page.url();
			await server.stop();
			expect(server.diagnostics()).not.toMatch(privateData);
			server = undefined;
			await fixture.stop();
			await checkRecords(directory, jobId, prepared.length);
			server = await startStudio(directory, port, false, env, build);
			await offlineOriginal(page, gallery, result);
			expect(external).toEqual([]);
			expect(server.diagnostics()).not.toMatch(privateData);
		} finally {
			release.resolve();
			await server?.stop();
			await fixture.stop();
			await rm(root, { recursive: true, force: true });
		}
	});
}

test("M3 MP4 uploads two Mini references in order, repeats the first and reopens offline", async ({
	page,
}) => {
	test.skip(!!build, "Exercise Mini in production and Flash in the isolated build.");
	test.setTimeout(120_000);
	const root = await createOwnerDirectory();
	const directory = join(root, "studio");
	const result = h264Aac();
	const fixture = mp4Fixture(result, mini);
	const env = { ...fixture.env, XDG_CACHE_HOME: join(root, "pricing") };
	const external: string[] = [];
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		const feed = toapisFeed({
			...toapisSnapshot,
			models: {
				...toapisSnapshot.models,
				[mini]: { ...toapisSnapshot.models[model], source: mini },
			},
			rates: [
				...toapisSnapshot.rates,
				{ model: mini, tier: { resolution: "720p", has_video_input: "true" }, usd: "3.14159" },
			],
		});
		await writeReviewPricing(env.XDG_CACHE_HOME, 0, undefined, {}, feed);
		server = await startStudio(directory, "0", false, env, build);
		const { origin, port } = server.origin;
		await page.route(
			(url) => url.origin !== origin,
			(route) => {
				external.push(route.request().url());
				return route.abort();
			},
		);
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
		await page.goto(`${origin}/settings/providers/toapis/models`);
		const inventory = page.waitForResponse("**/providers/inventory");
		await page.getByRole("button", { name: "Check again: video models" }).click();
		expect((await inventory).ok()).toBe(true);
		const local = await miniReferences(page, origin);
		await local.check();
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await page.getByLabel("Duration (seconds)").selectOption("4");
		await page.getByRole("radio", { name: "9:16", exact: true }).check();
		const preflight = fixture.requests.length;
		const add = page.getByRole("button", { name: "Add a reference video" });
		await add.click();
		await add.click();
		const group = page.getByRole("group", { name: "Video references", exact: true });
		await expect(group.getByRole("textbox")).toHaveCount(0);
		await expect(group).toHaveAccessibleDescription(/Repeats count toward the 15-second total/);
		await expect(add).toHaveCount(0);
		const first = join(root, name);
		const second = join(root, "private-take-2.mp4");
		await sourceClip(first, "original");
		await sourceClip(second, "aac");
		// Choose the same file twice through the picker, then move the AAC clip between them.
		for (const [index, path] of [first, first, second].entries()) {
			const input = group.getByLabel(`Video reference ${index + 1}`, { exact: true });
			if (index === 2) {
				// A two-second edit still counts the entire 15-second soundtrack.
				await input.setInputFiles({ name, mimeType: "video/mp4", buffer: trimmedLowRateClip() });
				await expect(group).toContainText("2.000 seconds · 15 seconds counted");
				await expect(group).toHaveAccessibleDescription(/exceed 15 seconds in total/);
				await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
				expect(fixture.requests).toHaveLength(preflight);
				await group.getByRole("button", { name: "Remove the file for video reference 3" }).click();
			}
			const staging = waitForStage(page);
			await input.setInputFiles(path);
			const staged = await staging;
			expect(staged.request().headers()["x-siluet-mini-mp4"]).toBe("1");
			expect(staged.status()).toBe(200);
		}
		await expect(group.getByText("Cleaned copy ready.")).toHaveCount(3);
		await group.getByRole("button", { name: "Move up video reference 3" }).click();
		await expect(group.getByText(/private-take/)).toHaveText([
			/private-take\.mp4/,
			/private-take-2\.mp4/,
			/private-take\.mp4/,
		]);
		const panel = page.getByRole("region", { name: "Review", exact: true });
		const reviewing = page.waitForResponse("**/video/file-review");
		await panel.getByRole("button", { name: "Review request" }).click();
		const review = await reviewing;
		expect(review.status(), await review.text()).toBe(200);
		expect(await review.text()).not.toMatch(privateData);
		expect(review.request().postData()).not.toMatch(privateData);
		const terms = await review.json();
		const [one, two, three] = terms.files;
		expect(one.stage.digest).toBe(three.stage.digest);
		expect(one.stage.digest).not.toBe(two.stage.digest);
		expect(terms).toMatchObject({
			blockers: [],
			uploadEndpoint: endpoint,
			uploads: 2,
			batch: { terms: { requiresUploadConsent: true } },
			preview: {
				video_with_roles: [1, 2, 3].map((position) => ({
					role: "reference_video",
					url: `[Video reference ${position} MP4 upload]`,
				})),
			},
		});
		await expect(panel.getByText(/^Video reference \d · 4\.000 seconds/)).toHaveText([
			/Video reference 1 .*cleaned MP4, video only/,
			/Video reference 2 .*cleaned MP4, AAC-LC audio/,
			/Video reference 3 .*cleaned MP4, video only/,
		]);
		await expect(panel).toContainText("repeated upload links");
		await expect(panel).toContainText(
			"Siluet has not tested uploaded MP4 links in a live Mini generation.",
		);
		await expect(panel).toContainText("up to 15 seconds");
		await expect(panel).toContainText("$3.14159 per million total tokens");
		await expect(panel).not.toContainText(/never opens|public video|signed quer/);
		await panel.getByText("Outgoing request", { exact: true }).click();
		await expect(panel).toContainText(`2 uploads · POST ${endpoint} · in reference order`);
		const queue = panel.getByRole("button", { name: "Queue 1 request" });
		const consents = [
			/use the reviewed video references, including any source audio/,
			/I accept the unknown price and Gallery Save limitations/,
			/I accept the unknown cost of the new uploads/,
		].map((name) => panel.getByRole("checkbox", { name }));
		for (const checkbox of consents) {
			await expect(checkbox).not.toBeChecked();
			await checkbox.check();
		}
		for (const checkbox of consents) {
			await checkbox.uncheck();
			await expect(queue).toBeDisabled();
			await checkbox.check();
		}
		await expect(queue).toBeEnabled();
		expect(fixture.requests).toHaveLength(preflight);
		const queued = page.waitForResponse("**/video/file-queue");
		await queue.click();
		const submission = await queued;
		expect(submission.status(), await submission.text()).toBe(200);
		expect(submission.request().postData()).not.toMatch(privateData);
		expect(submission.request().postDataJSON()).toMatchObject({
			operationKey: { model: mini, operation: "video-reference-to-video" },
			token: terms.token,
			acceptTerms: true,
			acceptUnknown: true,
			batch: { terms: terms.batch.terms, acceptUploadCost: true },
			draft: { references: [one, two, three].map(({ stage }) => ({ kind: "file", stage })) },
		});
		const { jobId } = await submission.json();
		await viewQueuedJob(page, jobId);
		const open = page.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 25_000 });
		await expect(
			page.getByText(
				"Video reference 1 · Video reference 2 · Video reference 3 · 3 references · 2 files",
			),
		).toBeVisible();
		await expect(page.getByRole("list", { name: "File uploads" }).getByRole("listitem")).toHaveText(
			[/Video reference 1 · File uploaded/, /Video reference 2 · File uploaded/],
		);
		await expect(page.locator("body")).not.toContainText(privateData);
		expect(
			fixture.requests
				.filter(({ method, path }) => method === "POST" && !path.startsWith("/dns/"))
				.map(({ path }) => path),
		).toEqual(["/toapis/video-upload", "/toapis/video-upload", "/toapis/video-submit"]);
		expect(fixture.uploads).toHaveLength(2);
		for (const [index, file] of fixture.uploads.entries()) {
			expect([file.name, file.type]).toEqual(["source.mp4", "video/mp4"]);
			const bytes = Buffer.from(await file.arrayBuffer());
			expect(createHash("sha256").update(bytes).digest("hex")).toBe(
				terms.files[index].stage.digest,
			);
			expect(bytes.includes(marker)).toBe(false);
		}
		expect(fixture.bodies).toEqual([
			{
				model: mini,
				prompt,
				duration: 4,
				resolution: "720p",
				aspect_ratio: "9:16",
				generate_audio: true,
				disable_nsfw: false,
				return_last_frame: false,
				video_with_roles: [hosted, secondHosted, hosted].map((url) => ({
					url,
					role: "reference_video",
				})),
				client_business_id: `siluet-${jobId}`,
			},
		]);
		expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
			privateData,
		);
		await open.click();
		await expect(page).toHaveURL(/\/gallery\/[a-f0-9-]+$/);
		const gallery = page.url();
		await server.stop();
		expect(server.diagnostics()).not.toMatch(privateData);
		server = undefined;
		await fixture.stop();
		await checkRecords(directory, jobId, one.stage.size, two.stage.size);
		server = await startStudio(directory, port, false, env, build);
		await offlineOriginal(page, gallery, result);
		expect(external).toEqual([]);
		expect(server.diagnostics()).not.toMatch(privateData);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(root, { recursive: true, force: true });
	}
});
