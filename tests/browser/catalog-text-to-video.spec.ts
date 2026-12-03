// Derived Poyo.ai text-to-video rows in the built app (G7): each journey queues one reviewed request
// against offline provider fixtures, saves the one video automatically and reopens it offline. Each
// studio reads the bundled prices reconfirmed now, so Review shows the bundled estimate.
import { rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { h3MaxShape } from "../fixtures/video/real-clips";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { seekThenPlay } from "./saved-video-playback";
import { test } from "./studio-test";

type Studio = Awaited<ReturnType<typeof startStudio>>;
const task = "poyo_derived_video_1";
const resultUrl = "https://93.184.216.34/result/video?signature=derived-private";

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

/** The fixtures' environment with a cache home holding the bundled prices, reconfirmed now. */
async function pricedEnv(env: Record<string, string>) {
	return { ...env, XDG_CACHE_HOME: await bundledPricingHome() };
}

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

/** Review, accept, Queue, then wait for the automatic Save and reopen the clip with Poyo.ai removed. */
async function queueSaveAndReopen(
	page: Page,
	studio: { server: Studio; directory: string; env: Record<string, string>; bytes: Uint8Array },
	acknowledge: boolean,
) {
	const review = page.getByRole("region", { name: "Review", exact: true });
	await page.getByRole("button", { name: "Review request" }).press("Enter");
	await expect(review.getByText(/Estimated [\d.,]+ Poyo\.ai credits/).first()).toBeVisible();
	await expect(review.getByText(/^Total unknown\./)).toHaveCount(0);
	if (acknowledge)
		await review.getByRole("checkbox", { name: /has no enable_safety_checker field/ }).check();
	await review
		.getByRole("checkbox", { name: "I accept the estimate and Gallery Save limitations." })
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
	const { origin, port } = studio.server.origin;
	await studio.server.stop();
	const restarted = await startStudio(studio.directory, port, false, studio.env);
	await ownerRequest(page).post(`${origin}/settings/providers?/remove`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "poyo" },
	});
	await page.goto(origin + path);
	const video = page.getByLabel("Saved video playback");
	await expect(video).toBeVisible();
	await seekThenPlay(page, video);
	expect(await (await ownerRequest(page).get(`${origin + path}/media?download=1`)).body()).toEqual(
		Buffer.from(studio.bytes),
	);
	return restarted;
}

test("Wan 3.0 queues one reviewed request with audio and a seed, saves the video and reopens it offline", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const fixture = poyoFixtures(bytes, sent);
	const env = await pricedEnv(fixture.env);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("wan3.0-text-to-video");
		await expect(
			page.getByRole("heading", { name: "wan3.0-text-to-video · Poyo.ai" }),
		).toBeVisible();
		await page.getByRole("textbox", { name: "Prompt" }).fill("A paper boat drifts down a gutter");
		// The held adaptive ratio is never selected; 16:9 is sent explicitly.
		await expect(page.getByRole("radio", { name: "adaptive" })).toBeDisabled();
		await expect(page.getByRole("radio", { name: "16:9" })).toBeChecked();
		await page.getByRole("checkbox", { name: "Audio" }).uncheck();
		await page.getByRole("textbox", { name: "Seed (optional)" }).fill("42");
		server = await queueSaveAndReopen(page, { server, directory, env, bytes }, false);
		expect(sent).toEqual([
			{
				model: "wan3.0-text-to-video",
				input: {
					prompt: "A paper boat drifts down a gutter",
					aspect_ratio: "16:9",
					audio: false,
					duration: 5,
					// The largest tier (G16).
					resolution: "1080p",
					seed: 42,
					enable_safety_checker: false,
				},
			},
		]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
	}
});

test("Wan 2.5 queues an explicit 1280×720 frame with a negative prompt, saves the video and reopens it offline", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const fixture = poyoFixtures(bytes, sent);
	const env = await pricedEnv(fixture.env);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("wan2.5-text-to-video");
		await page
			.getByRole("textbox", { name: "Prompt", exact: true })
			.fill("Lanterns float over a dark lake");
		// Explicit W*H values read as frames.
		await page.getByRole("radio", { name: "1280×720 frame" }).check();
		await page.getByRole("textbox", { name: "Negative prompt (optional)" }).fill("blurry");
		server = await queueSaveAndReopen(page, { server, directory, env, bytes }, false);
		expect(sent).toEqual([
			{
				model: "wan2.5-text-to-video",
				input: {
					prompt: "Lanterns float over a dark lake",
					aspect_ratio: "1280*720",
					duration: 5,
					negative_prompt: "blurry",
					enable_safety_checker: false,
				},
			},
		]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
	}
});

test("LTX 2.5 Fast queues 1080p 16:9 at 25 fps for 10 s after the acknowledgement, saves the video and reopens it offline", async ({
	page,
}) => {
	test.setTimeout(120_000);
	const directory = await createOwnerDirectory();
	const bytes = h3MaxShape();
	const sent: unknown[] = [];
	const fixture = poyoFixtures(bytes, sent);
	const env = await pricedEnv(fixture.env);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video`);
		await page.getByLabel("Video model and provider").selectOption("ltx-2.5-fast");
		await page
			.getByRole("textbox", { name: "Prompt", exact: true })
			.fill("A tram crosses a bridge");
		// 1440p and 4k are held over the frame caps, so they are never offered.
		const resolution = page.getByRole("combobox", { name: "Resolution" });
		await expect(resolution.locator('option[value="4k"]')).toBeDisabled();
		await page.getByRole("radio", { name: "16:9" }).check();
		await resolution.selectOption("1080p");
		await page.getByRole("combobox", { name: "Fps" }).selectOption("25");
		await page.getByRole("combobox", { name: "Duration (seconds)" }).selectOption("10");
		await page.getByRole("combobox", { name: "Camera motion" }).selectOption("static");
		await page.getByRole("checkbox", { name: "Generate audio" }).uncheck();
		const review = page.getByRole("region", { name: "Review", exact: true });
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(
			review.getByText(
				"Siluet read this from Poyo.ai's catalog. This model's API page was not reviewed.",
			),
		).toBeVisible();
		server = await queueSaveAndReopen(page, { server, directory, env, bytes }, true);
		expect(sent).toEqual([
			{
				model: "ltx-2.5-fast",
				input: {
					prompt: "A tram crosses a bridge",
					aspect_ratio: "16:9",
					camera_motion: "static",
					duration: 10,
					fps: 25,
					generate_audio: false,
					resolution: "1080p",
				},
			},
		]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
	}
});

/** A signed-in Video Studio with Poyo.ai connected and no provider fixture answering, for composer checks. */
async function withVideoStudio(page: Page, journey: (origin: string) => Promise<void>) {
	const directory = await createOwnerDirectory();
	const fixture = poyoFixtures(h3MaxShape(), []);
	const env = await pricedEnv(fixture.env);
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		await signInWithPoyo(page, server);
		await page.goto(`${server.origin.origin}/video`);
		await journey(server.origin.origin);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
	}
}

test("happy-horse's prompt help shows 2,500 characters once the prompt has a Han character", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withVideoStudio(page, async () => {
		await page.getByLabel("Video model and provider").selectOption("happy-horse");
		const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
		const help = page.locator("#prompt-help");
		await prompt.fill("a");
		await expect(help).toHaveText("1 of 5,000 characters");
		await prompt.fill("猫");
		await expect(help).toHaveText("1 of 2,500 characters");
		await prompt.fill("猫".repeat(2501));
		await expect(help).toHaveText("Shorten the prompt to 2,500 characters.");
		await expect(prompt).toHaveAttribute("aria-invalid", "true");
		await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
	});
});

test("leaving a reviewed derived row for the released model clears its Review", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withVideoStudio(page, async () => {
		const picker = page.getByLabel("Video model and provider");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await picker.selectOption("wan3.0-text-to-video");
		await page
			.getByRole("textbox", { name: "Prompt", exact: true })
			.fill("A paper boat drifts down a gutter");
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		await expect(review.getByText(/Estimated [\d.,]+ Poyo\.ai credits/).first()).toBeVisible();
		await expect(review.getByText("wan3.0-text-to-video", { exact: false }).first()).toBeVisible();
		// Back to the model the page started on: the derived Review, preview and token are gone, even
		// when only a change event reaches the picker (the form's input handler never runs).
		await picker.evaluate((select: HTMLSelectElement) => {
			select.value = "seedance-2-5";
			select.dispatchEvent(new Event("change", { bubbles: true }));
		});
		await expect(
			review.getByText("Review the prompt and settings before queuing one request."),
		).toBeVisible();
		await expect(review.getByRole("button", { name: "Queue 1 request" })).toHaveCount(0);
		await expect(review.getByText("Outgoing request")).toHaveCount(0);
	});
});

test("an empty Seedance frame never blocks a derived text-to-video Review", async ({ page }) => {
	test.setTimeout(60_000);
	await withVideoStudio(page, async () => {
		const reviewButton = page.getByRole("button", { name: "Review request" });
		const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
		await page.getByRole("radio", { name: "Animate a still" }).check();
		await prompt.fill("A lighthouse at dusk");
		// The starting frame is empty, so the frame mode cannot be reviewed.
		await expect(reviewButton).toBeDisabled();
		await page.getByLabel("Video model and provider").selectOption("wan3.0-text-to-video");
		await expect(reviewButton).toBeEnabled();
		await expect(reviewButton).toHaveAttribute("aria-describedby", "prompt-help");
		await reviewButton.press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(review.getByText(/Estimated [\d.,]+ Poyo\.ai credits/).first()).toBeVisible();
	});
});

test("a Seedance row's three-character prompt minimum shows in the prompt help", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withVideoStudio(page, async () => {
		await page.getByLabel("Video model and provider").selectOption("seedance-2");
		const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
		await prompt.fill("ab");
		await expect(page.locator("#prompt-help")).toHaveText(
			"Use at least 3 characters for this model.",
		);
		await expect(prompt).toHaveAttribute("aria-invalid", "true");
		await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
		await prompt.fill("abc");
		await expect(page.locator("#prompt-help")).toHaveText(/^3 of [\d,]+ /);
		await expect(prompt).toHaveAttribute("aria-invalid", "false");
	});
});

test("a frame reset's announcement leaves with the row it belongs to", async ({ page }) => {
	test.setTimeout(60_000);
	await withVideoStudio(page, async () => {
		const picker = page.getByLabel("Video model and provider");
		await picker.selectOption("h3-max-turbo");
		// The row opens at 1080p (G16), where 21:9 is held, so 21:9 is chosen at 768p first.
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("768p");
		await page.getByRole("radio", { name: "21:9" }).check();
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("1080p");
		const announcement = page.getByText(/^Aspect ratio changed from 21:9 to /);
		await expect(announcement).toBeVisible();
		await picker.selectOption("wan3.0-text-to-video");
		await expect(
			page.getByRole("heading", { name: "wan3.0-text-to-video · Poyo.ai" }),
		).toBeVisible();
		await expect(announcement).toHaveCount(0);
		// Returning to the row starts silent: the old reset does not come back with it.
		await picker.selectOption("h3-max-turbo");
		await expect(page.getByRole("heading", { name: "h3-max-turbo · Poyo.ai" })).toBeVisible();
		await expect(announcement).toHaveCount(0);
	});
});

test("H3 Max announces the ratio a resolution change moves, as the derived rows do", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withVideoStudio(page, async () => {
		const picker = page.getByLabel("Video model and provider");
		await picker.selectOption("h3-max");
		await expect(page.getByRole("heading", { name: "H3 Max · Poyo.ai" })).toBeVisible();
		// H3 Max opens at 1080p (G16), where 21:9 is held, so 21:9 is chosen at 768p first.
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("768p");
		await page.getByRole("radio", { name: "21:9" }).check();
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("1080p");
		await expect(page.getByRole("radio", { name: "16:9" })).toBeChecked();
		const announcement = page.getByRole("status").filter({
			hasText: /^Aspect ratio changed from 21:9 to 16:9, which this model offers with 1080p\.$/,
		});
		await expect(announcement).toBeVisible();
		// A later choice that moves nothing replaces it, and another model leaves it behind.
		await page.getByRole("radio", { name: "1:1" }).check();
		await expect(announcement).toHaveCount(0);
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("768p");
		await page.getByRole("radio", { name: "21:9" }).check();
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("1080p");
		await expect(announcement).toBeVisible();
		await picker.selectOption("wan3.0-text-to-video");
		await expect(
			page.getByRole("heading", { name: "wan3.0-text-to-video · Poyo.ai" }),
		).toBeVisible();
		await expect(announcement).toHaveCount(0);
		await picker.selectOption("h3-max");
		await expect(page.getByRole("heading", { name: "H3 Max · Poyo.ai" })).toBeVisible();
		await expect(announcement).toHaveCount(0);
	});
});
