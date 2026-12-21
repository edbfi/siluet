import { mkdir, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { deliveryRevision } from "../../src/lib/server/db/delivery-revision";
import { firstPairWork } from "../../src/lib/server/db/pair-completion";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { fileIdentity, writeTextFrameClip } from "../fixtures/video/text-frame-mp4";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { loadSavedVideo, playAfterSeek, playsH264 } from "./saved-video-playback";
import { test } from "./studio-test";
import { pairBuild } from "./wide-qualification";

test.skip(!process.env.SILUET_PAIR_CANDIDATE, "Guarded HappyWan qualification only");

const task = { object: "generation.task", model: "happywan", id: "pair_five" };
const prompt = "Grass in the wind";
const key = providerFixtureKeys.restricted;
const alternateFrame = "https://cdn.example.net/alternate?sig=example%2B2#j2";
const privateLink = /93\.184\.216\.34|example%2B2|#j2/;
const shape = { width: 1920, height: 1080 };

async function composePair(page: Page, origin: string) {
	await connectProvider(page, origin, "toapis", key);
	await page.goto(`${origin}/settings/providers/toapis/models`);
	const checking = page.waitForResponse("**/providers/inventory");
	await page.getByRole("button", { name: "Check again: video models" }).click();
	expect((await checking).ok()).toBe(true);
	await page.goto(`${origin}/video`);
	await page.getByLabel("Video model and provider").selectOption("toapis:happywan");
	await page.getByRole("radio", { name: "Text to video", exact: true }).check();
	const frame = page.getByRole("checkbox", { name: "Save last frame as JPEG", exact: true });
	await expect(frame).not.toBeChecked();
	await frame.check();
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
	const panel = page.getByRole("region", { name: "Review", exact: true });
	const button = page.getByRole("button", { name: "Queue 1 request" });
	const total = panel.getByRole("checkbox", { name: "I accept the unknown total charge." });
	const save = panel.getByRole("checkbox", {
		name: /risk of a charge even if either file is missing/,
	});
	const reviewButton = page.getByRole("button", { name: "Review request" });
	return { frame, panel, reviewButton, button, total, save };
}

async function queue(page: Page, origin: string) {
	const { frame, panel, reviewButton, button, total, save } = await composePair(page, origin);
	await frame.uncheck();
	const single = page.waitForResponse("**/video/review");
	await reviewButton.click();
	const ordinary = await single;
	expect(ordinary.ok()).toBe(true);
	expect(ordinary.request().postDataJSON().draft.options).not.toHaveProperty("return_last_frame");
	await expect(reviewButton).toBeEnabled();
	await frame.check();
	const ready = page.waitForResponse("**/video/review");
	await reviewButton.click();
	const review = await ready;
	const input = review.request().postDataJSON();
	const reply = await review.json();
	expect(input.draft.options.return_last_frame).toBe(true);
	expect(reply.preview.return_last_frame).toBe(true);
	const accepted = {
		...input,
		batch: { ...input.batch, terms: reply.batch.terms, acceptUploadCost: false },
		token: reply.token,
		acceptTerms: true,
		acceptUnknown: true,
	};
	const submit = (data: unknown) =>
		ownerRequest(page).post(`${origin}/video/queue`, { headers: { origin }, data });
	for (const missing of [{ acceptTerms: false }, { acceptUnknown: false }]) {
		const declined = await submit({ ...accepted, ...missing });
		expect(declined.status()).toBe(400);
		expect(await declined.json()).toEqual({ error: "invalid" });
	}
	await expect(panel).toContainText("last frame as a JPEG");
	for (const box of [total, save]) {
		await expect(box).not.toBeChecked();
		await box.check();
		await expect(button).toBeDisabled();
		await box.uncheck();
	}
	await total.check();
	await save.check();
	const queued = page.waitForResponse("**/video/queue");
	await button.click();
	const result = await queued;
	expect(result.request().postDataJSON()).toEqual(accepted);
	const { jobId } = await result.json();
	expect(jobId).toBeTruthy();
	expect(await (await submit(accepted)).json()).toMatchObject({ jobId });
	return jobId as string;
}

async function savedPair(archive: string, directory: string, id: string, digests: string[]) {
	const { openInstallation, markerVersion }: typeof import("../../src/lib/server/db/installation") =
		await import(resolve(archive, "src/lib/server/db/installation.ts"));
	expect(markerVersion).toBe("p15");
	const installation = await openInstallation(directory);
	try {
		return await installation.use(async (db) => {
			expect(await db.all(sql`SELECT id FROM image_job`)).toEqual([{ id }]);
			const work = await firstPairWork(db, id, Date.now(), "settle");
			if (!work?.job.contract || !work.job.billing) throw Error("Missing signed, billed pair.");
			const { job, members } = work;
			expect(job.task_id).toBe(task.id);
			expect(JSON.parse(work.job.billing)).toEqual({
				status: "settled",
				credits: "5",
				usd: "0.025",
			});
			expect(JSON.parse(work.job.contract)).toMatchObject({
				inputTags: [],
				delivery: {
					issuer: "shared-original",
					version: 2,
					kind: "video-and-last-frame",
					rowDigest: "480052c037709447560088a4f6ba9ba2b2d993748009a61ad9f201b5a27d7fe1",
					settings: {
						duration: 5,
						ratio: "16:9",
						resolution: "1080p",
						audio: true,
						watermark: false,
						return_last_frame: true,
					},
					result: { count: 1, roles: ["video", "last-frame"] },
				},
			});
			return Promise.all(
				digests.map(async (digest, index) => {
					const position = index + 1;
					const member = members.find((m) => m.position === position);
					if (!member?.writing_attempt) throw Error("Missing pair capture.");
					const revision = deliveryRevision(job, member.writing_attempt, position, digest);
					expect(member).toMatchObject({
						revision,
						digest,
						classification: "verified",
						available: 1,
						attempt: null,
						due: null,
						hold: null,
					});
					expect((await fileIdentity(join(directory, `original-${revision}`))).sha256).toBe(digest);
					return revision;
				}),
			);
		});
	} finally {
		await installation.close();
	}
}

async function checkFrameCover(page: Page, origin: string, id: string) {
	const path = `/gallery/${id}`;
	const requests: string[] = [];
	const observe = (request: { url(): string }) => {
		const url = new URL(request.url());
		if (url.pathname.startsWith(`${path}/`)) requests.push(url.pathname);
	};
	page.on("request", observe);
	try {
		const preview = page.waitForResponse((r) => r.url().startsWith(`${origin}${path}/thumbnail/`));
		await page.goto(`${origin}/gallery`);
		const tile = page.locator(`a[href="${path}"]`);
		await expect(tile).toContainText("Last frame");
		await expect(tile).not.toContainText("▶");
		const image = tile.locator("img");
		const response = await preview;
		const revision = response.headers()["x-siluet-revision"];
		expect(revision).toMatch(/^[a-f0-9]{32}$/);
		const endpoint = `${path}/thumbnail/2/${revision}`;
		expect(response.url()).toBe(origin + endpoint);
		const wrong = `${origin}${path}/thumbnail/1/${revision}`;
		expect((await page.request.get(wrong)).status()).toBe(401);
		expect((await ownerRequest(page).get(wrong, { headers: { origin } })).status()).toBe(404);
		expect(response.status()).toBe(200);
		expect(response.headers()["content-type"]).toBe("image/webp");
		await expect
			.poll(() => image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]))
			.toEqual([640, 480]);
		await image.evaluate((node) => (node.style.transform = "translateY(200vh)"));
		await expect(image).not.toHaveAttribute("src", /.+/);
		const retained = page.waitForResponse(origin + endpoint);
		await image.evaluate((node) => (node.style.transform = ""));
		expect((await retained).status()).toBe(204);
		await expect(image).toHaveAttribute("src", /^blob:/);
		expect(requests).toEqual([endpoint, endpoint]);
	} finally {
		page.off("request", observe);
	}
}

async function checkPairGallery(
	page: Page,
	origin: string,
	id: string,
	revisions: string[],
	digests: string[],
	directory: string,
) {
	const galleryPath = `/gallery/${id}`;
	const item = `${origin}${galleryPath}`;
	const poster = `${galleryPath}/poster/1/${revisions[0]}`;
	const posted: number[] = [];
	const unexpected: string[] = [];
	page.on("request", (request) => {
		const path = new URL(request.url()).pathname;
		// A range request from the player can reach Playwright after Back.
		// Attribute it to the document that initiated it.
		const source = request.headers().referer || page.url();
		if (new URL(source).pathname === "/gallery" && path.startsWith(`${galleryPath}/media/`))
			unexpected.push(`Grid read ${path}`);
	});
	const fetched: number[] = [];
	const rangeSizes: number[] = [];
	page.on("response", (response) => {
		const path = new URL(response.url()).pathname;
		if (!path.startsWith(`${galleryPath}/`)) return;
		const request = response.request();
		if (path === poster && request.method() === "POST") posted.push(response.status());
		else if (path === poster && request.method() === "GET") fetched.push(response.status());
		else if (
			/\/(thumbnail|poster)(\/|$)/.test(path) ||
			(path.includes("/media/") && request.method() === "POST")
		)
			unexpected.push(`${request.method()} ${path}`);
		if (path === `${galleryPath}/media/1/${revisions[0]}` && response.status() === 206) {
			const headers = response.headers();
			const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers["content-range"]);
			const length = Number(headers["x-siluet-length"]);
			rangeSizes.push(range && Number(range[2]) - Number(range[1]) + 1 === length ? length : -1);
		}
	});
	await page.getByRole("link", { name: "Open saved result", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Last frame", exact: true })).toBeVisible();
	const still = page.getByAltText("Saved last frame");
	await expect
		.poll(() => still.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]))
		.toEqual([1920, 1080]);
	await page.getByRole("link", { name: "Back to Gallery" }).click();
	const tile = page.locator(`a[href="${galleryPath}"]`);
	await expect(tile).toHaveCount(1);
	await expect(tile).toContainText("Video and last frame");
	await expect(tile).toContainText("▶");
	await expect(tile.locator("video,img")).toHaveCount(0);
	expect([posted, fetched]).toEqual([[], []]);
	await tile.click();
	const player = await loadSavedVideo(page);
	await expect(player).toHaveAttribute("src", `${galleryPath}/playback/1/${revisions[0]}`);
	const playable = await playsH264(player);
	if (playable) {
		await playAfterSeek(player, 1);
		await expect.poll(() => posted, { timeout: 15000 }).toEqual([204]);
		expect(rangeSizes.length).toBeGreaterThan(0);
		expect(rangeSizes.every((n) => n > 0 && n <= 1024 * 1024)).toBe(true);
	} else {
		await expect(
			page.getByText("This browser can't play this video.", { exact: false }),
		).toBeVisible();
	}
	await page.getByRole("link", { name: "Back to Gallery" }).click();
	await expect(tile).toContainText("▶");
	await expect(tile.locator("video")).toHaveCount(0);
	if (playable) {
		await expect
			.poll(() => tile.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
			.toBeGreaterThan(0);
		expect(fetched).toEqual([200]);
	} else await expect(tile.locator("img")).toHaveCount(0);
	await tile.click();
	if (playable) await playAfterSeek(await loadSavedVideo(page), 1);
	const copies: string[] = [];
	const actions = (name: string) => page.getByRole("region", { name, exact: true });
	for (const [i, revision] of revisions.entries()) {
		const label = i === 0 ? "video" : "last frame";
		const group = actions(i === 0 ? "Video" : "Last frame");
		const link = group.getByRole("link", { name: `Download ${label}`, exact: true });
		await expect(link).toHaveAttribute(
			"href",
			`${galleryPath}/media/${i + 1}/${revision}?download=1`,
		);
		const [download] = await Promise.all([page.waitForEvent("download"), link.press("Enter")]);
		expect((await fileIdentity(await download.path())).sha256).toBe(digests[i]);
		const response = page.waitForResponse(`${item}/export/${i + 1}/${revision}`);
		await group.getByRole("button", { name: "Export on this machine", exact: true }).click();
		const exported = await response;
		expect(exported.request().method()).toBe("POST");
		expect(exported.status()).toBe(200);
		const { path } = await exported.json();
		expect(dirname(path)).toBe(join(await realpath(directory), "exports"));
		expect(path.endsWith(i === 0 ? ".mp4" : ".jpg")).toBe(true);
		expect((await fileIdentity(path)).sha256).toBe(digests[i]);
		copies.push(path);
	}
	expect(posted).toEqual(playable ? [204] : []);
	expect(unexpected).toEqual([]);
	const remove = (name: string) =>
		actions(name).getByRole("link", { name: "Remove both from Gallery" });
	await remove("Video").click();
	await expect(page).toHaveURL(`${item}/remove?position=1&revision=${revisions[0]}`);
	await page.getByRole("link", { name: "Cancel" }).click();
	await remove("Last frame").click();
	await expect(page).toHaveURL(`${item}/remove?position=2&revision=${revisions[1]}`);
	await page.getByRole("button", { name: "Remove both", exact: true }).click();
	await expect(page).toHaveURL(`${origin}/gallery`);
	await expect(tile).toHaveCount(0);
	for (const [i, path] of copies.entries())
		expect((await fileIdentity(path)).sha256).toBe(digests[i]);
	for (const [i, revision] of revisions.entries()) {
		const response = await ownerRequest(page).get(`${item}/media/${i + 1}/${revision}?download=1`, {
			headers: { origin },
		});
		expect(response.status()).toBe(404);
	}
	await page.goto(`${origin}/jobs/${id}`);
	await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	await expect(page.getByRole("link", { name: "Open saved result", exact: true })).toHaveCount(0);
	await expect(page.getByRole("list", { name: "Provider links" })).toBeVisible();
}

test("fresh Reviews of an unchanged HappyWan pair add two jobs with separate consent", async ({
	page,
}) => {
	const { pair } = await pairBuild();
	const home = await createOwnerDirectory("siluet-pair-");
	const directory = join(home, "studio");
	const frameFlags: boolean[] = [];
	const provider = startProviderFixtures(async (request, path) => {
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: "happywan" }] });
		if (path !== "/toapis/video-submit" || request.method !== "POST") return null;
		frameFlags.push((await request.json()).return_last_frame);
		// A refused second request makes Run again available.
		if (frameFlags.length === 2)
			return Response.json({ error: { code: "invalid_request" } }, { status: 400 });
		return Response.json({ ...task, id: `task_${frameFlags.length}`, status: "queued" });
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		await mkdir(directory, { mode: 0o700 });
		studio = await startStudio(directory, "0", false, provider.env, pair);
		await claimOwner(page, studio, crypto.randomUUID());
		const { frame, panel, reviewButton, button, total, save } = await composePair(
			page,
			studio.origin.origin,
		);
		const receipt = panel.getByRole("link", { name: "View job" });
		const reviewPair = async () => {
			await reviewButton.click();
			await expect(total).not.toBeChecked();
			await expect(save).not.toBeChecked();
			await expect(button).toBeDisabled();
		};
		const queuePair = async (position: number) => {
			await reviewPair();
			await expect(panel).toContainText(
				position === 1 ? "Starts a new batch." : "Adds job 2 to this batch.",
			);
			await total.check();
			await save.check();
			await button.click();
			await expect(panel).toContainText(`Adds job ${position + 1} to this batch.`);
			await expect.poll(() => frameFlags.length).toBe(position);
		};
		await queuePair(1);
		const first = (await receipt.getAttribute("href")) ?? "";
		await queuePair(2);
		await expect(receipt).not.toHaveAttribute("href", first);
		await receipt.click();
		await expect(page.getByRole("heading", { name: "Job 2 of 2" })).toBeVisible();
		await expect(page.getByRole("link", { name: "Previous job" })).toHaveAttribute("href", first);
		await page.getByRole("link", { name: "Run again", exact: true }).click();
		await expect(frame).toBeChecked();
		await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
		await expect(button).toHaveCount(0);
		await reviewPair();
		await frame.uncheck();
		await expect(button).toHaveCount(0);
		await reviewButton.click();
		await expect(total).not.toBeChecked();
		await expect(save).toHaveCount(0);
		await total.check();
		await panel.getByRole("checkbox", { name: /risk of a charge for an unsaved clip/ }).check();
		await button.click();
		await expect(receipt).toBeVisible();
		await expect.poll(() => frameFlags).toEqual([true, true, false]);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(home, { recursive: true, force: true });
	}
});

test("HappyWan accepts one request and saves its clip and last frame on manual Refresh", async ({
	page,
}) => {
	await savePair(page, "both");
});

test("Retry survives a lost reply and Download again restores the removed pair", async ({
	page,
}) => {
	await savePair(page, "missing frame");
});

async function savePair(page: Page, initial: "both" | "missing frame") {
	test.setTimeout(75_000);
	const { pair: archive } = await pairBuild();
	const home = await createOwnerDirectory("siluet-pair-");
	const directory = join(home, "studio");
	const allowVideo = Promise.withResolvers<void>();
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	let provider: ReturnType<typeof startProviderFixtures> | undefined;
	try {
		await mkdir(directory, { mode: 0o700 });
		const video = join(home, "five.mp4");
		const clip = await writeTextFrameClip(
			video,
			{ ...shape, fps: 24, seconds: 5 },
			{ interleave: true },
		);
		const image = await sharp({ create: { ...shape, channels: 3, background: "#a38791" } })
			.jpeg()
			.toBuffer();
		const digests = [clip.sha256, Bun.SHA256.hash(image, "hex")];
		const submissions: unknown[] = [];
		let offline = false;
		let checks = 0;
		provider = startProviderFixtures(async (request, path) => {
			if (offline) return new Response(null, { status: 503 });
			if (path === "/toapis/video-models")
				return Response.json({ success: true, object: "list", data: [{ id: "happywan" }] });
			if (path === "/toapis/video-submit") {
				submissions.push(await request.json());
				return Response.json({ ...task, status: "queued" });
			}
			if (path === `/toapis/video-status/${task.id}`) {
				const missing = ++checks === 1 && initial === "missing frame";
				return Response.json({
					...task,
					status: "completed",
					progress: 100,
					billing: { status: "settled", credits: "5", cost_usd: "0.025" },
					result: {
						type: "video",
						data: [
							{
								url: "https://93.184.216.34/result/video?task=pair_five",
								last_frame_url: missing
									? undefined
									: "https://93.184.216.34/result/image?task=pair_five",
								fallback_last_frame_url: missing ? undefined : alternateFrame,
							},
						],
					},
				});
			}
			if (path === "/media/video") {
				await allowVideo.promise;
				return new Response(Bun.file(video), { headers: { "Content-Type": "video/mp4" } });
			}
			if (path === "/media/image")
				return new Response(image, { headers: { "Content-Type": "image/jpeg" } });
			return null;
		}, 30);
		studio = await startStudio(directory, "0", false, provider.env, archive);
		let { origin } = studio.origin;
		const outbound: string[] = [];
		const disclosures: string[] = [];
		page.on("request", (request) => {
			if (request.url() === `${origin}/jobs/result-link`) disclosures.push(request.method());
		});
		await page.context().route(/^https?:/, (route) => {
			const url = new URL(route.request().url());
			if (url.origin === origin) return route.fallback();
			outbound.push(url.hostname);
			return route.abort();
		});
		const password = crypto.randomUUID();
		await claimOwner(page, studio, password);
		const id = await queue(page, origin);
		await expect.poll(() => submissions.length).toBe(1);
		expect(submissions).toEqual([
			{
				model: "happywan",
				duration: 5,
				resolution: "1080p",
				ratio: "16:9",
				audio: true,
				watermark: false,
				reference_task_type: "auto",
				disable_nsfw: false,
				output_format: "mp4",
				return_last_frame: true,
				prompt,
			},
		]);
		await page.goto(`${origin}/jobs/${id}`);
		const refresh = page.getByRole("button", { name: "Refresh status", exact: true });
		await expect(refresh).toBeEnabled({ timeout: 15000 });
		expect(provider.requests).toEqual([
			{ path: "/toapis/models", method: "GET", key },
			{ path: "/toapis/video-models", method: "GET", key },
			{ path: "/toapis/video-submit", method: "POST", key: null },
		]);
		await refresh.press("Enter");
		const files = page.getByRole("list", { name: "Original files" });
		const labels = [
			"File 1 · Video · Original saved · Verified",
			"File 2 · Last frame · Original saved · Verified",
		];
		if (initial === "missing frame") {
			allowVideo.resolve();
			await expect(files.locator("legend")).toContainText([labels[0]], { timeout: 15000 });
			const retry = page.getByRole("button", { name: "Retry last frame download", exact: true });
			await expect(retry).toBeEnabled({ timeout: 30000 });
			await expect(
				page.getByText("Check the existing task for a new link.", { exact: false }),
			).toBeVisible();
			await page.evaluate(() => {
				location.hash = "files";
			});
			let posts = 0;
			page.on("request", (request) => {
				if (request.method() === "POST" && request.url().includes("retryPair")) posts++;
			});
			await page.evaluate(() => {
				const original = window.fetch;
				window.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
					const response = await original(input, init);
					if (response.url.includes("retryPair")) {
						await response.text();
						throw new TypeError("Reply lost");
					}
					return response;
				}, original);
			});
			const reload = page.waitForRequest(
				(r) =>
					r.method() === "GET" && r.isNavigationRequest() && r.url() === page.url().split("#")[0],
			);
			await retry.press("Enter");
			await reload;
			await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
			await expect(files.locator("legend")).toHaveText(labels, { timeout: 15000 });
			await expect(retry).toHaveCount(0);
			expect(posts).toBe(1);
			expect(checks).toBe(2);
			expect(submissions).toHaveLength(1);
			expect(
				provider.requests.filter((r) => r.path.startsWith("/media/")).map((r) => r.path),
			).toEqual(["/media/video", "/media/image"]);
			await page.goto(`${origin}/gallery/${id}`);
			await page.getByRole("link", { name: "Remove both from Gallery" }).first().click();
			await page.getByRole("button", { name: "Remove both", exact: true }).click();
			await expect(page).toHaveURL(`${origin}/gallery`);
			await page.goto(`${origin}/jobs/${id}`);
			const again = page.getByRole("button", { name: "Download again", exact: true });
			await expect(again).toBeEnabled({ timeout: 30000 });
			await expect(page.getByText("Check for the video and last frame.")).toBeVisible();
			const checked = page.waitForResponse(
				(r) => r.request().method() === "POST" && r.url().includes("retryPair"),
			);
			await again.press("Enter");
			expect((await checked).ok()).toBe(true);
			await expect(files.locator("legend")).toHaveText(labels, { timeout: 15000 });
			await expect(again).toHaveCount(0);
			expect(posts).toBe(2);
			expect(checks).toBe(3);
			expect(submissions).toHaveLength(1);
			expect(
				provider.requests
					.filter((r) => r.path.startsWith("/media/"))
					.map((r) => r.path)
					.sort(),
			).toEqual(["/media/image", "/media/image", "/media/video", "/media/video"]);
			await page.goto("about:blank");
			await studio.stop();
			studio = undefined;
			await savedPair(archive, directory, id, digests);
			expect(outbound).toEqual([]);
			return;
		}
		// While the clip is still in flight, the frame is the only possible grid preview.
		await expect(files.locator("legend")).toContainText([labels[1]], { timeout: 15000 });
		await checkFrameCover(page, origin, id);
		allowVideo.resolve();
		await page.goto(`${origin}/jobs/${id}`);
		await expect(files.locator("legend")).toHaveText(labels, { timeout: 15000 });
		await page.goto("about:blank");
		await studio.stop();
		expect(studio.diagnostics()).not.toMatch(privateLink);
		studio = undefined;
		offline = true;
		const calls = provider.requests.length;
		const revisions = await savedPair(archive, directory, id, digests);
		for (const retained of [true, false]) {
			ownerRequest(page).reset();
			studio = await startStudio(directory, "0", false, provider.env, archive);
			origin = studio.origin.origin;
			await signInOwner(page, origin, password);
			const detail = `${origin}/jobs/${id}`;
			expect((await page.goto(detail))?.status()).toBe(200);
			await expect(page).toHaveURL(detail);
			await expect(page.locator(`article#job-${id}`)).toBeVisible();
			await expect(files.locator("legend")).toHaveText(labels);
			for (const [index, revision] of revisions.entries()) {
				const url = `${origin}/jobs/${id}/original/${index + 1}/${revision}`;
				const response = await ownerRequest(page).get(url, { headers: { origin } });
				expect(response.status()).toBe(200);
				expect(Bun.SHA256.hash(await response.body(), "hex")).toBe(digests[index]);
			}
			if (retained) {
				await page.goto(`${origin}/settings/providers/toapis`);
				await page.getByRole("button", { name: "Remove key", exact: true }).press("Enter");
				await expect(page.getByRole("status")).toHaveText("Key removed.");
			} else {
				await expect(refresh).toHaveCount(0);
				await expect(
					page.getByText("Refresh status is unavailable for this task.", { exact: false }),
				).toBeVisible();
				await expect(page.getByText("Remove all originals", { exact: true })).toHaveCount(0);
				await expect(
					page.getByText(/Unverified or damaged files may be unsafe to open/),
				).toBeVisible();
				for (const [index, revision] of revisions.entries()) {
					const file = files.getByRole("listitem").nth(index);
					const exported = page.waitForResponse(
						`${origin}/jobs/${id}/original/${index + 1}/${revision}`,
					);
					await file.getByRole("button", { name: "Export on this machine" }).press("Enter");
					const response = await exported;
					expect(response.request().method()).toBe("POST");
					const { path } = await response.json();
					expect(dirname(path)).toBe(join(await realpath(directory), "exports"));
					expect(path.endsWith(".bin")).toBe(true);
					await expect(file).toContainText(`Exported to ${path}`);
					expect((await fileIdentity(path)).sha256).toBe(digests[index]);
				}
				const links = page.getByRole("list", { name: "Provider links" });
				const alternate = links.getByRole("listitem").filter({ hasText: "Last frame · Alternate" });
				await expect(alternate).toContainText("May expire sooner");
				expect(await page.content()).not.toMatch(privateLink);
				expect(disclosures).toEqual([]);
				await alternate.getByRole("button", { name: "Show provider link" }).press("Enter");
				await expect(alternate.getByText(alternateFrame, { exact: true })).toBeVisible();
				// Read once, then confirm the same URL with the watch active.
				expect(disclosures).toEqual(["POST", "POST"]);
			}
			await page.goto("about:blank");
			await studio.stop();
			expect(studio.diagnostics()).not.toMatch(privateLink);
			studio = undefined;
			expect(await savedPair(archive, directory, id, digests)).toEqual(revisions);
			expect(provider.requests).toHaveLength(calls);
		}
		ownerRequest(page).reset();
		studio = await startStudio(directory, "0", false, provider.env, archive);
		origin = studio.origin.origin;
		await signInOwner(page, origin, password);
		await page.goto(`${origin}/jobs/${id}`);
		await checkPairGallery(page, origin, id, revisions, digests, directory);
		await page.goto("about:blank");
		await studio.stop();
		expect(studio.diagnostics()).not.toMatch(privateLink);
		studio = undefined;
		expect(provider.requests).toHaveLength(calls);
		expect(provider.requests.slice(3).sort((a, b) => a.path.localeCompare(b.path))).toEqual(
			["/media/image", "/media/video", `/toapis/video-status/${task.id}`].map((path) => ({
				path,
				method: "GET",
				key: null,
			})),
		);
		expect(outbound).toEqual([]);
	} finally {
		allowVideo.resolve();
		await studio?.stop();
		await provider?.stop();
		await rm(home, { recursive: true, force: true });
	}
}
