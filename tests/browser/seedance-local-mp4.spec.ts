import { createHash } from "node:crypto";
import { appendFile, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openDiagnosticStore } from "../../src/lib/server/db/diagnostic-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { m1Clip } from "../fixtures/video/m1-mp4";
import { writeMp4BudgetFixture } from "../fixtures/video/m1-mp4-bounds";
import { m2Clip } from "../fixtures/video/m2-mp4";
import { box, payload, retimeClip } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { seekThenPlay } from "./saved-video-playback";
import { test } from "./studio-test";

const build = process.env.SILUET_MP4_FIXTURE_BUILD;
const model = "seedance-2-5";
const prompt = "Change the background to a harbour at dawn.";
const name = "private-take.mp4";
const marker = "private-mp4-metadata";
const hosted = "https://private-upload.example.org/hosted-take.mp4?sig=private-receipt";
const uploadId = "private-upload-id";
const endpoint = "https://api.toapis.com/v1/uploads/videos";
const privateData =
	/private-take|private-mp4-metadata|private-upload|hosted-take|private-receipt|secret-result/;
const stageRoute = "**/video/files/*/video";

async function edit(page: Page, origin: string) {
	await page.goto(`${origin}/video?model=toapis:${model}`);
	await page.getByRole("radio", { name: "Edit video" }).check();
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
}

test("M1b production keeps the local source picker and staging route closed", async ({ page }) => {
	test.skip(!!build, "Exercise the production hold on the ordinary build.");
	const directory = await createOwnerDirectory();
	const fixture = startProviderFixtures();
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await edit(page, origin);
		await expect(page.getByLabel("Attach MP4")).toHaveCount(0);
		await expect(page.getByRole("textbox", { name: "Source clip" })).toBeVisible();
		const path = `${origin}/video/files/${crypto.randomUUID()}/video`;
		const headers = {
			origin,
			"content-type": "application/octet-stream",
			"x-siluet-stage-generation": "1",
		};
		const owner = ownerRequest(page);
		expect((await owner.post(path, { headers, data: m1Clip() })).status()).toBe(404);
		expect((await owner.post(path, { headers, data: Buffer.alloc(512 * 1024 + 1) })).status()).toBe(
			413,
		);
		expect(fixture.requests).toEqual([]);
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

async function sourceClip(path: string, source: "limit" | "original" | "aac") {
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
	} else await writeFile(path, m1Clip());
	await appendFile(path, extra);
}

function editFixture(result: Buffer) {
	const bodies: unknown[] = [];
	const uploads: File[] = [];
	const provider = seedanceProvider(result, async (request) => {
		const body = await request.json();
		bodies.push(body);
		return body.client_business_id;
	});
	const fixture = startProviderFixtures(async (request, path) => {
		if (path !== "/toapis/video-upload") return provider(request, path);
		const form = await request.formData();
		const file = form.get("file");
		if (!(file instanceof File) || [...form.keys()].length !== 1)
			return new Response(null, { status: 400 });
		uploads.push(file);
		return Response.json({
			success: true,
			data: { id: uploadId, url: hosted, mime_type: "video/mp4", size: file.size },
		});
	});
	return { ...fixture, bodies, uploads };
}

async function checkRecords(directory: string, jobId: string, size: number) {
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
		const events = await store.use((tx) => tx.page());
		expect(events.filter(({ type }) => type === "upload.succeeded")).toMatchObject([
			{
				http: { method: "POST", endpoint },
				detail: { bytes: size, mime: "video/mp4", position: 1, retriesUsed: 0 },
			},
		]);
		for (const event of events.filter(({ type }) => type.startsWith("upload.")))
			expect(event.detail).not.toHaveProperty("duration");
		expect(JSON.stringify(events)).not.toMatch(privateData);
	} finally {
		await store.close();
	}
}

for (const { source, seconds, journey } of [
	{ source: "limit", seconds: 15, journey: "M1b fixture MP4 cleaned at 60 MB" },
	{ source: "original", seconds: 4, journey: "M1b fixture MP4 original with Review when ready" },
	{
		source: "aac",
		seconds: 4,
		journey: "M2 fixture MP4 cleaned with AAC-LC and Generate audio off",
	},
] as const) {
	const clean = source !== "original";
	const audio = source === "aac";
	test(`${journey} reaches verified Save and reopens offline`, async ({ page }) => {
		test.skip(!build, "Requires the isolated MP4 fixture build.");
		test.setTimeout(120_000);
		const root = await createOwnerDirectory();
		const directory = join(root, "studio");
		const path = join(root, name);
		const result = retimeClip(m1Clip(), seconds, 4);
		const fixture = editFixture(result);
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
			await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
			if (clean) {
				await page.goto(`${origin}/settings/providers/toapis/models`);
				await page.getByRole("button", { name: "Check again: video models" }).click();
				await expect(page.getByText(/ToAPIs listed seedance-2-5 for this key/)).toBeVisible();
			} else {
				await page.goto(`${origin}/settings/privacy`);
				await page.getByRole("switch", { name: "Remove metadata before upload" }).uncheck();
				await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
			}
			await edit(page, origin);
			let preflight = fixture.requests.length;
			const panel = page.getByRole("region", { name: "Review", exact: true });
			const review = panel.getByRole("button", { name: "Review request" });
			const attach = page.getByLabel("Attach MP4", { exact: true });
			const scratch = join(directory, "scratch", "av");
			if (audio) await expect(attach).toHaveAccessibleDescription(/with optional AAC-LC audio/);
			if (source === "limit") {
				// A 3.9 s clip fails locally, before any provider transfer or Review.
				const refused = page.waitForResponse(stageRoute);
				await attach.setInputFiles({
					name,
					mimeType: "video/mp4",
					buffer: retimeClip(m1Clip(), 39, 40),
				});
				expect((await refused).status()).toBe(422);
				await expect(page.getByText(/outside the supported MP4 profile/)).toBeVisible();
				await expect(page.getByText(/300–6,000 px per edge/).first()).toBeVisible();
				await expect(review).toBeDisabled();
				expect(await readdir(scratch)).toEqual([]);
				expect(fixture.requests).toHaveLength(preflight);
				await page.getByRole("button", { name: "Remove the source clip file" }).click();
			} else if (!clean) {
				await page.route(stageRoute, async (route) => {
					if (route.request().method() === "POST") await release.promise;
					await route.continue();
				});
			}

			const staging = page.waitForResponse(
				(response) =>
					response.request().method() === "POST" &&
					response.url().endsWith("/video") &&
					response.url().includes("/video/files/"),
			);
			await attach.setInputFiles(path);
			await expect(page.getByRole("textbox", { name: "Source clip" })).toHaveCount(0);
			let reviewing = page.waitForResponse("**/video/file-review");
			if (!clean) {
				await expect(page.getByRole("progressbar", { name: / · Source clip$/ })).toBeVisible();
				await review.click();
				expect(await (await reviewing).json()).toMatchObject({
					provisional: true,
					files: [],
					unresolved: ["video properties"],
				});
				await expect(panel.getByRole("checkbox")).toHaveCount(0);
				await expect(panel.getByRole("button", { name: /Queue/ })).toHaveCount(0);
				reviewing = page.waitForResponse("**/video/file-review");
				const wait = panel.getByRole("button", { name: "Review when ready" });
				await expect(wait).toBeEnabled();
				await wait.click();
				await expect(panel).toContainText("Preparing files · will open Review when ready");
				expect(fixture.requests).toHaveLength(preflight);
				release.resolve();
			}

			const staged = await staging;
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
			if (clean) await review.click();
			let response = await reviewing;
			if (!clean) {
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
					generate_audio: !audio,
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
			await expect(panel).toContainText("$6 per million total tokens");
			await expect(panel).not.toContainText(/complete source-clip URL|30-second Save limit/);
			await panel.getByText("Outgoing request", { exact: true }).click();
			await expect(panel).toContainText(`1 upload · POST ${endpoint}`);
			const queue = panel.getByRole("button", { name: "Queue 1 request" });
			const editConsent = panel.getByRole("checkbox", {
				name: /let ToAPIs use this MP4.*unknown charge.*15-second Save limit/,
			});
			const transfer = panel.getByRole("checkbox", {
				name: "I accept the unknown cost of the new uploads.",
			});
			await expect(editConsent).not.toBeChecked();
			await expect(transfer).not.toBeChecked();
			await editConsent.check();
			await expect(queue).toBeDisabled();
			const accepted = {
				...reviewed,
				token: terms.token,
				acceptTerms: true,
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
			await transfer.check();
			await expect(queue).toBeEnabled();
			expect(fixture.requests).toHaveLength(preflight);
			const queued = page.waitForResponse("**/video/file-queue");
			await queue.click();
			const submission = await queued;
			expect(submission.status(), await submission.text()).toBe(200);
			expect(submission.request().postDataJSON()).toEqual(accepted);
			const { jobId } = await submission.json();
			await viewQueuedJob(page, jobId);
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
			if (audio) {
				expect(aacEncoder(wire)).toEqual(Buffer.alloc(12));
				expect(wire.includes("Lavc")).toBe(false);
			}
			expect(fixture.bodies).toEqual([
				{
					model,
					prompt,
					video_operation: "edit",
					duration: -1,
					aspect_ratio: "adaptive",
					resolution: "720p",
					generate_audio: !audio,
					output_format: "mp4",
					return_last_frame: false,
					disable_nsfw: false,
					video_with_roles: [{ url: hosted, role: "reference_video" }],
					client_business_id: expect.stringMatching(/^siluet-[a-f0-9-]{36}$/),
				},
			]);
			expect(fixture.requests.map(({ path }) => path).join(" ")).not.toMatch(privateData);
			const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
			expect(storage).not.toMatch(privateData);
			await open.click();
			await expect(page).toHaveURL(/\/gallery\/[a-f0-9-]+$/);
			const gallery = page.url();
			await server.stop();
			expect(server.diagnostics()).not.toMatch(privateData);
			server = undefined;
			await fixture.stop();
			await checkRecords(directory, jobId, prepared.length);
			server = await startStudio(directory, port, false, env, build);
			await page.goto(gallery);
			const video = page.getByLabel("Saved video playback");
			await expect(video).toBeVisible();
			if ((await seekThenPlay(page, video)) === false)
				test.info().annotations.push({
					type: "playback",
					description: "H.264 unavailable, verified fallback.",
				});
			const downloading = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download video" }).press("Enter");
			expect((await readFile(await (await downloading).path())).equals(result)).toBe(true);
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
