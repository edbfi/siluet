// Named subjects on Poyo.ai's Kling 3.0 Standard pair in the built app, from the keyboard: names that
// outlive a removal, a tag without a subject, Review, one submission, Save and an offline reopen.
import { rm } from "node:fs/promises";
import { expect, type Locator } from "@playwright/test";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { markedFile } from "../fixtures/local-image";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { h3MaxShape } from "../fixtures/video/real-clips";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { checkOfflinePlayback, loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";

const task = "kling_subjects_1";
const resultUrl = "https://93.184.216.34/result/video?signature=result-private";
const cast = (name: string) => `https://cast.example.com/${name}?sig=cast-sentinel`;
const frame = (name: string) => `https://frames.example.com/${name}.png?sig=frame-sentinel`;
const prompt = "@element_2 hands a parcel to @element_4";

test("two named subjects survive a removal, queue once with a video and reopen offline", async ({
	page,
}) => {
	page.setDefaultTimeout(8_000);
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await bundledPricingHome();
	const bytes = h3MaxShape();
	const posts: unknown[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit") {
			posts.push(await request.json());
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
		return path === "/media/video" ? new Response(bytes) : null;
	});
	const env = { ...provider.env, XDG_CACHE_HOME: cacheHome };
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	const outside: string[] = [];
	try {
		studio = await startStudio(directory, "0", false, env);
		const { origin, port } = studio.origin;
		await page.route("**/*", (route) => {
			const url = route.request().url();
			if (new URL(url).origin === origin) return route.continue();
			outside.push(url);
			return route.abort();
		});
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		await page.setViewportSize({ width: 360, height: 760 });
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("kling-3.0/standard");
		const operation = page.getByRole("radio", { name: "First and last frame" });
		if (await operation.count()) await operation.check();
		const field = page.getByRole("textbox", { name: "Prompt", exact: true });
		await field.fill(prompt);
		const group = page.getByRole("group", { name: "Subjects (optional)", exact: true });
		await expect(group).toHaveAccessibleDescription(/Add up to 3 characters or objects/);
		const status = group.getByRole("status");
		const missing = group.locator("#subjects-missing");
		const colour = (locator: Locator) => locator.evaluate((node) => getComputedStyle(node).color);
		// Each tag without a subject is named, and it never holds a plain pair.
		await expect(missing).toContainText("@element_2, @element_4: no subject has this tag.");
		// The warning belongs to the prompt, which stands far above it on a phone.
		await expect(field).toHaveAccessibleDescription(
			/@element_2, @element_4: no subject has this tag/,
		);
		await page.getByRole("textbox", { name: "Starting frame", exact: true }).fill(frame("start"));
		await page.getByRole("textbox", { name: "Ending frame", exact: true }).fill(frame("end"));
		const review = page.getByRole("button", { name: "Review request" });
		await expect(review).toBeEnabled();
		await field.fill("A parcel changes hands");
		await expect(missing).toHaveText("");

		const addImage = page.getByRole("button", { name: "Add image subject" });
		const addVideo = page.getByRole("button", { name: "Add video subject" });
		const images = (n: number) =>
			page.getByRole("textbox", { name: `@element_${n} image links, one per line` });
		const video = (n: number) => page.getByRole("textbox", { name: `@element_${n} video link` });
		await addImage.press("Enter");
		await expect(images(1)).toBeFocused();
		await expect(status.filter({ hasText: "@element_1 added." })).toBeVisible();
		const start1 = "Add 2–4 image links.";
		await expect(images(1)).toHaveAccessibleDescription(start1);
		await expect(images(1)).toHaveAttribute("aria-invalid", "false");
		await expect(review).toHaveAccessibleDescription(new RegExp(start1));
		await expect(review).toBeDisabled();
		await addImage.press("Enter");
		await expect(images(2)).toBeFocused();
		await addVideo.press("Enter");
		await expect(video(3)).toBeFocused();
		await expect(video(3)).toHaveAccessibleDescription(
			/Add one public link starting with lowercase http:.* Kling limits video subjects to kling-video-o3 and later models.* Poyo\.ai's manual lists them for Kling 3\.0 Standard, and nobody has confirmed that it accepts them/,
		);
		await expect(addImage).toBeDisabled();
		await expect(addVideo).toBeDisabled();

		// Names stay after a removal, and a removed number never returns.
		await page.getByRole("button", { name: "Remove @element_1" }).press("Enter");
		await expect(images(2)).toBeFocused();
		await expect(status.filter({ hasText: "@element_1 removed." })).toBeVisible();
		await page.getByRole("button", { name: "Remove @element_3" }).press("Enter");
		await expect(addImage).toBeFocused();
		// A tag may be written before the subject that will take it.
		await field.fill(prompt);
		await expect(missing).toContainText("@element_4: no subject has this tag.");
		await addVideo.press("Enter");
		await expect(video(4)).toBeFocused();
		await expect(missing).toHaveText("");
		await expect(field).toHaveValue(prompt);
		// A prompt edit ends the short message and leaves the lasting one.
		await expect(status.filter({ hasText: "@element_4 added." })).toBeVisible();
		await field.fill(`${prompt} by @element_1foo`);
		await expect(status.filter({ hasText: "added." })).toHaveCount(0);
		await expect(missing).toContainText("@element_1foo: no subject has this tag.");
		await field.fill(prompt);

		await images(2).fill(`${cast("front.png")}\n\n${cast("front.png")}`);
		await expect(images(2)).toHaveAccessibleDescription(
			"This link is already used. Use each link once.",
		);
		await expect(images(2)).toHaveAttribute("aria-invalid", "true");
		const linkError = page.locator("#element_2-error");
		const wrong = await colour(linkError);
		// The message stands between the links and the description.
		const [above, message, below] = await Promise.all(
			[
				images(2),
				linkError,
				page.getByRole("textbox", { name: "@element_2 description (optional)" }),
			].map(async (locator) => (await locator.boundingBox())?.y ?? 0),
		);
		expect(above < message && message < below).toBeTruthy();
		expect(wrong).not.toBe(await colour(page.locator("#subjects-help")));
		// An emptied list reads like a new one.
		await images(2).fill("");
		await expect(images(2)).toHaveAttribute("aria-invalid", "false");
		await images(2).fill(`${cast("front.png")}\n\n ${cast("side.png")} \n`);
		await expect(images(2)).toHaveAccessibleDescription("");
		const description = page.getByRole("textbox", {
			name: "@element_2 description (optional)",
		});
		await description.fill("x".repeat(101));
		await expect(description).toHaveAccessibleDescription("Use up to 100 characters.");
		await expect(images(2)).toHaveAccessibleDescription("");
		await expect(review).toHaveAccessibleDescription(/Use up to 100 characters\./);
		await description.fill(`${" ".repeat(9000)}a courier in red `);
		await video(4).fill(cast("walk.mp4"));
		await expect(review).toBeEnabled();
		// A local frame has no public link, so it cannot go with subjects.
		const start = page.getByLabel("Starting frame file", { exact: true });
		await start.setInputFiles(await markedFile("png"));
		const conflict = page.locator("#frames-error");
		await expect(conflict).toContainText("Subjects need public links for both frames.");
		expect(await colour(conflict)).toBe(wrong);
		await expect(review).toHaveAccessibleDescription(/Subjects need public links for both frames/);
		await expect(review).toBeDisabled();
		await page.getByRole("button", { name: "Remove the starting frame file" }).press("Enter");
		await page.getByRole("textbox", { name: "Starting frame", exact: true }).fill(frame("start"));
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			360,
		);

		await review.press("Enter");
		const listed = page.getByRole("list", { name: "Subjects", exact: true }).getByRole("listitem");
		await expect(listed).toHaveText([
			"@element_2 · view 1 · cast.example.com",
			"@element_2 · view 2 · cast.example.com",
			"@element_4 · video · cast.example.com",
		]);
		await expect(page.getByText("Total unknown.")).toBeVisible();
		await expect(page.getByText(/39 credits per billed second/)).toBeVisible();
		for (const text of [
			/Queue sends each subject’s complete links/,
			/subjects must appear in the starting or ending frame/,
			/lists them for kling-3\.0\/standard, and nobody has confirmed that it accepts them/,
		])
			await expect(page.getByText(text)).toBeVisible();
		await page.getByText("Outgoing request", { exact: true }).press("Enter");
		const wire = page.locator("pre");
		await expect(wire).toContainText("[@element_4 · video URL hidden]");
		await expect(wire).toContainText("[Description hidden]");
		expect(await page.content()).not.toMatch(/result-private/);
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		for (const box of await page.locator("#queue-terms").getByRole("checkbox").all())
			await box.press("Space");
		expect(posts).toEqual([]);
		await queue.press("Enter");
		await viewQueuedJob(page);
		await expect(page.getByText("@element_2 · 2 views").first()).toBeVisible();
		await expect(page.getByText("@element_4 · video").first()).toBeVisible();
		expect(JSON.stringify(posts)).toBe(
			JSON.stringify([
				{
					model: "kling-3.0/standard",
					input: {
						prompt,
						duration: 3,
						sound: true,
						image_urls: [frame("start"), frame("end")],
						kling_elements: [
							{
								name: "element_2",
								description: "a courier in red",
								element_input_urls: [cast("front.png"), cast("side.png")],
							},
							{ name: "element_4", element_input_video_urls: [cast("walk.mp4")] },
						],
						multi_shots: false,
						enable_safety_checker: false,
					},
				},
			]),
		);
		const saved = page.getByRole("link", { name: /Open saved video/ });
		await expect(saved).toBeVisible({ timeout: 30_000 });
		expect(await page.getByRole("main").innerText()).not.toMatch(/courier|cast\.example|sentinel/);
		const path = (await saved.getAttribute("href")) as string;
		const job = page.url();
		await studio.stop();
		studio = undefined;
		offline = true;
		studio = await startStudio(directory, port, false, env);
		await page.goto(job);
		await expect(page.getByText("@element_4 · video").first()).toBeVisible();
		await page.goto(`${origin}${path}`);
		await checkOfflinePlayback(page, await loadSavedVideo(page));
		expect(
			await (await ownerRequest(page).get(`${origin}${path}/media?download=1`)).body(),
		).toEqual(Buffer.from(bytes));
		expect(outside).toEqual([]);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(cacheHome, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
});

test("links keep their rules, and neither a shipped model nor Run again rebinds a tag", async ({
	page,
}) => {
	page.setDefaultTimeout(8_000);
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const provider = startProviderFixtures(async (_, path) => {
		if (path !== "/poyo/submit" && path !== `/poyo/status/${task}`) return null;
		const status = path === "/poyo/submit" ? "not_started" : "failed";
		return Response.json({ code: 200, data: { task_id: task, status } });
	});
	const studio = await startStudio(directory, "0", false, provider.env);
	try {
		const { origin } = studio.origin;
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		await page.goto(`${origin}/video`);
		const model = page.getByLabel("Video model and provider");
		const chooseKling = async () => {
			await model.selectOption("kling-3.0/standard");
			await page.getByRole("radio", { name: "First and last frame" }).check();
		};
		await chooseKling();
		const addVideo = page.getByRole("button", { name: "Add video subject" });
		await addVideo.press("Enter");
		const video = page.getByRole("textbox", { name: "@element_1 video link" });
		const review = page.getByRole("button", { name: "Review request" });
		await page
			.getByRole("textbox", { name: "Prompt", exact: true })
			.fill("@element_1在跑步, @element_1 waves");
		await expect(page.locator("#subjects-missing")).toHaveText("");
		// Frames nobody filled in yet hold Review without an error.
		const note = page.locator("#frames-error");
		const colour = (locator: Locator) => locator.evaluate((node) => getComputedStyle(node).color);
		const muted = await colour(page.locator("#subjects-help"));
		await expect(note).toHaveText("Subjects need public links for both frames.");
		expect(await colour(note)).toBe(muted);
		await video.fill(cast("walk.mp4"));
		await expect(review).toBeDisabled();
		await page
			.getByRole("textbox", { name: "Starting frame", exact: true })
			.fill("ftp://frames.example.com/start.png");
		await expect(note).toContainText("Replace any attached frame file.");
		expect(await colour(note)).not.toBe(muted);
		// Each wrong subject link says what to change.
		await video.fill(cast("walk.mp4").replace("https", "HTTPS"));
		await expect(video).toHaveAccessibleDescription(/starting with lowercase http:/);
		await video.fill(cast("x".repeat(8200)));
		await expect(video).toHaveAccessibleDescription(/Shorten each link to 8,192 characters/);
		await video.fill("");
		await page
			.getByRole("textbox", { name: "Starting frame", exact: true })
			.fill(frame("start").replace("https", "HTTPS"));
		await page.getByRole("textbox", { name: "Ending frame", exact: true }).fill(frame("end"));
		await expect(review).toHaveAttribute("aria-describedby", /element_1-error/);
		await video.fill(cast("walk.mp4"));
		await expect(page.locator("#frames-error")).toHaveText("");
		await review.press("Enter");
		await expect(page.getByRole("list", { name: "Subjects", exact: true })).toBeVisible();
		await expect(page.getByRole("list", { name: "Frames", exact: true })).toContainText(
			"Starting frame · frames.example.com",
		);
		// Left with a problem, the subject must not reach a model that has none.
		await video.fill("");
		await model.selectOption("h3-max");
		await expect(addVideo).toHaveCount(0);
		await expect(review).not.toHaveAttribute("aria-describedby", /element_/);
		await expect(review).toBeEnabled();
		// The prompt kept its tag, so the numbers go on.
		await chooseKling();
		await addVideo.press("Enter");
		const second = page.getByRole("textbox", { name: "@element_2 video link" });
		await expect(second).toBeFocused();
		await second.fill(cast("walk.mp4"));
		const field = page.getByRole("textbox", { name: "Prompt", exact: true });
		await field.fill("@element_2 waves");
		await page.getByRole("textbox", { name: "Starting frame", exact: true }).fill(frame("start"));
		await page.getByRole("textbox", { name: "Ending frame", exact: true }).fill(frame("end"));
		await review.press("Enter");
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeVisible();
		for (const box of await page.locator("#queue-terms").getByRole("checkbox").all())
			await box.press("Space");
		await queue.press("Enter");
		await viewQueuedJob(page);
		// Run again restores the prompt without its subjects. The old tag never names a new one.
		await page
			.getByRole("link", { name: "Run again", exact: true })
			.press("Enter", { timeout: 25_000 });
		await expect(field).toHaveValue("@element_2 waves");
		const missing = page.locator("#subjects-missing");
		await expect(missing).toContainText("@element_2: no subject has this tag.");
		for (const number of [3, 4]) {
			await addVideo.press("Enter");
			await expect(
				page.getByRole("textbox", { name: `@element_${number} video link` }),
			).toBeFocused();
		}
		await expect(missing).toContainText("@element_2: no subject has this tag.");
	} finally {
		await studio.stop();
		await provider.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
