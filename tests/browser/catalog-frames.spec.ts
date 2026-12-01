// Poyo.ai frames in the built app (G8): H3 Max's derived frame operations sit beside its shipped
// text-to-video. Each journey reviews public frame links that nothing opens, queues one request
// against offline provider fixtures, saves the one video automatically and reopens it offline.
import { rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { h3MaxShape } from "../fixtures/video/real-clips";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { seekThenPlay } from "./saved-video-playback";
import { test } from "./studio-test";

type Studio = Awaited<ReturnType<typeof startStudio>>;
const task = "poyo_frames_video_1";
const resultUrl = "https://93.184.216.34/result/video?signature=frames-private";
const frameHost = "frames.example.com";
const start = `https://${frameHost}/start.png?X-Amz-Signature=start-sentinel&X-Amz-Expires=900`;
const end = `https://${frameHost}/end.png?X-Amz-Signature=end-sentinel`;
const secrets = ["X-Amz-Signature", "start-sentinel", "end-sentinel", "start.png", "end.png"];

/** Offline Poyo.ai fixtures: one acknowledged submit, a finished task, then the clip itself. */
function poyoFixtures(bytes: Uint8Array<ArrayBuffer>, sent: unknown[]) {
	return startProviderFixtures(async (request, path) => {
		if (path === "/poyo/submit") {
			sent.push(await request.json());
			return Response.json({ code: 200, data: { task_id: task, status: "not_started" } });
		}
		if (path === `/poyo/status/${task}`)
			return Response.json({
				code: 200,
				data: {
					task_id: task,
					status: "finished",
					files: [{ file_type: "video", file_url: resultUrl }],
				},
			});
		if (path === "/media/video") return new Response(bytes);
		return null;
	});
}

async function signInWithPoyo(page: Page, server: Studio) {
	const { origin } = server.origin;
	await expect.poll(server.token).not.toBe("");
	await claimOwner(page, server, crypto.randomUUID());
	const response = await ownerRequest(page).post(`${origin}/settings/providers?/connect`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "poyo", key: providerFixtureKeys.poyo },
	});
	expect(response.ok()).toBe(true);
}

/**
 * One H3 Max frame journey: choose the frame operation beside the shipped text, enter the frames,
 * review (no raw URL returns), consent, queue once, then save, restart and reopen offline.
 */
async function frameJourney(
	page: Page,
	operation: "Animate a still" | "First and last frame",
	resolution: "480p" | "768p",
) {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const fixture = poyoFixtures(bytes, sent);
	const browserReads: string[] = [];
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin, port } = server.origin;
		await page.route("**/*", (route) => {
			const url = route.request().url();
			if (new URL(url).origin === origin) return route.continue();
			browserReads.push(url);
			return route.abort();
		});
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video?model=h3-max`);
		await expect(page.getByRole("heading", { name: "H3 Max · Poyo.ai" })).toBeVisible();
		// The shipped text-to-video stays the first mode; the frame operations derive beside it.
		await expect(page.getByRole("radio", { name: "Create video" })).toBeChecked();
		await page.getByRole("radio", { name: operation }).check();
		await page.getByRole("textbox", { name: "Prompt" }).fill("A paper boat drifts between frames");
		await page.getByRole("textbox", { name: "Starting frame" }).fill(start);
		const both = operation === "First and last frame";
		if (both) await page.getByRole("textbox", { name: "Ending frame" }).fill(end);
		else await expect(page.getByRole("textbox", { name: "Ending frame" })).toHaveCount(0);
		await expect(page.getByText("Framing follows the starting frame.").first()).toBeVisible();
		// 1080p is held for frames: the composer never offers it.
		const tiers = page.getByRole("combobox", { name: "Resolution" });
		await expect(tiers.getByRole("option", { name: "1080p" })).toBeDisabled();
		await tiers.selectOption(resolution);

		const reviewResponse = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/video/review",
		);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const reviewText = await (await reviewResponse).text();
		for (const secret of secrets) expect(reviewText).not.toContain(secret);
		const review = page.getByRole("region", { name: "Review", exact: true });
		const frames = review.getByRole("list", { name: "Frames" });
		await expect(frames.getByRole("listitem")).toHaveText(
			both
				? [`Starting frame · ${frameHost}`, `Ending frame · ${frameHost}`]
				: [`Starting frame · ${frameHost}`],
		);
		await expect(
			review.getByText(`At ${resolution}, Siluet expects a starting frame between`),
		).toBeVisible();
		await expect(review.getByText(/^Total unknown\./)).toBeVisible();
		await review
			.getByRole("checkbox", { name: "I accept the unknown price and Gallery Save limitations." })
			.check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await expect(page).toHaveURL(/\/jobs#job-/);
		const article = page.getByRole("article");
		await expect(
			article.getByText(both ? "Starting frame · Ending frame" : "Starting frame", { exact: true }),
		).toBeVisible();
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		const jobsHtml = await page.content();
		for (const secret of secrets) expect(jobsHtml).not.toContain(secret);
		const open = article.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		await open.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const path = new URL(page.url()).pathname;
		await server.stop();
		server = await startStudio(directory, port, false, fixture.env);
		await ownerRequest(page).post(`${origin}/settings/providers?/remove`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo" },
		});
		await page.goto(origin + path);
		const video = page.getByLabel("Saved video playback");
		await expect(video).toBeVisible();
		await seekThenPlay(page, video);
		expect(
			await (await ownerRequest(page).get(`${origin + path}/media?download=1`)).body(),
		).toEqual(Buffer.from(bytes));
		// One POST with the frames in role order and no aspect ratio; nothing read a frame host.
		expect(sent).toEqual([
			{
				model: "h3-max",
				input: {
					prompt: "A paper boat drifts between frames",
					duration: 5,
					resolution,
					image_urls: both ? [start, end] : [start],
					enable_safety_checker: false,
				},
			},
		]);
		expect(fixture.requests.filter((request) => request.path === "/poyo/submit")).toHaveLength(1);
		expect(browserReads.filter((url) => url.includes(frameHost))).toEqual([]);
		expect(fixture.requests.some((request) => request.path.includes("start.png"))).toBe(false);
	} finally {
		await server?.stop();
		fixture.stop();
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
		await expect(
			review.getByText("At 480p, Siluet expects a starting frame between 1:4 and 4:1"),
		).toBeVisible();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await review
			.getByRole("checkbox", { name: "I accept the unknown price and Gallery Save limitations." })
			.check();
		await expect(queue).toBeDisabled();
		await review.getByRole("checkbox", { name: /no enable_safety_checker field/ }).check();
		await queue.press("Enter");
		await expect(page).toHaveURL(/\/jobs#job-/);
		const article = page.getByRole("article");
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		const open = article.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		await open.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const path = new URL(page.url()).pathname;
		await server.stop();
		server = await startStudio(directory, port, false, fixture.env);
		await ownerRequest(page).post(`${origin}/settings/providers?/remove`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo" },
		});
		await page.goto(origin + path);
		const video = page.getByLabel("Saved video playback");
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

test("a frame-only model, Wan 3.0 image-to-video, animates a still with a blank optional prompt: Save and offline reopen", async ({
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
		await page.getByRole("radio", { name: "4:3" }).check();
		// The held adaptive value is never selectable for frames.
		await expect(page.getByRole("radio", { name: "adaptive" })).toBeDisabled();
		await page.getByRole("checkbox", { name: "Audio" }).uncheck();
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(
			review.getByText(
				"Poyo.ai does not say whether the ratio or the starting frame sets this clip's shape.",
				{ exact: false },
			),
		).toBeVisible();
		await review
			.getByRole("checkbox", { name: "I accept the unknown price and Gallery Save limitations." })
			.check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await expect(page).toHaveURL(/\/jobs#job-/);
		const article = page.getByRole("article");
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		const open = article.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 20_000 });
		await open.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const path = new URL(page.url()).pathname;
		await server.stop();
		server = await startStudio(directory, port, false, fixture.env);
		await ownerRequest(page).post(`${origin}/settings/providers?/remove`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo" },
		});
		await page.goto(origin + path);
		const video = page.getByLabel("Saved video playback");
		await expect(video).toBeVisible();
		await seekThenPlay(page, video);
		expect(sent).toEqual([
			{
				model: "wan3.0-image-to-video",
				input: {
					aspect_ratio: "4:3",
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
