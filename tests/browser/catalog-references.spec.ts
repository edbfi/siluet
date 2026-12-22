// Poyo.ai image and video references in the built app (G8b, G8e). H3 Max sits beside its
// shipped text-to-video. The journey reviews two public reference links that nothing opens, queues
// one request against offline provider fixtures, saves the one video automatically and reopens it
// offline after a restart.
import { rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { h3MaxShape } from "../fixtures/video/real-clips";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { checkOfflinePlayback, loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";

type Studio = Awaited<ReturnType<typeof startStudio>>;
const task = "poyo_references_video_1";
const resultUrl = "https://93.184.216.34/result/video?signature=references-private";
const referenceHost = "references.example.com";
const subject = `https://${referenceHost}/subject.png?X-Amz-Signature=subject-sentinel`;
const style = `https://${referenceHost}/style.jpg?X-Amz-Signature=style-sentinel`;
const secrets = [
	"X-Amz-Signature",
	"subject-sentinel",
	"style-sentinel",
	"subject.png",
	"style.jpg",
];

/** Offline Poyo.ai fixtures: one acknowledged submit, a finished task, then the clip itself. */
function poyoFixtures(bytes: Uint8Array<ArrayBuffer>, sent: unknown[]) {
	let offline = false;
	const fixture = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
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
	return {
		...fixture,
		goOffline() {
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

test("H3 Max guides a clip with two reference links at 768p 16:9: one POST, Save and offline reopen", async ({
	page,
}) => {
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
		await expect(page.getByRole("radio", { name: "Create video" })).toBeChecked();
		await page.getByRole("radio", { name: "Guide with reference images" }).check();
		await page
			.getByRole("textbox", { name: "Prompt", exact: true })
			.fill("Image 1 walks through the scene of Image 2 at dusk");
		const references = page.getByRole("group", { name: "Reference images" });
		// The order is promised, so each slot names its prompt token.
		const first = references.getByRole("textbox", {
			name: "Reference image 1 · prompt name Image 1",
		});
		await first.fill(style);
		// Add keeps focus on the list: on the new field.
		await references.getByRole("button", { name: "Add a reference image" }).press("Enter");
		const second = references.getByRole("textbox", {
			name: "Reference image 2 · prompt name Image 2",
		});
		await expect(second).toBeFocused();
		await second.fill(subject);
		// Moving the second link up keeps focus on its moved slot's Move up control's neighbour.
		await references.getByRole("button", { name: "Move up reference image 2" }).press("Enter");
		await expect(
			references.getByRole("button", { name: "Move down reference image 1" }),
		).toBeFocused();
		await expect(first).toHaveValue(subject);
		await expect(second).toHaveValue(style);
		// A third link added and removed leaves focus on the list.
		await references.getByRole("button", { name: "Add a reference image" }).press("Enter");
		await references.getByRole("button", { name: "Remove reference image 3" }).press("Enter");
		await expect(second).toBeFocused();
		await expect(references.getByRole("textbox")).toHaveCount(2);
		// Each link and the Review button name the link rule and the count line, which carries the
		// list's own error.
		const count = "Add 1 to 9 public image links or local files, in the order to send them.";
		const rule = "Public HTTP or HTTPS image URL. Siluet sends it to Poyo.ai exactly as entered";
		for (const field of [first, second]) {
			await expect(field).toHaveAccessibleDescription(new RegExp(rule));
			await expect(field).toHaveAccessibleDescription(new RegExp(count));
		}
		const reviewButton = page.getByRole("button", { name: "Review request" });
		await expect(reviewButton).toHaveAccessibleDescription(new RegExp(count));
		await expect(reviewButton).toHaveAccessibleDescription(
			new RegExp(`${rule}[^]*${rule}`.replaceAll(".", "\\.")),
		);

		// G15: references never set the shape. The ratio keeps the preselect, with no Match and no
		// link line for the references.
		await expect(page.getByRole("button", { name: /^Use / })).toHaveCount(0);
		await expect(page.getByText("Siluet does not open links")).toHaveCount(0);
		const tiers = page.getByRole("combobox", { name: "Resolution" });
		// G16: the row starts on its largest offered tier.
		await expect(tiers).toHaveValue("1080p");
		await expect(page.getByRole("radio", { name: "16:9" })).toBeChecked();
		await tiers.selectOption("768p");
		await expect(page.getByRole("radio", { name: "16:9" })).toBeChecked();

		const reviewResponse = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/video/review",
		);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const reviewText = await (await reviewResponse).text();
		for (const secret of secrets) expect(reviewText).not.toContain(secret);
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(
			review.getByRole("list", { name: "Reference images" }).getByRole("listitem"),
		).toHaveText([`Reference image 1 · ${referenceHost}`, `Reference image 2 · ${referenceHost}`]);
		await expect(review.getByText("768p · 16:9 · 2 reference images")).toBeVisible();
		await expect(review.getByText("Poyo.ai uses the references in this order.")).toBeVisible();
		await expect(
			review.getByText("H3 Max accepts reference images shaped 1:1, 4:3, 3:4, 16:9"),
		).toBeVisible();
		await expect(review.getByText(/^Total unknown\./)).toBeVisible();
		await expect(
			review.getByText("H3 Max bills reference tokens that Poyo.ai computes on its server"),
		).toBeVisible();
		await review
			.getByRole("checkbox", { name: "I accept the unknown price and Gallery Save limitations." })
			.check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await viewQueuedJob(page);
		const article = page.getByRole("article");
		await expect(
			article.getByText("Reference image 1 · Reference image 2", { exact: true }),
		).toBeVisible();
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		const jobsHtml = await page.content();
		for (const secret of secrets) expect(jobsHtml).not.toContain(secret);
		// The server's own output (its diagnostics) names no reference link either.
		for (const secret of secrets) expect(server.diagnostics()).not.toContain(secret);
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
		await checkOfflinePlayback(page, video);
		expect(
			await (await ownerRequest(page).get(`${origin + path}/media?download=1`)).body(),
		).toEqual(Buffer.from(bytes));
		// One POST with the references in their chosen order and an explicit ratio; nothing read a
		// reference host.
		expect(sent).toEqual([
			{
				model: "h3-max",
				input: {
					prompt: "Image 1 walks through the scene of Image 2 at dusk",
					aspect_ratio: "16:9",
					duration: 5,
					resolution: "768p",
					reference_image_urls: [subject, style],
					enable_safety_checker: false,
				},
			},
		]);
		expect(fixture.requests.filter((request) => request.path === "/poyo/submit")).toHaveLength(1);
		expect(browserReads.filter((url) => url.includes(referenceHost))).toEqual([]);
		expect(fixture.requests.some((request) => request.path.includes("subject.png"))).toBe(false);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("MAGI-2 sends three public references in order once and reopens its saved clip offline", async ({
	page,
}) => {
	await checkRepeatedReferences(page, "magi-2");
});

test("Muse Video 2 quotes ordered public images, sends repeats once and reopens offline", async ({
	page,
}) => {
	await checkRepeatedReferences(page, "muse-video-2");
});

test("PixVerse V7 checks prompt tags, quotes 60 seconds with audio and reopens offline", async ({
	page,
}) => {
	await checkRepeatedReferences(page, "pixverse-v7");
});

async function checkRepeatedReferences(
	page: Page,
	model: "magi-2" | "muse-video-2" | "pixverse-v7",
) {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const fixture = poyoFixtures(bytes, sent);
	const browserReads: string[] = [];
	const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
	const muse = model === "muse-video-2";
	const pixverse = model === "pixverse-v7";
	const tagged = muse || pixverse;
	const links = [subject, style, subject];
	const prompt = {
		"muse-video-2": "Move @Image2 through @Image1, then cut back to @Image3.",
		"pixverse-v7": "0.1s Move @image2 past @image1 then follow @image3 home.",
		"magi-2": "Move the subject through the garden in the second image.",
	}[model];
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
		if (tagged) await page.setViewportSize({ width: 320, height: 720 });
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption(model);
		await page.getByRole("radio", { name: "Guide with reference images" }).press("Space");
		const field = page.getByRole("textbox", { name: "Prompt", exact: true });
		if (pixverse) await expect(field).toHaveAccessibleDescription(/Enter a video prompt/);
		await field.fill(prompt);
		await expect(page.getByRole("radio", { name: "16:9" })).toBeChecked();
		await page.getByRole("radio", { name: "3:4" }).check();
		const references = page.getByRole("group", { name: "Reference images" });
		await expect(references.locator('input[type="file"]')).toHaveCount(0);
		for (const [i, link] of links.entries()) {
			if (i > 0)
				await references.getByRole("button", { name: "Add a reference image" }).press("Enter");
			const label = `Reference image ${i + 1}`;
			const name = tagged ? `${label} · prompt name ${muse ? "@Image" : "@image"}${i + 1}` : label;
			await references.getByRole("textbox", { name, exact: true }).fill(link);
		}
		const inspect = page.getByRole("button", { name: "Review request" });
		if (pixverse) {
			await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("1080p");
			const audio = page.getByRole("checkbox", { name: "Generate audio" });
			await expect(audio).not.toBeChecked();
			await audio.press("Space");
			await field.fill("Move @image2 past @image1 then follow @image3.");
			await expect(inspect).toBeDisabled();
			await expect(field).toHaveAccessibleDescription(/@image3 followed by a space/);
			await field.fill(prompt);
		}
		if (tagged) {
			await expect(references).toContainText("Add 1 to 10 public image links");
			if (muse) await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveCount(0);
			const duration = page.getByRole("combobox", { name: "Duration (seconds)" });
			await expect(duration).toHaveValue("5");
			await duration.selectOption(pixverse ? "60" : "30");
			await references.getByRole("button", { name: "Move up reference image 2" }).press("Enter");
			await expect(
				references.getByRole("button", { name: "Move down reference image 1" }),
			).toBeFocused();
			await expect(field).toHaveValue(prompt);
		}
		const reviewing = page.waitForResponse(`${origin}/video/review`);
		await inspect.press("Enter");
		const text = await (await reviewing).text();
		for (const secret of secrets) expect(text).not.toContain(secret);
		const review = page.getByRole("region", { name: "Review", exact: true });
		if (pixverse) {
			await expect(review.getByText("1080p · 3:4 · 3 reference images")).toBeVisible();
			await expect(review).toContainText("Estimated 1363.2 Poyo.ai credits");
			await expect(review).toContainText("@image1 to @image3, in this order.");
			await expect(review).toContainText("defaults to auto. Siluet sends the selected ratio (3:4)");
			await expect(review).toContainText(/64 MiB.*charged if Save fails/);
			for (const panel of [references, review]) {
				await expect(panel).toContainText("Follow each tag with a space.");
				await expect(panel).toContainText("20 MiB and 10,000 px per side");
				await expect(panel).toContainText("does not say whether it accepts repeats");
			}
		} else if (muse) {
			await expect(review.getByText("720p · 3:4 · 3 reference images")).toBeVisible();
			await expect(review).toContainText("Estimated 432 Poyo.ai credits");
			await expect(review).toContainText("MP4 files up to 30 seconds");
			await expect(review).toContainText("@Image1 to @Image3, in this order.");
			for (const panel of [references, review]) {
				await expect(panel).toContainText("Tags are case-sensitive.");
				await expect(panel).toContainText("JPEG, PNG or WebP up to 20 MB each.");
			}
		} else {
			await expect(review).toContainText(
				"Siluet hasn’t verified the price estimate for MAGI-2 videos made with reference images yet.",
			);
			await expect(review.getByText("1080p · 3:4 · 3 reference images")).toBeVisible();
			await expect(review.getByText("does not say whether order matters")).toBeVisible();
		}
		if (tagged) {
			await expect(review.getByRole("checkbox", { name: /unknown price/ })).toHaveCount(0);
			for (const panel of [references, review])
				await expect(panel).toContainText("Check the tags after moving or removing images.");
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
				320,
			);
		}
		await expect(
			review.getByRole("list", { name: "Reference images" }).getByRole("listitem"),
		).toHaveText(links.map((_, i) => `Reference image ${i + 1} · ${referenceHost}`));
		const d4 = review.getByRole("checkbox", { name: /no enable_safety_checker field/ });
		const terms = review.getByRole("checkbox", {
			name: tagged
				? "I accept the estimate and Gallery Save limitations."
				: "I accept the unknown price and Gallery Save limitations.",
		});
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(terms).not.toBeChecked();
		await expect(d4).not.toBeChecked();
		await terms.check();
		await expect(queue).toBeDisabled();
		await terms.uncheck();
		await d4.check();
		await expect(queue).toBeDisabled();
		await terms.check();
		await expect(queue).toBeEnabled();
		const queueUrl = `${origin}/video/queue`;
		const queuing = page.waitForResponse(queueUrl);
		await queue.press("Enter");
		const queued = await queuing;
		expect(queued.ok()).toBe(true);
		const receipt = queued.request().postDataBuffer();
		if (!receipt) throw new Error("Missing reference Queue request.");
		const { jobId } = await queued.json();
		await viewQueuedJob(page, jobId);
		const open = page.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 25_000 });
		const displayed = await page.content();
		for (const secret of secrets) {
			expect(displayed).not.toContain(secret);
			expect(server.diagnostics()).not.toContain(secret);
		}
		await open.press("Enter");
		const gallery = `${origin}/gallery/${jobId}`;
		await expect(page).toHaveURL(gallery);
		expect(sent).toEqual([
			{
				model,
				input: {
					prompt,
					aspect_ratio: "3:4",
					duration: { "muse-video-2": 30, "pixverse-v7": 60, "magi-2": 5 }[model],
					resolution: muse ? "720p" : "1080p",
					...(!muse && { generate_audio: true }),
					reference_image_urls: tagged ? [style, subject, subject] : links,
				},
			},
		]);
		expect([...new Set(fixture.requests.map(({ path }) => path))].sort()).toEqual([
			"/media/video",
			"/poyo/balance",
			`/poyo/status/${task}`,
			"/poyo/submit",
		]);
		fixture.goOffline();
		const count = fixture.requests.length;
		await server.stop();
		server = await startStudio(directory, port, false, env);
		const removed = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo" },
		});
		expect(removed.ok()).toBe(true);
		const replay = await ownerRequest(page).post(queueUrl, {
			headers: { origin, "content-type": "application/json" },
			data: receipt,
		});
		expect(replay.ok()).toBe(true);
		expect(await replay.json()).toEqual({ jobId });
		await page.goto(gallery);
		const video = await loadSavedVideo(page);
		await checkOfflinePlayback(page, video);
		expect(await (await ownerRequest(page).get(`${gallery}/media?download=1`)).body()).toEqual(
			Buffer.from(bytes),
		);
		expect(fixture.requests).toHaveLength(count);
		expect(browserReads.filter((url) => url.includes(referenceHost))).toEqual([]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
	}
}

test("Wan 2.7 reference-to-video with one link: one POST and a verified Save", async ({ page }) => {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const fixture = poyoFixtures(bytes, sent);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("wan2.7-reference-to-video");
		await page
			.getByRole("textbox", { name: "Prompt", exact: true })
			.fill("A product reveal with the reference object on a turntable");
		const references = page.getByRole("group", { name: "Reference images" });
		// No source promises Wan 2.7's order or names its references: no prompt token per slot.
		await references.getByRole("textbox", { name: "Reference image 1" }).fill(subject);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(
			review.getByRole("list", { name: "Reference images" }).getByRole("listitem"),
		).toHaveText([`Reference image 1 · ${referenceHost}`]);
		await expect(
			review.getByText(
				"Siluet sends the references in this order. Poyo.ai does not say whether order matters for this model.",
			),
		).toBeVisible();
		await review.getByRole("checkbox", { name: /^I accept the / }).check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await viewQueuedJob(page);
		const article = page.getByRole("article");
		await expect(article.getByText("Reference image 1", { exact: true })).toBeVisible();
		await expect(article.getByRole("link", { name: "Open saved video" })).toBeVisible({
			timeout: 25_000,
		});
		expect(sent).toHaveLength(1);
		const input = (sent[0] as { input: Record<string, unknown> }).input;
		expect(input).toMatchObject({
			reference_image_urls: [subject],
			resolution: "1080p",
			enable_safety_checker: false,
		});
		expect(input.image_urls).toBeUndefined();
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("Wan 3.0 reference-to-video with one link at 1080p 16:9 on Alibaba Cloud's ratio: a known quote, one POST and a verified Save", async ({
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
		const { origin } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("wan3.0-reference-to-video");
		await page
			.getByRole("textbox", { name: "Prompt", exact: true })
			.fill("Image1 walks through a sunlit greenhouse");
		await page
			.getByRole("group", { name: "Reference images" })
			.getByRole("textbox", { name: "Reference image 1" })
			.fill(subject);
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("1080p");
		await expect(page.getByRole("radio", { name: "16:9" })).toBeChecked();
		await expect(page.getByRole("radio", { name: "adaptive" })).toBeDisabled();
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(review.getByText("1080p · 16:9 · 1 reference image")).toBeVisible();
		await expect(
			review.getByText(
				"Siluet infers the fixed ratios for image references from the model maker's documentation.",
				{ exact: false },
			),
		).toBeVisible();
		// The bundled feed prices it: 5 s at 40 credits a second at 1080p, with no unknown-price consent.
		await expect(review.getByText("Estimated 200 Poyo.ai credits", { exact: false })).toBeVisible();
		await expect(review.getByRole("checkbox", { name: /unknown (price|cost)/ })).toHaveCount(0);
		for (const box of await review.getByRole("checkbox", { name: /^I accept the / }).all())
			await box.check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await viewQueuedJob(page);
		await expect(
			page.getByRole("article").getByRole("link", { name: "Open saved video" }),
		).toBeVisible({
			timeout: 25_000,
		});
		expect(sent).toEqual([
			{
				model: "wan3.0-reference-to-video",
				input: expect.objectContaining({
					prompt: "Image1 walks through a sunlit greenhouse",
					reference_image_urls: [subject],
					resolution: "1080p",
					aspect_ratio: "16:9",
					enable_safety_checker: false,
				}),
			},
		]);
		const input = (sent[0] as { input: Record<string, unknown> }).input;
		for (const field of [
			"reference_video_urls",
			"reference_audio_urls",
			"reference_file_urls",
			"reference_link_urls",
		])
			expect(input[field]).toBeUndefined();
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("Seedance 2.5 Flash reference-to-video after the D4 acknowledgement: no filtering field, Save", async ({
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
		const { origin } = server.origin;
		await signInWithPoyo(page, server);
		await page.goto(`${origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("seedance-2.5-flash");
		await page.getByRole("radio", { name: "Guide with reference images" }).check();
		await page
			.getByRole("textbox", { name: "Prompt", exact: true })
			.fill("@Image1 is a ginger cat walking through the bookstore in @Image2");
		const references = page.getByRole("group", { name: "Reference images" });
		await references
			.getByRole("textbox", { name: "Reference image 1 · prompt name @Image1" })
			.fill(subject);
		await references.getByRole("button", { name: "Add a reference image" }).press("Enter");
		await references
			.getByRole("textbox", { name: "Reference image 2 · prompt name @Image2" })
			.fill(style);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(review.getByRole("list", { name: "Reference images" })).toBeVisible();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await review.getByRole("checkbox", { name: /^I accept the / }).check();
		// The closed-absent row queues only with its own acknowledgement.
		await expect(queue).toBeDisabled();
		await review.getByRole("checkbox", { name: /no enable_safety_checker field/ }).check();
		await queue.press("Enter");
		await viewQueuedJob(page);
		const article = page.getByRole("article");
		await expect(article.getByRole("link", { name: "Open saved video" })).toBeVisible({
			timeout: 25_000,
		});
		expect(sent).toHaveLength(1);
		const input = (sent[0] as { input: Record<string, unknown> }).input;
		expect(input.reference_image_urls).toEqual([subject, style]);
		expect(input.enable_safety_checker).toBeUndefined();
		expect(input.image_urls).toBeUndefined();
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

for (const model of ["wan3.0-reference-to-video", "wan3.0-prime-reference-to-video"]) {
	test(`${model} guides one clip, requires fresh consent on role changes, saves and reopens offline`, async ({
		page,
	}) => {
		test.setTimeout(150_000);
		const directory = await createOwnerDirectory();
		const bytes = h3MaxShape();
		const sent: unknown[] = [];
		const fixture = poyoFixtures(bytes, sent);
		const source = `https://${referenceHost}/clip.mov?sig=video-private%2B1#start`;
		const prompt = "Use the camera movement in Video1 for a city sunrise.";
		const reads: string[] = [];
		let server: Studio | undefined;
		try {
			server = await startStudio(directory, "0", false, fixture.env);
			const { origin, port } = server.origin;
			await page.route("**/*", (route) => {
				const url = route.request().url();
				if (new URL(url).origin === origin) return route.continue();
				reads.push(url);
				return route.abort();
			});
			await signInWithPoyo(page, server);
			await page.goto(`${origin}/video`);
			await page.getByLabel("Video model and provider").selectOption(model);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			const role = page.getByLabel("Reference type");
			const review = page.getByRole("region", { name: "Review", exact: true });
			const request = page.getByRole("button", { name: "Review request" });
			const accept = review.getByRole("checkbox", { name: /I accept/ });
			await page.getByRole("textbox", { name: "Reference image 1" }).fill(source);
			await request.click();
			await expect(review).toContainText("Estimated");
			await accept.check();
			await role.selectOption("video");
			const input = page.getByRole("textbox", { name: "Reference video", exact: true });
			await expect(request).toHaveAccessibleDescription(
				/Queue sends the full video link to Poyo.ai/,
			);
			await expect(input).toHaveValue("");
			await input.fill(source);
			await request.click();
			await expect(review).toContainText("1080p · 16:9 · 1 reference video");
			await expect(review).toContainText("Total unknown");
			await expect(review).toContainText(
				model.includes("prime") ? "56 credits per billed second" : "40 credits per billed second",
			);
			await expect(review).toContainText("Poyo.ai may pass through a MOV");
			await expect(review).toContainText("extend", { ignoreCase: true });
			if (model.includes("prime"))
				await expect(review).toContainText("Prime was not tested individually.");
			await expect(review).not.toContainText("video-private");
			await expect(accept).not.toBeChecked();
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await expect(queue).toBeDisabled();
			await accept.check();
			await role.selectOption("image");
			await expect(queue).toHaveCount(0);
			const duration = page.getByRole("combobox", { name: "Duration (seconds)" });
			await duration.selectOption("30");
			await role.selectOption("video");
			await expect(input).toHaveValue(source);
			await expect(duration).toHaveValue("30");
			await expect(page.getByText("Choose 2–15 seconds for video guidance.")).toBeVisible();
			await duration.selectOption("5");
			await request.click();
			await expect(accept).not.toBeChecked();
			await accept.check();
			await queue.click();
			await viewQueuedJob(page);
			const article = page.getByRole("article");
			await expect(article).toContainText("Reference video");
			await expect(article).not.toContainText(referenceHost);
			const open = article.getByRole("link", { name: "Open saved video" });
			await expect(open).toBeVisible({ timeout: 25_000 });
			await open.click();
			await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
			const path = new URL(page.url()).pathname;
			expect(server.diagnostics()).not.toContain("video-private");
			await server.stop();
			server = await startStudio(directory, port, false, fixture.env);
			await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
				headers: { origin, accept: "text/html" },
				form: { provider: "poyo" },
			});
			await page.goto(origin + path);
			const video = await loadSavedVideo(page);
			await checkOfflinePlayback(page, video);
			expect(
				await (await ownerRequest(page).get(`${origin + path}/media?download=1`)).body(),
			).toEqual(Buffer.from(bytes));
			expect(sent).toEqual([
				{
					model,
					input: {
						prompt,
						resolution: "1080p",
						aspect_ratio: "16:9",
						duration: 5,
						audio: true,
						reference_video_urls: [source],
						enable_safety_checker: false,
					},
				},
			]);
			expect(reads.filter((url) => url.includes(referenceHost))).toEqual([]);
		} finally {
			await server?.stop();
			fixture.stop();
			await rm(directory, { recursive: true, force: true });
		}
	});
}

for (const { model, credits, clips, input } of [
	{
		model: "gemini-omni-1.1-flash",
		credits: "120",
		clips: 1,
		input: { aspect_ratio: "16:9", resolution: "1080p" },
	},
	{
		model: "gemini-omni-1.2-flash",
		credits: "196.64",
		clips: 3,
		input: { aspect_ratio: "16:9", duration: 8, resolution: "1080p" },
	},
])
	test(`${model} sends an image with ${clips} public clip${clips > 1 ? "s" : ""} once and saves the video`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const directory = await createOwnerDirectory();
		const bytes = h3MaxShape();
		const sent: unknown[] = [];
		const fixture = poyoFixtures(bytes, sent);
		const links = Array.from(
			{ length: clips },
			(_, i) => `https://${referenceHost}/${i + 1}.mp4?X-Amz-Signature=clip-sentinel`,
		);
		let server: Studio | undefined;
		try {
			const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
			server = await startStudio(directory, "0", false, env);
			const { origin } = server.origin;
			await signInWithPoyo(page, server);
			await page.goto(`${origin}/video`);
			await page.getByLabel("Video model and provider").selectOption(model);
			await page.getByRole("radio", { name: "Guide with reference images" }).check();
			const prompt = "Follow the motion of the clip in the style of the image";
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			const references = page.getByRole("group", { name: "Reference images and videos" });
			const duration = page.getByRole("combobox", { name: "Duration (seconds)" });
			await references.getByRole("textbox", { name: "Reference image 1" }).fill(subject);
			await expect(duration).toHaveValue("8");
			await duration.selectOption("6");
			const add = references.getByRole("button", { name: "Add a reference video" });
			for (const [i, link] of [...links].reverse().entries()) {
				await add.press("Enter");
				const field = references.getByRole("textbox", { name: `Reference video ${i + 1}` });
				await expect(field).toBeFocused();
				await field.fill(link);
			}
			await expect(add).toHaveCount(0);
			// Poyo.ai ignores the duration beside a clip on 1.1, so the choice leaves and returns.
			await expect(duration).toHaveCount("duration" in input ? 1 : 0);
			const remove = (label: string) =>
				references.getByRole("button", { name: `Remove reference ${label}`, exact: true });
			// The only clip can go even when no image is left. One empty image slot replaces it.
			if (clips === 1) await remove("image 1").press("Enter");
			await remove(`video ${clips}`).press("Enter");
			const first = references.getByRole("textbox", { name: "Reference image 1" });
			if (clips === 1) {
				await expect(first).toBeFocused();
				await expect(first).toHaveValue("");
				await expect(remove("image 1")).toBeDisabled();
				await first.fill(subject);
			}
			await expect(duration).toHaveValue("6");
			await duration.selectOption("8");
			await add.press("Enter");
			const last = references.getByRole("textbox", { name: `Reference video ${clips}` });
			await last.fill("ftp://clips.example.com/private.mp4");
			await expect(last).toHaveAccessibleDescription(/Enter a public HTTP or HTTPS video URL/);
			await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
			await last.fill(links[0]);
			if (clips === 3) {
				await references.getByRole("button", { name: "Move up reference video 3" }).press("Enter");
				await references.getByRole("button", { name: "Move up reference video 2" }).press("Enter");
				await references.getByRole("button", { name: "Move up reference video 3" }).press("Enter");
			}
			const reviewing = page.waitForResponse(`${origin}/video/review`);
			await page.getByRole("button", { name: "Review request" }).press("Enter");
			expect(await (await reviewing).text()).not.toMatch(/X-Amz-Signature|clip-sentinel/);
			const review = page.getByRole("region", { name: "Review", exact: true });
			await expect(
				review.getByRole("list", { name: "Reference images and videos" }).getByRole("listitem"),
			).toHaveText([
				`Reference image 1 · ${referenceHost}`,
				...links.map((_, i) => `Reference video ${i + 1} · ${referenceHost}`),
			]);
			await expect(review).toContainText(`Estimated ${credits} Poyo.ai credits`);
			await expect(review).toContainText("Public list rates can differ from the charge");
			await review.getByRole("checkbox").first().check();
			for (const box of await review.getByRole("checkbox").all()) await box.check();
			await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
			await viewQueuedJob(page);
			const article = page.getByRole("article");
			await expect(article).toContainText("Reference image 1 · Reference video 1");
			await expect(article.getByRole("link", { name: "Open saved video" })).toBeVisible({
				timeout: 40_000,
			});
			expect(await page.content()).not.toMatch(/X-Amz-Signature|clip-sentinel/);
			expect(sent).toEqual([
				{
					model,
					input: {
						prompt,
						...input,
						reference_image_urls: [subject],
						reference_video_urls: links,
					},
				},
			]);
		} finally {
			await server?.stop();
			fixture.stop();
			await rm(directory, { recursive: true, force: true });
		}
	});
