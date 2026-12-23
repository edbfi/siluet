// Poyo.ai frames in the built app (G8): H3 Max's derived frame operations sit beside its shipped
// text-to-video. Queue journeys review public frame links without opening them or clean and shape-check
// local JPEG or PNG frames before uploading them. The provider fixtures return one video,
// which the studio saves automatically and reopens offline.
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { openInstallation } from "../../src/lib/server/db/installation";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { exifOrientation } from "../fixtures/local-image";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { h3MaxShape } from "../fixtures/video/real-clips";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { checkOfflinePlayback, loadSavedVideo, seekThenPlay } from "./saved-video-playback";
import { test } from "./studio-test";
import { expectVideoOutput } from "./video-output";

type Studio = Awaited<ReturnType<typeof startStudio>>;
const task = "poyo_frames_video_1";
const resultUrl = "https://93.184.216.34/result/video?signature=frames-private";
const frameHost = "frames.example.com";
const start = `https://${frameHost}/start.png?X-Amz-Signature=start-sentinel&X-Amz-Expires=900`;
const end = `https://${frameHost}/end.png?X-Amz-Signature=end-sentinel`;
const secrets = ["X-Amz-Signature", "start-sentinel", "end-sentinel", "start.png", "end.png"];
const hostedFrame = (upload: number) =>
	`https://different.storage.net/frame-${upload}.jpg?sig=frame-upload-${upload}`;

/** Record frame uploads and serve the submission, status and any clip until the provider goes offline. */
function poyoFixtures(
	result: Uint8Array<ArrayBuffer> | "failed",
	sent: unknown[],
	uploads?: File[],
) {
	let offline = false;
	const fixture = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (uploads && path === "/poyo/upload" && request.method === "POST") {
			const file = (await request.formData()).get("file");
			if (!(file instanceof File)) return new Response(null, { status: 400 });
			uploads.push(file);
			return Response.json({
				success: true,
				code: 200,
				data: {
					file_id: `frame-${uploads.length}`,
					file_url: hostedFrame(uploads.length),
					mime_type: file.type,
					file_size: file.size,
				},
			});
		}
		if (path === "/poyo/submit") {
			sent.push(await request.json());
			return Response.json({ code: 200, data: { task_id: task, status: "not_started" } });
		}
		if (path === `/poyo/status/${task}`) {
			if (result === "failed")
				return Response.json({ code: 200, data: { task_id: task, status: "failed" } });
			return Response.json({
				code: 200,
				data: {
					task_id: task,
					status: "finished",
					files: [{ file_type: "video", file_url: resultUrl }],
				},
			});
		}
		if (path === "/media/video" && result !== "failed") return new Response(result);
		return null;
	});
	return {
		...fixture,
		goOffline: () => {
			offline = true;
		},
	};
}

async function signInWithPoyo(page: Page, server: Studio) {
	const { origin } = server.origin;
	await expect.poll(server.token).not.toBe("");
	await claimOwner(page, server, crypto.randomUUID());
	const response = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "poyo", key: providerFixtureKeys.poyo },
	});
	expect(response.ok()).toBe(true);
}

async function removePoyoKey(page: Page, origin: string) {
	const removed = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
		headers: { origin, "x-sveltekit-action": "true" },
		form: { provider: "poyo" },
	});
	expect(removed.ok()).toBe(true);
	expect(await removed.json()).toMatchObject({
		type: "success",
		data: expect.stringContaining('"removed"'),
	});
}

async function expectOfflineGallery(page: Page, gallery: string, bytes: Uint8Array<ArrayBuffer>) {
	await page.goto(gallery);
	const video = await loadSavedVideo(page);
	await expect(video).toBeVisible();
	await checkOfflinePlayback(page, video);
	const downloading = page.waitForEvent("download");
	await page.getByRole("link", { name: "Download video", exact: true }).press("Enter");
	expect(await readFile(await (await downloading).path())).toEqual(Buffer.from(bytes));
}

/**
 * A frame journey: choose the frame operation beside the shipped text, enter the frames,
 * review (no raw URL returns), consent, queue once, then save, restart and reopen offline.
 */
async function frameJourney(
	page: Page,
	operation: "Animate a still" | "First and last frame",
	resolution: "480p" | "768p" | "720p",
	model = "h3-max",
	local = false,
) {
	test.setTimeout(150_000);
	if (model !== "h3-max") page.setDefaultTimeout(15_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const uploads: File[] = [];
	const fixture = poyoFixtures(bytes, sent, uploads);
	const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
	const duration = local ? 15 : 5;
	const browserReads: string[] = [];
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await page.route("**/*", (route) => {
			const url = route.request().url();
			if (new URL(url).origin === origin) return route.continue();
			browserReads.push(url);
			return route.abort();
		});
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video?model=${model}`);
		const grok = model === "grok-imagine-video-1.5";
		if (grok)
			await page
				.getByRole("combobox", { name: "Video model and provider" })
				.selectOption({ label: "grok-imagine-video-1.5 · MP4" });
		else await expect(page.getByRole("heading", { name: "H3 Max · Poyo.ai" })).toBeVisible();
		// The shipped text-to-video stays the first mode; the frame operations derive beside it.
		await expect(
			page.getByRole("radio", { name: grok ? "Text to video" : "Create video" }),
		).toBeChecked();
		await page.getByRole("radio", { name: operation }).check();
		if (grok) {
			await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("720p");
			await expect(page.getByRole("group", { name: "Aspect ratio" })).toHaveCount(0);
			await expect(page.getByRole("button", { name: /match/i })).toHaveCount(0);
			await page
				.getByRole("combobox", { name: "Duration (seconds)" })
				.selectOption(String(duration));
		}
		await page.getByRole("textbox", { name: "Prompt" }).fill("A paper boat drifts between frames");
		if (local) {
			await chooseFrame(page, "Starting frame", await frameJpeg("grok.jpg", 1280, 720));
			await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
		} else await page.getByRole("textbox", { name: "Starting frame" }).fill(start);
		const both = operation === "First and last frame";
		if (both) await page.getByRole("textbox", { name: "Ending frame" }).fill(end);
		else await expect(page.getByRole("textbox", { name: "Ending frame" })).toHaveCount(0);
		await expect(page.getByText("Framing follows the starting frame.").first()).toBeVisible();
		// The composer shows the held 1080p tier as disabled.
		const tiers = page.getByRole("combobox", { name: "Resolution" });
		await expect(tiers.getByRole("option", { name: "1080p" })).toBeDisabled();
		await tiers.selectOption(resolution);

		const reviewResponse = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === (local ? "/video/file-review" : "/video/review"),
		);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const reviewText = await (await reviewResponse).text();
		for (const secret of secrets) expect(reviewText).not.toContain(secret);
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expectVideoOutput(review, resolution);
		const frames = review.getByRole("list", { name: "Frames" });
		await expect(frames.getByRole("listitem")).toHaveText(
			both
				? [`Starting frame · ${frameHost}`, `Ending frame · ${frameHost}`]
				: [`Starting frame · ${local ? "local file" : frameHost}`],
		);
		await expect(
			review.getByText(`At ${resolution}, Siluet recommends a starting frame between`),
		).toBeVisible();
		// The bundled feed prices H3 Max's frame keys: 5 s at 10 credits a second at 480p, 16 at 768p.
		const credits = grok ? (local ? "377" : "74.5") : resolution === "480p" ? "50" : "80";
		if (grok) {
			await expect(review.getByText(/xAI documents that first-frame output follows/)).toBeVisible();
			await expect(review.getByText(/1080p lacks a qualified starting-frame range/)).toBeVisible();
			await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
			await expect(
				review.getByText(/final output.*no guaranteed maximum.*xAI.*without a refund/),
			).toBeVisible();
			expect(uploads).toHaveLength(0);
		}
		await expect(
			review.getByText(`Estimated ${credits} Poyo.ai credits`, { exact: false }),
		).toBeVisible();
		await review.getByRole("checkbox", { name: videoEstimateConsent }).check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await viewQueuedJob(page);
		const article = page.getByRole("article");
		await expect(
			article.getByText(
				both
					? "Starting frame · Ending frame"
					: local
						? "Starting frame · 1 file"
						: "Starting frame",
				{ exact: true },
			),
		).toBeVisible();
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		const jobsHtml = await page.content();
		for (const secret of secrets) expect(jobsHtml).not.toContain(secret);
		const open = article.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		await open.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const path = new URL(page.url()).pathname;
		fixture.goOffline();
		const requestsBeforeRestart = fixture.requests.length;
		await server.stop();
		server = await startStudio(directory, port, false, env);
		await removePoyoKey(page, origin);
		await page.goto(origin + path);
		const video = await loadSavedVideo(page);
		await expect(video).toBeVisible();
		await seekThenPlay(page, video);
		expect(
			await (await ownerRequest(page).get(`${origin + path}/media?download=1`)).body(),
		).toEqual(Buffer.from(bytes));
		expect(fixture.requests).toHaveLength(requestsBeforeRestart);
		// One POST with the frames in role order and no aspect ratio; nothing read a frame host.
		expect(sent).toEqual([
			{
				model,
				input: {
					prompt: "A paper boat drifts between frames",
					duration,
					resolution,
					image_urls: both ? [start, end] : [local ? hostedFrame(1) : start],
					enable_safety_checker: false,
				},
			},
		]);
		expect(fixture.requests.filter((request) => request.path === "/poyo/submit")).toHaveLength(1);
		expect(uploads).toHaveLength(local ? 1 : 0);
		expect(browserReads.filter((url) => url.includes(frameHost))).toEqual([]);
		expect(fixture.requests.some((request) => request.path.includes("start.png"))).toBe(false);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
}

test("H3 Max first and last frame at 768p beside the shipped text: one POST, Save and offline reopen", async ({
	page,
}) => {
	await frameJourney(page, "First and last frame", "768p");
});

test("H3 Max animates a still at 480p: one POST, Save and offline reopen", async ({ page }) => {
	await frameJourney(page, "Animate a still", "480p");
});

for (const local of [false, true])
	test(`Grok 1.5 estimates one ${local ? "local" : "linked"} start, saves and reopens offline`, async ({
		page,
	}) => {
		await frameJourney(
			page,
			"Animate a still",
			local ? "720p" : "480p",
			"grok-imagine-video-1.5",
			local,
		);
	});

test("Seedance 2.5 Flash first and last frame after the D4 acknowledgement: auto sent, Save and offline reopen", async ({
	page,
}) => {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const fixture = poyoFixtures(bytes, sent);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin, port } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("seedance-2.5-flash");
		await page.getByRole("radio", { name: "First and last frame" }).check();
		await page
			.getByRole("textbox", { name: "Prompt" })
			.fill("A violinist steps from one frame into the next");
		await page.getByRole("textbox", { name: "Starting frame" }).fill(start);
		await page.getByRole("textbox", { name: "Ending frame" }).fill(end);
		// Its frame mode sends auto, fixed: the composer offers no ratio.
		await expect(page.getByRole("group", { name: "Aspect ratio" })).toHaveCount(0);
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("480p");
		await page.getByRole("checkbox", { name: "Generate audio" }).uncheck();
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expectVideoOutput(review, "480p · auto");
		await expect(
			review.getByText("At 480p, Siluet recommends a starting frame between 1:4 and 4:1"),
		).toBeVisible();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await review
			.getByRole("checkbox", { name: "I accept the estimate and Gallery Save limitations." })
			.check();
		await expect(queue).toBeDisabled();
		await review.getByRole("checkbox", { name: /no enable_safety_checker field/ }).check();
		await queue.press("Enter");
		await viewQueuedJob(page);
		const article = page.getByRole("article");
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		const open = article.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		await open.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const path = new URL(page.url()).pathname;
		await server.stop();
		server = await startStudio(directory, port, false, fixture.env);
		await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo" },
		});
		await page.goto(origin + path);
		const video = await loadSavedVideo(page);
		await expect(video).toBeVisible();
		await seekThenPlay(page, video);
		expect(sent).toEqual([
			{
				model: "seedance-2.5-flash",
				input: {
					prompt: "A violinist steps from one frame into the next",
					duration: 4,
					generate_audio: false,
					resolution: "480p",
					image_urls: [start, end],
					aspect_ratio: "auto",
				},
			},
		]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("a frame-only model, Wan 3.0 image-to-video, animates a still with a blank optional prompt and adaptive framing: Save and offline reopen", async ({
	page,
}) => {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const fixture = poyoFixtures(bytes, sent);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin, port } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("wan3.0-image-to-video");
		await expect(page.getByRole("radio", { name: "Animate a still" })).toBeChecked();
		// Its image-to-video prompt is optional: blank, it is left out and the textarea is not required.
		const prompt = page.getByRole("textbox", { name: "Prompt" });
		await expect(prompt).not.toHaveAttribute("required");
		await page.getByRole("textbox", { name: "Starting frame" }).fill(start);
		// Alibaba Cloud says adaptive matches the first frame, so it is offered at 720p.
		await expect(page.getByRole("radio", { name: "4:3" })).toBeEnabled();
		await page.getByRole("radio", { name: "adaptive" }).check();
		await page.getByRole("checkbox", { name: "Audio" }).uncheck();
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expectVideoOutput(review, "720p · adaptive");
		await expect(
			review.getByText("Alibaba Cloud says adaptive follows the starting frame's aspect ratio.", {
				exact: false,
			}),
		).toBeVisible();
		await review
			.getByRole("checkbox", { name: "I accept the estimate and Gallery Save limitations." })
			.check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await viewQueuedJob(page);
		const article = page.getByRole("article");
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		const privacy = await ownerRequest(page).get(`${origin}/settings/privacy/state`);
		expect(await privacy.json()).toMatchObject({ prompts: { count: 1 } });
		await expect(article).not.toContainText("Prompt");
		await expect(article.getByText("Show full prompt", { exact: true })).toHaveCount(0);
		const open = article.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		await open.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const path = new URL(page.url()).pathname;
		await server.stop();
		server = await startStudio(directory, port, false, fixture.env);
		await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo" },
		});
		await page.goto(origin + path);
		const video = await loadSavedVideo(page);
		await expect(video).toBeVisible();
		await seekThenPlay(page, video);
		expect(sent).toEqual([
			{
				model: "wan3.0-image-to-video",
				input: {
					aspect_ratio: "adaptive",
					audio: false,
					duration: 5,
					resolution: "720p",
					image_urls: [start],
					enable_safety_checker: false,
				},
			},
		]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("a Poyo.ai frame row chosen after ToAPIs Edit video reviews its frames as Frames, not a source clip", async ({
	page,
}) => {
	const directory = await createOwnerDirectory();
	const sent: unknown[] = [];
	const fixture = poyoFixtures(h3MaxShape(), sent);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video`);
		await page.getByRole("radio", { name: "Edit video" }).check();
		await expect(page.getByRole("textbox", { name: "Source clip" })).toBeVisible();
		await page.getByLabel("Video model and provider").selectOption("wan3.0-image-to-video");
		await expect(page.getByRole("radio", { name: "Animate a still" })).toBeChecked();
		await page.getByRole("textbox", { name: "Starting frame" }).fill(start);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(review.getByRole("list", { name: "Frames" }).getByRole("listitem")).toHaveText([
			`Starting frame · ${frameHost}`,
		]);
		await expect(review.getByRole("list", { name: "Source clip" })).toHaveCount(0);
		expect(sent).toEqual([]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

// Local frames (G8c): JPEG or PNG frames that Siluet cleans, checks against the tier's stated
// shape, uploads to Poyo.ai's file service and then sends by their hosted links in one POST.
/** A JPEG of `width × height`, optionally stored sideways (EXIF orientation 6). */
async function frameJpeg(name: string, width: number, height: number, sideways = false) {
	const jpeg = await sharp({
		create: { width, height, channels: 3, background: { r: 40, g: 90, b: 160 } },
	})
		.jpeg({ quality: 90 })
		.toBuffer();
	const buffer = sideways
		? Buffer.concat([jpeg.subarray(0, 2), exifOrientation(6), jpeg.subarray(2)])
		: jpeg;
	return { name, mimeType: "image/jpeg", buffer };
}

async function chooseFrame(
	page: Page,
	role: "Starting frame" | "Ending frame",
	file: Awaited<ReturnType<typeof frameJpeg>>,
) {
	await page.getByLabel(`${role} file`).setInputFiles(file);
}

const videoEstimateConsent = "I accept the estimate and Gallery Save limitations.";
const limitSentence =
	"Frames upload to Poyo.ai's file service, up to 10,000,000 bytes (10 MB) each. This is Siluet's upload limit; the service states none for images. Siluet first prepares files up to 16 MiB. H3 Max's page accepts frames up to 30 MB (read 2026-11-30).";

/**
 * A local-frame H3 Max journey: refuse a 3:1 starting frame on Review with no upload, then review
 * the frames' checked size and upload terms, queue once, save, restart and reopen offline.
 */
async function localFrameJourney(
	page: Page,
	operation: "Animate a still" | "First and last frame",
	resolution: "480p" | "768p",
) {
	test.setTimeout(180_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const uploads: File[] = [];
	const fixture = poyoFixtures(bytes, sent, uploads);
	const both = operation === "First and last frame";
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin, port } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video?model=h3-max`);
		await page.getByRole("radio", { name: operation }).check();
		await page.getByRole("textbox", { name: "Prompt" }).fill("A paper boat drifts between frames");
		await page.getByRole("combobox", { name: "Resolution" }).selectOption(resolution);
		// The limits show before any file is chosen.
		await expect(page.getByText(limitSentence).first()).toBeVisible();
		const review = page.getByRole("region", { name: "Review", exact: true });

		// A starting frame wider than the tier's stated shape is refused at Review, before any upload.
		const [wideWidth, wideHeight] = resolution === "480p" ? [2400, 240] : [900, 300];
		await chooseFrame(page, "Starting frame", await frameJpeg("wide.jpg", wideWidth, wideHeight));
		if (both) await chooseFrame(page, "Ending frame", await frameJpeg("end.jpg", 300, 200));
		await expect(page.getByText("Cleaned copy ready.")).toHaveCount(both ? 2 : 1);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const wide = resolution === "480p" ? "2400 × 240 (10:1)" : "900 × 300 (3:1)";
		await expect(review.getByText(`This frame is ${wide}.`, { exact: false })).toBeVisible();
		await expect(review).not.toContainText(/fits Gallery|Siluet expects/);
		expect(uploads).toEqual([]);

		await page.getByRole("button", { name: "Remove the starting frame file" }).click();
		// A sideways JPEG: cleaning applies the rotation, and Review states the upright size.
		await chooseFrame(page, "Starting frame", await frameJpeg("start.jpg", 300, 200, true));
		await expect(page.getByText("Cleaned copy ready.")).toHaveCount(both ? 2 : 1);
		if (both) {
			// A copy gone before Queue makes the Review stale: the named frame is prepared again.
			const first = page.waitForResponse(
				(response) => new URL(response.url()).pathname === "/video/file-review",
			);
			await page.getByRole("button", { name: "Review request" }).press("Enter");
			const reviewed = (await (await first).json()) as {
				files: { position: number; stage: { draft: string } }[];
			};
			const ending = reviewed.files.find(({ position }) => position === 2);
			const discarded = await ownerRequest(page).delete(
				`${origin}/image/files/${ending?.stage.draft}`,
				{ headers: { origin } },
			);
			expect(discarded.status()).toBe(204);
			await review.getByRole("checkbox", { name: videoEstimateConsent }).check();
			await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
			await expect(
				review.getByText(
					"Siluet is preparing the ending frame again. Review the request again when it is ready.",
				),
			).toBeVisible();
			await expect(page.getByText("Cleaned copy ready.")).toHaveCount(2);
			expect(uploads).toEqual([]);
		}
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(
			review.getByText("Siluet checked this starting frame: 200 × 300.", { exact: false }),
		).toBeVisible();
		await expectVideoOutput(review, resolution);
		const files = both ? 2 : 1;
		await expect(
			review.getByText(
				`${files} upload${files === 1 ? "" : "s"}, then 1 potentially billable video generation`,
			),
		).toBeVisible();
		await expect(
			review.getByText(`One clip, zero retries, ${files} upload${files === 1 ? "" : "s"}`),
		).toBeVisible();
		await expect(review.getByRole("list", { name: "Frames" }).getByRole("listitem")).toHaveText(
			both
				? ["Starting frame · local file", "Ending frame · local file"]
				: ["Starting frame · local file"],
		);
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toHaveAccessibleDescription(/potentially billable video generation/);
		await expect(review).not.toContainText(
			/provider access and retention|upload prices?|upload settlement|anyone with/i,
		);
		await review.getByText("Outgoing request", { exact: true }).click();
		await expect(
			review.getByText(/POST https:\/\/api\.poyo\.ai\/api\/common\/upload\/stream/),
		).toContainText(both ? "2 uploads" : "1 upload");
		await expect(review.getByText("POST /api/generate/submit", { exact: true })).toBeVisible();
		await expect(review.getByText(/\[Starting frame upload\]/)).toBeVisible();
		await review.getByRole("checkbox", { name: videoEstimateConsent }).check();
		await queue.press("Enter");
		await viewQueuedJob(page);
		const article = page.getByRole("article");
		await expect(
			article.getByText(
				both ? `Starting frame · Ending frame · 2 files` : "Starting frame · 1 file",
			),
		).toBeVisible();
		await expect(article.getByText("Accepted video estimate")).toBeVisible();
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		const open = article.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		await open.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const path = new URL(page.url()).pathname;
		fixture.goOffline();
		const requestsBeforeRestart = fixture.requests.length;
		await server.stop();
		const db = await openInstallation(directory);
		try {
			const job = await db.use((tx) =>
				tx.get<{ accepted_unknown: number }>(
					sql`SELECT accepted_unknown FROM image_job WHERE id=${path.slice("/gallery/".length)}`,
				),
			);
			expect(job?.accepted_unknown).toBe(0);
		} finally {
			await db.close();
		}
		server = await startStudio(directory, port, false, fixture.env);
		await removePoyoKey(page, origin);
		await expectOfflineGallery(page, origin + path, bytes);
		expect(fixture.requests).toHaveLength(requestsBeforeRestart);
		// The uploads in role order, then one POST with their hosted links.
		expect(uploads.map((file) => file.type)).toEqual(
			both ? ["image/jpeg", "image/jpeg"] : ["image/jpeg"],
		);
		expect(sent).toEqual([
			{
				model: "h3-max",
				input: {
					prompt: "A paper boat drifts between frames",
					duration: 5,
					resolution,
					image_urls: both ? [hostedFrame(1), hostedFrame(2)] : [hostedFrame(1)],
					enable_safety_checker: false,
				},
			},
		]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
}

test("H3 Max first and last frame from two local JPEGs at 768p: checked shape, two uploads, one POST, Save and offline reopen", async ({
	page,
}) => {
	await localFrameJourney(page, "First and last frame", "768p");
});

test("H3 Max animates a local still at 480p: one upload, one POST, Save and offline reopen", async ({
	page,
}) => {
	await localFrameJourney(page, "Animate a still", "480p");
});

test("H3 Max sends a local start and the trimmed ending link in order", async ({ page }) => {
	const directory = await createOwnerDirectory();
	const sent: unknown[] = [];
	const uploads: File[] = [];
	const fixture = poyoFixtures(h3MaxShape(), sent, uploads);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video?model=h3-max`);
		await page.getByRole("radio", { name: "First and last frame" }).check();
		await page.getByRole("textbox", { name: "Prompt" }).fill("A boat drifts");
		await chooseFrame(page, "Starting frame", await frameJpeg("start.jpg", 300, 200));
		await page.getByRole("textbox", { name: "Ending frame" }).fill(`  ${end}  `);
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
		await page.getByRole("button", { name: "Review request" }).click();
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(review.getByText(`Ending frame · ${frameHost}`)).toBeVisible();
		await review.getByRole("checkbox", { name: videoEstimateConsent }).check();
		await review.getByRole("button", { name: "Queue 1 request" }).click();
		await viewQueuedJob(page);
		await expect.poll(() => sent).toMatchObject([{ input: { image_urls: [hostedFrame(1), end] } }]);
		expect(uploads).toHaveLength(1);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("one local file fills both H3 Max frames: one upload, and its copy survives leaving one slot", async ({
	page,
}) => {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const sent: unknown[] = [];
	const uploads: File[] = [];
	const fixture = poyoFixtures(h3MaxShape(), sent, uploads);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video?model=h3-max`);
		await page.getByRole("radio", { name: "First and last frame" }).check();
		await page.getByRole("textbox", { name: "Prompt" }).fill("The same still at both ends");
		await chooseFrame(page, "Starting frame", await frameJpeg("same.jpg", 300, 200));
		// A refused ending file's message clears once the ending frame reuses the starting file.
		await page.getByLabel("Ending frame file").setInputFiles({
			name: "huge.jpg",
			mimeType: "image/jpeg",
			buffer: Buffer.alloc(16 * 1024 * 1024 + 1, 0xff),
		});
		const tooLarge = page.getByText(/^The image exceeds the 16 MiB local preparation limit\./);
		await expect(tooLarge).toBeVisible();
		await page.getByRole("button", { name: "Use the starting frame's file" }).click();
		await expect(page.getByText("Cleaned copy ready.")).toHaveCount(2);
		await expect(tooLarge).toHaveCount(0);
		// Leaving the ending frame keeps the starting frame's one copy.
		await page.getByRole("button", { name: "Remove the ending frame file" }).click();
		await expect(page.getByText("Cleaned copy ready.")).toHaveCount(1);
		await page.getByRole("button", { name: "Use the starting frame's file" }).click();
		await expect(page.getByText("Cleaned copy ready.")).toHaveCount(2);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(
			review.getByText("1 upload, then 1 potentially billable video generation"),
		).toBeVisible();
		await expect(review.getByText("One clip, zero retries, 1 upload")).toBeVisible();
		await expect(
			review.getByText("The starting and ending frames use one hosted copy."),
		).toBeVisible();
		const consent = review.getByRole("checkbox", { name: videoEstimateConsent });
		await consent.check();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		// Local capacity and provider cooldown refusals preserve the Review and its consent.
		const holds = [
			{ status: 503, json: { error: "busy" } },
			{ status: 503, json: { error: "dispatch-full" } },
			{ status: 409, json: { error: "cooldown", until: Date.parse("2026-11-24T09:59:59.200Z") } },
		];
		await page.route("**/video/file-queue", (route) => {
			const hold = holds.shift();
			return hold ? route.fulfill(hold) : route.continue();
		});
		await queue.press("Enter");
		await expect(
			page.getByText(
				"Upload busy · nothing sent. Queue this Review again when another upload finishes.",
			),
		).toBeVisible();
		await expect(consent).toBeChecked();
		await queue.press("Enter");
		await expect(
			page.getByText(
				"All 20 dispatch places are in use. Nothing sent. Try Queue again when a place opens.",
			),
		).toBeVisible();
		await expect(consent).toBeChecked();
		expect(uploads).toHaveLength(0);
		await queue.press("Enter");
		await expect(
			page.getByText(
				"The provider is cooling down. Nothing was sent. Queue this Review again after 2026-11-24 10:00:00 UTC.",
			),
		).toBeVisible();
		await expect(consent).toBeChecked();
		await expect(page.getByText(/Queue response was interrupted/)).toHaveCount(0);
		// A lost Queue keeps its Retry; a shutdown answered to that Retry proves nothing and keeps it.
		const lost: ("abort" | "closing")[] = ["abort", "closing"];
		await page.unroute("**/video/file-queue");
		await page.route("**/video/file-queue", (route) => {
			const next = lost.shift();
			if (next === "abort") return route.abort();
			return next ? route.fulfill({ status: 503, json: { error: "closing" } }) : route.continue();
		});
		await queue.press("Enter");
		await expect(page.getByText(/Queue response was interrupted/)).toBeVisible();
		const retry = page.getByRole("button", { name: "Retry the interrupted request" });
		await expect(retry).toHaveAccessibleDescription(/Retry sends the same Queue request/);
		await retry.press("Enter");
		await expect(
			page.getByText(
				"Siluet is shutting down · this Retry sent nothing. Check Jobs after it restarts, or Retry then.",
			),
		).toBeVisible();
		await expect(retry).toBeVisible();
		await expect(consent).toBeChecked();
		await retry.press("Enter");
		await viewQueuedJob(page);
		const article = page.getByRole("article");
		await expect(article.getByText("Starting frame · Ending frame · 1 file")).toBeVisible();
		// The count line names the frames; no separate frame line repeats them.
		await expect(article.getByText("Starting frame · Ending frame", { exact: true })).toHaveCount(
			0,
		);
		await expect.poll(() => sent.length, { timeout: 20_000 }).toBe(1);
		expect(uploads).toHaveLength(1);
		expect((sent[0] as { input: { image_urls: string[] } }).input.image_urls).toEqual([
			hostedFrame(1),
			hostedFrame(1),
		]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("local frame refusals: over 16 MiB, over the 10 MB upload limit, a missing key and the closed-absent acknowledgement", async ({
	page,
}) => {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const sent: unknown[] = [];
	const uploads: File[] = [];
	const fixture = poyoFixtures(h3MaxShape(), sent, uploads);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin } = server.origin;
		await expect.poll(server.token).not.toBe("");
		await claimOwner(page, server, crypto.randomUUID());
		await page.goto(`${origin}/video?model=h3-max`);
		await page.getByRole("radio", { name: "Animate a still" }).check();
		await page.getByRole("textbox", { name: "Prompt" }).fill("A refused frame");
		// Over 16 MiB: refused in the browser, with the upload limit beside the preparation limit.
		await page.getByLabel("Starting frame file").setInputFiles({
			name: "huge.jpg",
			mimeType: "image/jpeg",
			buffer: Buffer.alloc(16 * 1024 * 1024 + 1, 0xff),
		});
		await expect(
			page.getByText(
				`The image exceeds the 16 MiB local preparation limit. Choose a smaller SDR JPEG or PNG. ${limitSentence}`,
			),
		).toBeVisible();
		// Without a balance-verified key, Review states the blocker and Queue stays closed.
		await chooseFrame(page, "Starting frame", await frameJpeg("start.jpg", 300, 200));
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(
			review.getByText("Connect a balance-verified Poyo.ai key in Settings."),
		).toBeVisible();
		await review.getByRole("checkbox", { name: videoEstimateConsent }).check();
		await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
		// Over Siluet's 10 MB upload limit: noise that stays large once cleaned, with the link advice.
		const noise = Buffer.alloc(1900 * 1900 * 3);
		for (let index = 0; index < noise.length; index++)
			noise[index] = Math.imul(index, 2654435761) >>> 24;
		const png = await sharp(noise, { raw: { width: 1900, height: 1900, channels: 3 } })
			.png({ compressionLevel: 0 })
			.toBuffer();
		await page.getByRole("button", { name: "Remove the starting frame file" }).click();
		await page
			.getByLabel("Starting frame file")
			.setInputFiles({ name: "large.png", mimeType: "image/png", buffer: png });
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible({ timeout: 30_000 });
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(
			page.getByText(
				/^\s*Siluet uploads frames up to 10,000,000 bytes \(10 MB\) to Poyo\.ai's file service; the starting frame is [\d,]+ bytes \([\d.]+ MB\)\. Export a smaller image or use a public link\. H3 Max's page accepts frames up to 30 MB \(read 2026-11-30\)\.$/,
			),
		).toBeVisible();
		// A closed-absent row asks for its acknowledgement beside the video price and Save checkbox.
		const connected = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo", key: providerFixtureKeys.poyo },
		});
		expect(connected.ok()).toBe(true);
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("kling-4.0-flash");
		await page.getByRole("radio", { name: "Animate a still" }).check();
		await page.getByRole("textbox", { name: "Prompt" }).fill("A refused frame");
		await chooseFrame(page, "Starting frame", await frameJpeg("kling.jpg", 300, 200));
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await review
			.getByRole("checkbox", {
				name: /^I accept the (estimate|maximum|unknown price) and Gallery Save limitations\.$/,
			})
			.check();
		await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
		await review.getByRole("checkbox", { name: /no enable_safety_checker field/ }).check();
		await expect(review.getByRole("button", { name: "Queue 1 request" })).toBeEnabled();
		expect([uploads.length, sent.length]).toEqual([0, 0]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("Happy Horse checks cleaned starting frame bounds and replays its saved job offline", async ({
	page,
}) => {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const uploads: File[] = [];
	const fixture = poyoFixtures(bytes, sent, uploads);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin, port } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video`);
		await page
			.getByRole("combobox", { name: "Video model and provider" })
			.selectOption({ label: "happy-horse · MP4" });
		await page.getByRole("radio", { name: "Animate a still" }).check();
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("720p");
		await expect(page.getByRole("group", { name: "Aspect ratio" })).toHaveCount(0);
		await chooseFrame(page, "Starting frame", await frameJpeg("over.jpg", 751, 300));
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
		const check = page.getByRole("button", { name: "Review request" });
		await check.press("Enter");
		await expect(
			page.getByText(/At 720p this model requires a starting frame between 2:5 and 5:2/),
		).toBeVisible();
		expect(uploads).toEqual([]);
		expect(sent).toEqual([]);

		await page.getByRole("button", { name: "Remove the starting frame file" }).click();
		await chooseFrame(page, "Starting frame", await frameJpeg("edge.jpg", 300, 750, true));
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
		const response = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/video/file-review",
		);
		await check.press("Enter");
		const reviewed = await (await response).json();
		const [file] = reviewed.files;
		expect(file.stage.transform).toBe("reencoded-rotation");
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: "80" });
		expect(reviewed.preview.input).not.toHaveProperty("prompt");
		expect(reviewed.preview.input).not.toHaveProperty("aspect_ratio");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(review.getByText(/Siluet checked this starting frame: 750 × 300/)).toBeVisible();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		expect(uploads).toEqual([]);
		await review.getByRole("checkbox", { name: videoEstimateConsent }).check();
		const queueUrl = `${origin}/video/file-queue`;
		// Route this request so Playwright can capture its POST body for replay in Chromium.
		await page.route(queueUrl, (route) => route.continue(), { times: 1 });
		const queuing = page.waitForResponse(
			(response) => response.url() === queueUrl && response.request().method() === "POST",
		);
		await queue.press("Enter");
		const queued = await queuing;
		expect(queued.ok()).toBe(true);
		const receipt = queued.request().postDataBuffer();
		if (!receipt) throw new Error("Missing file Queue request body.");
		const { jobId } = await queued.json();
		await viewQueuedJob(page, jobId);
		const open = page.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 25_000 });
		await open.press("Enter");
		const gallery = `${origin}/gallery/${jobId}`;
		await expect(page).toHaveURL(gallery);
		expect(uploads).toHaveLength(1);
		expect(uploads[0].type).toBe("image/jpeg");
		expect(
			createHash("sha256")
				.update(Buffer.from(await uploads[0].arrayBuffer()))
				.digest("hex"),
		).toBe(file.stage.digest);
		expect(sent).toEqual([
			{
				model: "happy-horse",
				input: {
					duration: 5,
					resolution: "720p",
					image_urls: [hostedFrame(1)],
					enable_safety_checker: false,
				},
			},
		]);

		fixture.goOffline();
		const requestsBeforeRestart = fixture.requests.length;
		await server.stop();
		server = await startStudio(directory, port, false, fixture.env);
		await removePoyoKey(page, origin);
		const replay = await ownerRequest(page).post(queueUrl, {
			headers: { origin, "content-type": "application/json" },
			data: receipt,
		});
		expect(replay.ok()).toBe(true);
		expect(await replay.json()).toEqual({ jobId });
		await expectOfflineGallery(page, gallery, bytes);
		expect(fixture.requests).toHaveLength(requestsBeforeRestart);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("PixVerse V7 waits for the starting frame dimensions and a fresh Queue click", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const sent: unknown[] = [];
	const uploads: File[] = [];
	const fixture = poyoFixtures(h3MaxShape(), sent, uploads);
	const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
	const stage = Promise.withResolvers<void>();
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("pixverse-v7");
		await page.getByRole("radio", { name: "Animate a still" }).press("Space");
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("720p");
		await expect(page.getByRole("group", { name: "Aspect ratio" })).toHaveCount(0);
		await expect(page.getByLabel("Starting frame file")).toHaveAccessibleDescription(
			/10,000,000 bytes.*16 MiB.*20 MiB and 10,000 px per side/,
		);
		await page.route("**/image/files/*", async (route) => {
			if (route.request().method() === "POST") await stage.promise;
			await route.continue();
		});
		await chooseFrame(page, "Starting frame", await frameJpeg("edge.jpg", 300, 800, true));
		const review = page.getByRole("region", { name: "Review", exact: true });
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(review).toContainText("Waiting for starting frame dimensions");
		await expect(review.getByRole("checkbox")).toHaveCount(0);
		await review.getByRole("button", { name: "Review when ready" }).press("Enter");
		await expect(review).toContainText("Preparing files · will open Review when ready");
		stage.resolve();

		await expect(review).toContainText("Siluet checked this starting frame: 800 × 300");
		await expect(review).toContainText("Estimated 56.8 Poyo.ai credits");
		await expect(review.getByRole("checkbox")).toHaveCount(2);
		const terms = review.getByRole("checkbox", { name: videoEstimateConsent });
		const d4 = review.getByRole("checkbox", { name: /no enable_safety_checker field/ });
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(terms).not.toBeChecked();
		await expect(d4).not.toBeChecked();
		await terms.press("Space");
		await expect(queue).toBeDisabled();
		await d4.press("Space");
		await expect(queue).toBeEnabled();
		expect(uploads).toEqual([]);
		expect(sent).toEqual([]);
		await queue.press("Enter");
		await viewQueuedJob(page);
		await expect(page.getByRole("link", { name: "Open saved video" })).toBeVisible({
			timeout: 25_000,
		});
		expect(uploads).toHaveLength(1);
		expect(sent).toEqual([
			{
				model: "pixverse-v7",
				input: {
					duration: 5,
					resolution: "720p",
					generate_audio: false,
					image_urls: [hostedFrame(1)],
				},
			},
		]);
	} finally {
		stage.resolve();
		await server?.stop();
		fixture.stop();
		await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
});

test("Muse Video 2 keeps a locked ratio on frame replacement and Match leaves framing to Poyo.ai", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const uploads: File[] = [];
	const fixture = poyoFixtures(bytes, sent, uploads);
	const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await signInWithPoyo(page, server);
		await page.setViewportSize({ width: 320, height: 720 });
		await page.goto(`${origin}/video`);
		const model = "muse-video-2";
		const prompt = "Follow the gull across the harbor";
		const reads: string[] = [];
		await page.route(`https://${frameHost}/**`, (route) => {
			reads.push(route.request().url());
			return route.abort();
		});
		await page.getByLabel("Video model and provider").selectOption(model);
		await page.getByRole("radio", { name: "Animate a still" }).press("Space");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await page.getByRole("textbox", { name: "Starting frame" }).fill(`${start}#frame-secret`);
		const ratios = page.getByRole("group", { name: "Aspect ratio" });
		const follow = ratios.getByRole("radio", { name: "Model default" });
		const portrait = ratios.getByRole("radio", { name: "3:4", exact: true });
		const nearest = /closest|nearest/i;
		await expect(ratios.getByRole("radio")).toHaveCount(7);
		await expect(follow).toBeChecked();
		await expect(page.getByText(nearest)).toBeVisible();
		await expect(page.getByText(/Choose the aspect ratio yourself/)).toHaveCount(0);

		const inspect = page.getByRole("button", { name: "Review request" });
		const review = page.getByRole("region", { name: "Review", exact: true });
		const linked = page.waitForResponse(`${origin}/video/review`);
		await inspect.press("Enter");
		const answer = await (await linked).json();
		expect(answer.preview.input).not.toHaveProperty("aspect_ratio");
		for (const secret of [...secrets, "frame-secret"])
			expect(JSON.stringify(answer)).not.toContain(secret);
		await expect(review).toContainText(`Starting frame · ${frameHost}`);
		await expect(review).toContainText("query and fragment");
		await expect(review).toContainText(/JPEG.*PNG.*WebP.*20 MB/);
		await expect(review).toContainText(nearest);
		await expect(review).toContainText("Estimated 72 Poyo.ai credits");

		await portrait.press("Space");
		await inspect.press("Enter");
		await expectVideoOutput(review, "720p · 3:4");
		await expect(review).toContainText("720 × 960");
		const terms = review.getByRole("checkbox", { name: videoEstimateConsent });
		const filtering = review.getByRole("checkbox", { name: /no enable_safety_checker field/ });
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await filtering.press("Space");
		await expect(queue).toBeDisabled();
		await terms.press("Space");
		await expect(queue).toBeEnabled();

		await chooseFrame(page, "Starting frame", await frameJpeg("panorama.jpg", 240, 2400, true));
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
		await expect(portrait).toBeChecked();
		await page
			.getByRole("button", { name: "Use Model default, which follows the starting frame" })
			.press("Enter");
		await expect(follow).toBeFocused();
		await page.getByRole("combobox", { name: "Duration (seconds)" }).selectOption("30");
		await expect(follow).toBeChecked();
		const staged = page.waitForResponse(`${origin}/video/file-review`);
		await inspect.press("Enter");
		const reviewed = await (await staged).json();
		expect(reviewed.preview.input).not.toHaveProperty("aspect_ratio");
		await expect(review).toContainText("2400 × 240");
		await expect(review).toContainText(nearest);
		await expect(review).not.toContainText("query and fragment");
		await expect(review).toContainText("Estimated 432 Poyo.ai credits");
		await expect(review).toContainText("MP4 files up to 30 seconds");
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			320,
		);

		await expect(terms).not.toBeChecked();
		await expect(filtering).not.toBeChecked();
		await terms.press("Space");
		await expect(queue).toBeDisabled();
		await filtering.press("Space");
		await expect(queue).toBeEnabled();
		expect([uploads.length, sent.length]).toEqual([0, 0]);
		await queue.press("Enter");
		await viewQueuedJob(page);
		const saved = page.getByRole("link", { name: "Open saved video" });
		await expect(saved).toBeVisible({ timeout: 25_000 });
		expect(uploads).toHaveLength(1);
		expect(
			createHash("sha256")
				.update(Buffer.from(await uploads[0].arrayBuffer()))
				.digest("hex"),
		).toBe(reviewed.files[0].stage.digest);
		expect(sent).toEqual([
			{ model, input: { prompt, duration: 30, resolution: "720p", image_urls: [hostedFrame(1)] } },
		]);
		expect(reads).toEqual([]);
		await saved.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const gallery = page.url();
		fixture.goOffline();
		await server.stop();
		server = await startStudio(directory, port, false, env);
		await expectOfflineGallery(page, gallery, bytes);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
});

test("C1 keeps five first-frame keys in Review with their own reasons", async ({ page }) => {
	const directory = await createOwnerDirectory();
	const sent: unknown[] = [];
	const fixture = poyoFixtures(h3MaxShape(), sent);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video`);
		const picker = page.getByRole("combobox", { name: "Video model and provider" });
		const review = page.getByRole("region", { name: "Review", exact: true });
		for (const [model, reason, framing] of [
			["wan2.2-image-to-video-fast", /bind Wan 2.2 Fast to Flash/],
			[
				"wan2.5-image-to-video",
				/returns one video/,
				/Alibaba Cloud documents.*approximately follows/,
			],
			["wan2.6-image-to-video", /720p first-frame ceiling/],
			["vidu-q4", /names no file/, /Poyo.ai documents.*follows/],
		] as const) {
			await picker.selectOption(model);
			await expect(review.getByRole("status")).toContainText(reason);
			if (framing) await expect(review.getByText(framing)).toBeVisible();
			await expect(page.getByRole("button", { name: /^(Queue|Review request)/ })).toHaveCount(0);
		}
		await picker.selectOption("seedance-1.0-pro");
		await expect(
			review.getByText(/Animate a still is Review only.*omitted-ratio default/),
		).toBeVisible();
		await expect(page.getByRole("radio", { name: "Animate a still" })).toHaveCount(0);
		expect(sent).toEqual([]);
		expect(fixture.requests.filter(({ path }) => path === "/poyo/upload")).toEqual([]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("Kling 4.5 Preview checks a local end beside a public start and reopens the 480p Draft offline", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const uploads: File[] = [];
	const fixture = poyoFixtures(bytes, sent, uploads);
	const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await signInWithPoyo(page, server);
		await page.setViewportSize({ width: 320, height: 720 });
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("kling-4.5-preview");
		await page.getByRole("radio", { name: "Animate a still" }).press("Space");
		const resolution = page.getByRole("combobox", { name: "Resolution" });
		await expect(resolution).toHaveValue("480p");
		await expect(resolution.getByRole("option", { name: "1080p" })).toBeDisabled();
		await expect(page.getByRole("group", { name: "Aspect ratio" })).toHaveCount(0);
		const opening = page.getByRole("textbox", { name: "Starting frame" });
		const inspect = page.getByRole("button", { name: "Review request" });
		const review = page.getByRole("region", { name: "Review", exact: true });
		await opening.fill(start);
		await inspect.press("Enter");
		await expect(review).toContainText("480p Draft");
		await expect(review).toContainText("Estimated 88 Poyo.ai credits");
		await expect(review).not.toContainText("start-sentinel");

		await page.getByRole("radio", { name: "First and last frame" }).press("Space");
		await opening.fill(start);
		await expect(page.getByLabel("Ending frame file")).toHaveAccessibleDescription(
			/16 MiB.*10 MB.*30 MB/,
		);
		await chooseFrame(page, "Ending frame", await frameJpeg("over.jpg", 751, 300, true));
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
		await inspect.press("Enter");
		await expect(review).toContainText("Ending frame is 300 × 751 px");
		await expect(review).not.toContainText("Estimated 88 Poyo.ai credits");
		await expect(review.getByRole("checkbox")).toHaveCount(0);
		await page.getByRole("button", { name: "Remove the ending frame file" }).press("Enter");
		await chooseFrame(page, "Ending frame", await frameJpeg("edge.jpg", 750, 300, true));
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
		const reviewing = page.waitForResponse(`${origin}/video/file-review`);
		await inspect.press("Enter");
		const response = await (await reviewing).text();
		for (const secret of secrets) expect(response).not.toContain(secret);
		await expect(review).toContainText("Ending frame 300 × 750 px");
		await expect(review).toContainText("480p Draft");
		await expect(review).toContainText("Estimated 88 Poyo.ai credits");
		await expect(review.getByRole("list", { name: "Frames" }).getByRole("listitem")).toHaveText([
			`Starting frame · ${frameHost}`,
			"Ending frame · local file",
		]);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			320,
		);
		const terms = review.getByRole("checkbox", { name: videoEstimateConsent });
		const filtering = review.getByRole("checkbox", { name: /no enable_safety_checker field/ });
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await terms.press("Space");
		await expect(queue).toBeDisabled();
		await filtering.press("Space");
		await expect(queue).toBeEnabled();
		expect([uploads.length, sent.length]).toEqual([0, 0]);
		await queue.press("Enter");
		await viewQueuedJob(page);
		const saved = page.getByRole("link", { name: "Open saved video" });
		await expect(saved).toBeVisible({ timeout: 25_000 });
		expect(uploads).toHaveLength(1);
		expect(sent).toEqual([
			{
				model: "kling-4.5-preview",
				input: { duration: 10, resolution: "480p", image_urls: [start, hostedFrame(1)] },
			},
		]);
		await saved.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const gallery = page.url();
		fixture.goOffline();
		await server.stop();
		server = await startStudio(directory, port, false, env);
		await expectOfflineGallery(page, gallery, bytes);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
});

for (const [model, title, ratio] of [
	["kling-4.5-preview", "Kling 4.5 Preview", null],
	["seedance-2", "Seedance 2", "auto"],
	["muse-video-2", "Muse Video 2", "Model default"],
	["muse-video-2", "Muse Video 2", "21:9"],
] as const) {
	const seedance = model === "seedance-2";
	const paired = ratio === null || seedance;
	test(`${title} Run again restores a failed ${paired ? "frame pair" : `start at ${ratio}`} without media or consent`, async ({
		page,
	}) => {
		test.setTimeout(90_000);
		const directory = await createOwnerDirectory();
		const sent: unknown[] = [];
		const fixture = poyoFixtures("failed", sent);
		const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
		let server: Studio | undefined;
		try {
			server = await startStudio(directory, "0", false, env);
			await signInWithPoyo(page, server);
			await page.goto(`${server.origin.origin}/video`);
			const seconds = seedance ? 15 : 17;
			const resolution = ratio === null ? "480p" : "720p";
			const prompt = "Follow the boat from dawn to dusk";
			const picker = page.getByLabel("Video model and provider");
			const mode = page.getByRole("radio", {
				name: paired ? "First and last frame" : "Animate a still",
			});
			const editor = page.getByRole("textbox", { name: "Prompt", exact: true });
			const duration = page.getByRole("combobox", { name: "Duration (seconds)" });
			const opening = page.getByRole("textbox", { name: "Starting frame" });
			const ending = page.getByRole("textbox", { name: "Ending frame" });
			const inspect = page.getByRole("button", { name: "Review request" });
			const review = page.getByRole("region", { name: "Review", exact: true });
			const terms = review.getByRole("checkbox", { name: videoEstimateConsent });
			const filtering = review.getByRole("checkbox", { name: /no enable_safety_checker field/ });
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			const reviewFrames = async () => {
				await opening.fill(start);
				if (paired) await ending.fill(end);
				await inspect.press("Enter");
			};
			await picker.selectOption(model);
			await mode.press("Space");
			if (seedance)
				await page.getByRole("combobox", { name: "Resolution" }).selectOption(resolution);
			if (ratio === "21:9" || ratio === "auto")
				await page.getByRole("radio", { name: ratio, exact: true }).press("Space");
			await editor.fill(prompt);
			await duration.selectOption(String(seconds));
			await reviewFrames();
			await terms.check();
			if (!seedance) await filtering.check();
			await queue.press("Enter");
			await viewQueuedJob(page);
			await expect(page.getByRole("article")).toContainText("Job failed", { timeout: 25_000 });
			await page.getByRole("link", { name: "Run again", exact: true }).press("Enter");
			await expect(picker).toHaveValue(model);
			await expect(mode).toBeChecked();
			await expect(editor).toHaveValue(prompt);
			await expect(duration).toHaveValue(String(seconds));
			if (paired)
				await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue(resolution);
			if (ratio) await expect(page.getByRole("radio", { name: ratio, exact: true })).toBeChecked();
			await expect(opening).toHaveValue("");
			if (paired) await expect(ending).toHaveValue("");
			await expect(inspect).toBeDisabled();
			await expect(queue).toHaveCount(0);
			await reviewFrames();
			await expect(terms).not.toBeChecked();
			if (!seedance) await expect(filtering).not.toBeChecked();
			await expect(queue).toBeDisabled();
			expect(sent).toEqual([
				{
					model,
					input: {
						prompt,
						duration: seconds,
						resolution,
						...(seedance && {
							aspect_ratio: "auto",
							generate_audio: false,
							enable_safety_checker: false,
						}),
						image_urls: paired ? [start, end] : [start],
						...(ratio === "21:9" && { aspect_ratio: ratio }),
					},
				},
			]);
		} finally {
			await server?.stop();
			await fixture.stop();
			await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("Kling 4.0 reviews text, checks a local end beside a public start and saves one clip", async ({
	page,
}) => {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const pricing = await bundledPricingHome();
	const sent: unknown[] = [];
	const uploads: File[] = [];
	const fixture = poyoFixtures(h3MaxShape(), sent, uploads);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, { ...fixture.env, XDG_CACHE_HOME: pricing });
		const { origin } = server.origin;
		await signInWithPoyo(page, server);
		const prompt = "A lantern drifts away";
		const select = async (mode: string) => {
			await page.goto(`${origin}/video`);
			await page.getByLabel("Video model and provider").selectOption("kling-4.0");
			await page.getByRole("radio", { name: mode }).check();
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		};
		const check = page.getByRole("button", { name: "Review request" });
		const review = page.getByRole("region", { name: "Review", exact: true });
		await select("Text to video");
		await expect(page.getByRole("radio", { name: "Guide with reference images" })).toBeVisible();
		const response = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/video/review",
		);
		await check.press("Enter");
		const reviewed = await (await response).json();
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: "212.5" });
		expect(reviewed.preview.input).toMatchObject({
			duration: 5,
			aspect_ratio: "16:9",
			resolution: "1080p",
			dynamic_range: "sdr",
		});
		expect(reviewed.preview.input).not.toHaveProperty("enable_safety_checker");
		await expect(review).toContainText("other characters / 11,000");
		await expect(review).toContainText("5 seconds · SDR");
		await expect(review).toContainText("Selected output · 1080p · 16:9");
		await expect(review).toContainText("still charged");
		await select("Animate a still");
		await page.getByRole("textbox", { name: "Starting frame" }).fill(start);
		await check.press("Enter");
		await expect(review).toContainText("One starting frame.");
		await expect(review).toContainText("Selected output · 720p");
		await expect(review).toContainText("142.5");
		await select("Guide with reference images");
		await page
			.getByRole("textbox", { name: "Reference image 1 · prompt name @Image1" })
			.fill(start);
		await check.press("Enter");
		await expect(review).toContainText("1080p · 16:9 · 1 reference image");
		await expect(review).toContainText("212.5");
		await expect(review).toContainText("@Image1");
		await expect(review).not.toContainText("start-sentinel");
		await select("First and last frame");
		await expect(
			page.getByText(/Kling says the starting frame sets.*Poyo.ai documents/),
		).toBeVisible();
		await expect(page.getByRole("group", { name: "Aspect ratio" })).toHaveCount(0);
		await page.getByRole("textbox", { name: "Starting frame" }).fill(start);
		await chooseFrame(page, "Ending frame", await frameJpeg("rotated.jpg", 751, 299, true));
		await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
		await check.press("Enter");
		await expect(review).toContainText("Two frames, starting frame first and ending frame second.");
		await expect(review).toContainText("Ending frame 299 × 751 px");
		await expect(review).toContainText("at least 300 px");
		await expect(review).toContainText("142.5");
		await expect(review.getByRole("checkbox")).toHaveCount(2);
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await review.getByRole("checkbox", { name: videoEstimateConsent }).check();
		await expect(queue).toBeDisabled();
		await review.getByRole("checkbox", { name: /no enable_safety_checker field/ }).check();
		expect([uploads.length, sent.length]).toEqual([0, 0]);
		await queue.press("Enter");
		await viewQueuedJob(page);
		const saved = page.getByRole("link", { name: "Open saved video" });
		await expect(saved).toBeVisible({ timeout: 25_000 });
		fixture.goOffline();
		await saved.press("Enter");
		await expect(await loadSavedVideo(page)).toBeVisible();
		expect(uploads).toHaveLength(1);
		expect(sent).toEqual([
			{
				model: "kling-4.0",
				input: {
					duration: 5,
					resolution: "720p",
					dynamic_range: "sdr",
					prompt,
					image_urls: [start, hostedFrame(1)],
				},
			},
		]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(pricing, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
});

for (const [model, pairPrice, referencePrice] of [
	["veo3.1-fast-official", "60", "120"],
	["veo3.1-quality-official", "192", "384"],
] as const) {
	for (const reference of [false, true]) {
		test(`Veo Official ${model} saves and reopens ${reference ? "three references" : "paired frames"} offline`, async ({
			page,
		}) => {
			test.setTimeout(120000);
			page.setDefaultTimeout(15000);
			const directory = await createOwnerDirectory();
			const bytes = h3MaxShape();
			const sent: unknown[] = [],
				uploads: File[] = [];
			const fixture = poyoFixtures(bytes, sent, uploads);
			const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
			const mixed = !reference && model === "veo3.1-fast-official";
			const ratio = mixed ? "9:16" : "16:9";
			const images = reference ? [start, end, start] : [mixed ? hostedFrame(1) : start, end];
			const prompt = "Follow a lantern at dawn";
			let server: Studio | undefined;
			try {
				server = await startStudio(directory, "0", false, env);
				const { origin, port } = server.origin;
				const browserReads: string[] = [];
				await page.route("**/*", (route) => {
					const url = route.request().url();
					if (new URL(url).origin === origin) return route.continue();
					browserReads.push(url);
					return route.abort();
				});
				await signInWithPoyo(page, server);
				await page.goto(`${origin}/video`);
				await page.getByLabel("Video model and provider").selectOption(model);
				await page
					.getByRole("radio", {
						name: reference ? "Guide with reference images" : "First and last frame",
					})
					.check();
				await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
				if (reference) {
					const group = page.getByRole("group", { name: "Reference images" });
					await expect(group.getByRole("textbox")).toHaveCount(3);
					await expect(group.locator('input[type="file"]')).toHaveCount(0);
					await expect(page.getByRole("button", { name: /match/i })).toHaveCount(0);
					for (const [i, link] of images.entries())
						await group
							.getByRole("textbox", { name: `Reference image ${i + 1}`, exact: true })
							.fill(link);
				} else {
					await page.getByRole("textbox", { name: "Ending frame" }).fill(end);
					if (mixed) {
						await chooseFrame(page, "Starting frame", await frameJpeg("tall.jpg", 640, 360, true));
						await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
					} else await page.getByRole("textbox", { name: "Starting frame" }).fill(start);
				}
				const reviewing = page.waitForResponse(
					origin + (mixed ? "/video/file-review" : "/video/review"),
				);
				await page.getByRole("button", { name: "Review request" }).press("Enter");
				const answer = await (await reviewing).json();
				expect(answer.quote).toMatchObject({
					status: "known",
					perRequest: reference ? referencePrice : pairPrice,
				});
				for (const secret of secrets) expect(JSON.stringify(answer)).not.toContain(secret);
				const review = page.getByRole("region", { name: "Review", exact: true });
				if (reference) {
					await expect(
						review.locator("details").filter({ hasText: "Outgoing request" }),
					).toHaveJSProperty("open", false);
					await expect(review.getByText("1080p · 16:9 · 3 reference images")).toBeVisible();
					await expect(
						review.getByRole("list", { name: "Reference images" }).getByRole("listitem"),
					).toHaveText(images.map((_, i) => `Reference image ${i + 1} · ${frameHost}`));
					if (model === "veo3.1-fast-official")
						await expect(review.getByText(/infers the fixed ratios.*Google/)).toBeVisible();
					await expect(review).not.toContainText(/20 MB|JPEG or PNG/);
				} else {
					await expectVideoOutput(review, `1080p · ${ratio}`);
					await expect(
						review.getByRole("list", { name: "Frames" }).getByRole("listitem"),
					).toHaveText([
						`Starting frame · ${mixed ? "local file" : frameHost}`,
						`Ending frame · ${frameHost}`,
					]);
					if (mixed) {
						await expect(review.getByText(/360 × 640/)).toBeVisible();
						await expect(review).toContainText(
							"ending frame link to Poyo.ai in full without opening it",
						);
					}
					await expect(review.getByText(/Google lists JPEG or PNG.*20 MB/)).toBeVisible();
				}
				await expect(
					review.getByText(`${reference ? 8 : 4} seconds · Sound on`, { exact: false }),
				).toBeVisible();
				await expect(review).toContainText("WebM");
				await expect(review).not.toContainText(
					/1,?920 × 1,?080|1,?080 × 1,?920|does not state .*frame size/i,
				);
				const queue = review.getByRole("button", { name: "Queue 1 request" });
				await expect(queue).toBeDisabled();
				await review.getByRole("checkbox", { name: videoEstimateConsent }).check();
				expect([uploads.length, sent.length]).toEqual([0, 0]);
				await queue.press("Enter");
				await viewQueuedJob(page);
				const open = page.getByRole("link", { name: "Open saved video" });
				await expect(open).toBeVisible({ timeout: 20000 });
				expect(uploads).toHaveLength(mixed ? 1 : 0);
				expect(sent).toEqual([
					{
						model,
						input: {
							prompt,
							image_urls: images,
							generation_type: reference ? "reference" : "frame",
							sound: true,
							duration: reference ? 8 : 4,
							resolution: "1080p",
							aspect_ratio: ratio,
							enable_safety_checker: false,
						},
					},
				]);
				const html = await page.content();
				for (const secret of secrets) {
					expect(html).not.toContain(secret);
					expect(server.diagnostics()).not.toContain(secret);
				}
				await open.press("Enter");
				await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
				const gallery = page.url();
				fixture.goOffline();
				const requests = fixture.requests.length;
				await server.stop();
				server = await startStudio(directory, port, false, env);
				await removePoyoKey(page, origin);
				await expectOfflineGallery(page, gallery, bytes);
				expect(fixture.requests).toHaveLength(requests);
				expect(browserReads.filter((url) => url.includes(frameHost))).toEqual([]);
			} finally {
				await server?.stop();
				fixture.stop();
				await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
				await rm(directory, { recursive: true, force: true });
			}
		});
	}
}

test("Kling 4.0 saves a starting frame and ordered subjects beside reference images", async ({
	page,
}) => {
	test.setTimeout(120000);
	page.setDefaultTimeout(12000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [],
		uploads: File[] = [];
	const fixture = poyoFixtures(bytes, sent, uploads);
	const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		const external: string[] = [];
		await page.route("**/*", (route) => {
			const url = route.request().url();
			if (new URL(url).origin === origin) return route.continue();
			external.push(url);
			return route.abort();
		});
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("kling-4.0");
		await page.getByRole("radio", { name: "Guide with reference images" }).check();
		const prompt = "Follow @Element1 past @Element2 in @Image1 and @image_1.";
		const field = (name: string) => page.getByRole("textbox", { name, exact: true });
		const press = (name: string) => page.getByRole("button", { name, exact: true }).press("Enter");
		await field("Prompt").fill(prompt);
		const ref = "https://guide.example.org/street?sig=ref-secret";
		const front = "https://actor.example.org/face?sig=subject-secret";
		const side = "http://actor.example.org/portrait#left";
		const button = page.getByRole("button", { name: "Review request" });
		const problem = /Enter public links starting with lowercase/;
		const fillLink = async (name: string, value: string) => {
			const link = field(name);
			await expect(link).not.toHaveAccessibleDescription(/Enter public links/);
			await expect(button).toBeDisabled();
			// An empty starting frame or view says why Review waits, without counting as an error.
			if (!name.startsWith("Reference image")) {
				const empty = "Add a public link here to review the request.";
				await expect(link).toHaveAccessibleDescription(empty);
				await expect(link).toHaveAttribute("aria-invalid", "false");
				await expect(button).toHaveAccessibleDescription(new RegExp(empty));
			}
			for (const [bad, message] of [
				["not a link", problem],
				["HTTPS://example.org/view", problem],
				["HTTPS://example.org/".padEnd(8193, "a"), problem],
				["https://example.org/".padEnd(8193, "a"), /Shorten each link to 8,192 characters/],
			] as const) {
				await link.fill(bad);
				await expect(link).toHaveAttribute("aria-invalid", "true");
				await expect(link).toHaveAccessibleDescription(message);
				await expect(button).toHaveAccessibleDescription(message);
				// Like every other link field, it does not interrupt typing.
				await expect(page.getByRole("status").filter({ hasText: message })).toHaveCount(0);
				if (name.startsWith("@Element"))
					await expect(field("Starting frame")).not.toHaveAccessibleDescription(message);
				await expect(button).toBeDisabled();
			}
			await link.fill(value);
			await expect(link).toHaveAttribute("aria-invalid", "false");
			await expect(link).not.toHaveAccessibleDescription(problem);
		};
		await fillLink("Reference image 1 · prompt name @Image1", ref);
		await press("Add starting frame");
		await expect(field("Starting frame")).toBeFocused();
		await fillLink("Starting frame", start);
		await press("Add subject");
		await expect(field("@Element1 · view 1 (front)")).toBeFocused();
		await fillLink("@Element1 · view 1 (front)", side);
		// Each link explains its own problem, whichever was entered last.
		const long = "Shorten each link to 8,192 characters or fewer.";
		const first = field("Starting frame");
		const second = field("@Element1 · view 1 (front)");
		for (const [link, other] of [
			[first, second],
			[second, first],
		]) {
			await link.fill("https://example.org/".padEnd(8193, "a"));
			await other.fill("not a link");
			await expect(link).toHaveAccessibleDescription(long);
			await expect(other).toHaveAccessibleDescription(
				"Enter public links starting with lowercase http:// or https:// and without credentials.",
			);
			for (const text of [new RegExp(long), problem])
				await expect(button).toHaveAccessibleDescription(text);
			await expect(page.locator("#kling-help")).not.toContainText(/Enter public links|Shorten/);
		}
		await first.fill(start);
		await second.fill(side);
		for (const link of [first, second]) await expect(link).toHaveAccessibleDescription("");
		await field("@Element1 · view 2").fill(front);
		await press("Move up @Element1 · view 2");
		await expect(field("@Element1 · view 1 (front)")).toBeFocused();
		await press("Add view to @Element1");
		await field("@Element1 · view 3").fill(side);
		await press("Add view to @Element1");
		await expect(field("@Element1 · view 4")).toBeFocused();
		await press("Remove @Element1 · view 4");
		await press("Add subject");
		await field("@Element2 · view 1 (front)").fill(end);
		await field("@Element2 · view 2").fill(start);
		await press("Move up @Element2");
		await expect(field("@Element1 · view 1 (front)")).toBeFocused();
		await press("Add subject");
		await press("Add view to @Element3");
		await expect(page.getByText(/10\/10 links.*5\/15 assets/)).toBeVisible();
		await expect(page.getByRole("button", { name: "Add subject", exact: true })).toBeDisabled();
		await expect(page.getByRole("button", { name: "Add a reference image" })).toHaveCount(0);
		await press("Remove Starting frame");
		await expect(page.getByRole("button", { name: "Add starting frame" })).toBeFocused();
		await press("Add starting frame");
		await field("Starting frame").fill(start);
		await press("Remove @Element3 · view 3");
		await press("Remove @Element3");
		await expect(field("@Element2 · view 1 (front)")).toHaveValue(front);
		await expect(field("Prompt")).toHaveValue(prompt);
		await expect(page.getByText(/7\/10 links.*4\/15 assets/)).toBeVisible();
		await expect(page.getByText(/Check prompt tags/)).toBeVisible();
		await expect(
			page.getByRole("group", { name: "Reference images" }).locator('input[type="file"]'),
		).toHaveCount(0);
		const reviewing = page.waitForResponse(`${origin}/video/review`);
		await press("Review request");
		const answer = await (await reviewing).json();
		const review = page.getByRole("region", { name: "Review", exact: true });
		for (const secret of [...secrets, "ref-secret", "subject-secret", "#left"])
			expect(JSON.stringify(answer)).not.toContain(secret);
		await expect(
			review.locator("details").filter({ hasText: "Outgoing request" }),
		).toHaveJSProperty("open", false);
		for (const text of [
			"1080p · 16:9 · 1 reference image",
			"7 of 10 public links",
			"4 of 15 provider assets",
			"Offline fixtures",
			"balance endpoint",
			"212.5",
			"Starting frame · frames.example.com",
			"@Element2 · view 1 (front) · actor.example.org",
			"Siluet sends the full links",
		])
			await expect(review).toContainText(text);
		await expect(review.getByRole("checkbox")).toHaveCount(2);
		await review.getByRole("checkbox", { name: videoEstimateConsent }).check();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		await review.getByRole("checkbox", { name: /no enable_safety_checker field/ }).check();
		await queue.press("Enter");
		await viewQueuedJob(page);
		const open = page.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 25000 });
		await expect(page.locator("body")).toContainText(
			"Starting frame · Reference image 1 · @Element1 · 2 views · @Element2 · 3 views",
		);
		for (const secret of [
			...secrets,
			frameHost,
			"guide.example.org",
			"actor.example.org",
			"subject-secret",
		]) {
			expect(await page.content()).not.toContain(secret);
			expect(server.diagnostics()).not.toContain(secret);
		}
		expect(sent).toEqual([
			{
				model: "kling-4.0",
				input: {
					duration: 5,
					resolution: "1080p",
					aspect_ratio: "16:9",
					dynamic_range: "sdr",
					prompt,
					image_urls: [start],
					reference_image_urls: [ref],
					kling_elements: [
						{ element_input_urls: [end, start] },
						{ element_input_urls: [front, side, side] },
					],
				},
			},
		]);
		expect(uploads).toEqual([]);
		await open.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const gallery = page.url();
		fixture.goOffline();
		const count = fixture.requests.length;
		await server.stop();
		server = await startStudio(directory, port, false, env);
		await removePoyoKey(page, origin);
		await expectOfflineGallery(page, gallery, bytes);
		expect(fixture.requests).toHaveLength(count);
		expect(external).toEqual([]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
});
