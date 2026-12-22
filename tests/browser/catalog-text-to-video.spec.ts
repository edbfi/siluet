// Derived Poyo.ai text-to-video rows in the built app (G7): each journey queues one reviewed request
// against offline provider fixtures, saves the one video automatically and reopens it offline. Each
// studio reads the bundled prices reconfirmed now, so Review shows the bundled estimate.
import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { imageJobStore } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import { videoQueueRowFor as serverVideoRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import { videoQueueRowFor } from "../../src/lib/shared/media-catalog/video-queue";
import { createDerivedVideoDraft } from "../../src/lib/shared/video-studio/derived-video";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { poyoVideoProvider, task } from "../fixtures/poyo-video";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { h3MaxShape } from "../fixtures/video/real-clips";
import { seedanceFixture, seedanceFixtures } from "../fixtures/video/seedance-2-frames";
import { qualifiedSeedance2FixtureRow } from "../fixtures/video/seedance-2-queue";
import { startStudio } from "./built-studio";
import { checkVideoDownload } from "./gallery-video-download";
import { claimOwner, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import {
	checkOfflinePlayback,
	checkViewerFit,
	framesShown,
	loadSavedVideo,
	noteShown,
	playsH264,
	startPlayback,
	watchNote,
} from "./saved-video-playback";
import {
	offersSeedanceQualificationFrame,
	seedanceQualificationKey,
	seedanceQualificationRatios,
} from "./seedance-qualification";
import { test } from "./studio-test";
import { expectVideoOutput } from "./video-output";

type Studio = Awaited<ReturnType<typeof startStudio>>;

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

/** The fixtures' environment with a cache home holding the bundled prices, reconfirmed now. */
async function pricedEnv(env: Record<string, string>) {
	return { ...env, XDG_CACHE_HOME: await bundledPricingHome() };
}

function poyoFixtures(bytes: Uint8Array<ArrayBuffer>, sent: unknown[]) {
	return startProviderFixtures(poyoVideoProvider(bytes, sent));
}

/** Review, accept, Queue, then wait for the automatic Save and reopen the clip with Poyo.ai removed. */
async function queueSaveAndReopen(
	page: Page,
	studio: { server: Studio; directory: string; env: Record<string, string>; bytes: Uint8Array },
	acknowledge: boolean,
	selected: string,
) {
	const review = page.getByRole("region", { name: "Review", exact: true });
	await page.getByRole("button", { name: "Review request" }).press("Enter");
	await expect(review.getByText(/Estimated [\d.,]+ Poyo\.ai credits/).first()).toBeVisible();
	await expect(review.getByText(/^Total unknown\./)).toHaveCount(0);
	await expectVideoOutput(review, selected);
	if (acknowledge)
		await review
			.getByRole("checkbox", { name: /(?:has|have) no enable_safety_checker field/ })
			.check();
	await review
		.getByRole("checkbox", { name: "I accept the estimate and Gallery Save limitations." })
		.check();
	await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
	await viewQueuedJob(page);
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
	await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
		headers: { origin, accept: "text/html" },
		form: { provider: "poyo" },
	});
	await page.goto(origin + path);
	const video = await loadSavedVideo(page);
	await expect(video).toBeVisible();
	await checkOfflinePlayback(page, video);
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
		server = await queueSaveAndReopen(
			page,
			{ server, directory, env, bytes },
			false,
			"1080p · 16:9",
		);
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
		server = await queueSaveAndReopen(
			page,
			{ server, directory, env, bytes },
			false,
			"1280 × 720 px",
		);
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

test("Wan 2.6 queues its largest tier on Alibaba Cloud's documented frames at the bundled 240 credits, saves the video and reopens it offline", async ({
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
		await page.getByLabel("Video model and provider").selectOption("wan2.6-text-to-video");
		await expect(
			page.getByRole("heading", { name: "wan2.6-text-to-video · Poyo.ai" }),
		).toBeVisible();
		await page
			.getByRole("textbox", { name: "Prompt", exact: true })
			.fill("A fox naps under a paper lantern");
		// Both tiers fit Gallery's frame limits, and the row starts on the larger (G16).
		const resolution = page.getByRole("combobox", { name: "Resolution" });
		await expect(resolution).toHaveValue("1080p");
		await expect(resolution.locator('option[value="720p"]')).toBeEnabled();
		await page.getByRole("combobox", { name: "Duration (seconds)" }).selectOption("10");
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		// 1080p for 10 s in the rate bundled with the vendor bound.
		await expect(
			page
				.getByRole("region", { name: "Review", exact: true })
				.getByText(/Estimated 240 Poyo\.ai credits/),
		).toBeVisible();
		server = await queueSaveAndReopen(page, { server, directory, env, bytes }, false, "1080p");
		expect(sent).toEqual([
			{
				model: "wan2.6-text-to-video",
				input: {
					prompt: "A fox naps under a paper lantern",
					duration: 10,
					multi_shots: false,
					resolution: "1080p",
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
		// Since 31c3c39 Poyo.ai's API schema closes the input too, so the acknowledgement names both
		// schemas and the catalog-only note is gone.
		await expect(
			review.getByText(
				/Poyo\.ai's catalog and API schemas for this model have no enable_safety_checker field/,
			),
		).toBeVisible();
		await expect(review.getByText("This model's API page was not reviewed.")).toHaveCount(0);
		server = await queueSaveAndReopen(
			page,
			{ server, directory, env, bytes },
			true,
			"1080p · 16:9",
		);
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

/** A signed-in Video Studio with offline Poyo.ai responses and current bundled rates. */
async function withVideoStudio(
	page: Page,
	journey: (origin: string) => Promise<void>,
	provider = poyoVideoProvider(h3MaxShape(), []),
) {
	const directory = await createOwnerDirectory();
	const fixture = startProviderFixtures(provider);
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

test("Kling 4.5 Preview Run again restores 52,000 characters and 45 seconds and clears consent", async ({
	page,
}) => {
	test.setTimeout(90_000);
	const sent: unknown[] = [];
	const model = "kling-4.5-preview";
	const prompt = "𠮷".repeat(52_000); // 208,000 UTF-8 bytes in the separate prompt store.
	await withVideoStudio(
		page,
		async () => {
			const picker = page.getByLabel("Video model and provider");
			await picker.selectOption(model);
			const duration = page.getByRole("combobox", { name: "Duration (seconds)" });
			const resolution = page.getByRole("combobox", { name: "Resolution" });
			const wide = page.getByRole("radio", { name: "21:9" });
			const portrait = page.getByRole("radio", { name: "3:4" });
			await expect(duration).toHaveValue("10");
			await expect(resolution).toHaveValue("1080p");
			await expect(page.getByRole("radio", { name: "16:9" })).toBeChecked();
			await expect(page.getByRole("checkbox", { name: /audio/i })).toHaveCount(0);
			await resolution.selectOption({ label: "480p Draft" });
			await wide.press("Space");
			await expect(wide).toBeChecked();
			await resolution.selectOption("1080p");
			await expect(wide).not.toBeChecked();
			await portrait.press("Space");
			await duration.selectOption("45");

			const editor = page.getByRole("textbox", { name: "Prompt", exact: true });
			const inspect = page.getByRole("button", { name: "Review request" });
			await editor.fill(`${prompt}x`);
			await expect(editor).toHaveAccessibleDescription(/Shorten the prompt to 52,000 characters/);
			await expect(inspect).toBeDisabled();
			await editor.fill(prompt);
			await inspect.press("Enter");
			const review = page.getByRole("region", { name: "Review", exact: true });
			await expect(review).toContainText("Estimated 1593 Poyo.ai credits");
			await expect(review).toContainText("16,000 tokens is unverified");
			await expect(review).toContainText("charged if it exceeds 64 MiB or Save fails");
			await expect(review).toContainText("upgrading a draft are separate charges");
			const terms = review.getByRole("checkbox", { name: /I accept the estimate/ });
			const filtering = review.getByRole("checkbox", { name: /no enable_safety_checker field/ });
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await filtering.press("Space");
			await expect(queue).toBeDisabled();
			await terms.press("Space");
			await queue.press("Enter");
			await viewQueuedJob(page);
			await page.getByRole("link", { name: "Run again", exact: true }).press("Enter");
			await expect(picker).toHaveValue(model);
			await expect(editor).toHaveValue(prompt);
			await expect(duration).toHaveValue("45");
			await expect(resolution).toHaveValue("1080p");
			await expect(portrait).toBeChecked();
			await expect(queue).toHaveCount(0);
			await inspect.press("Enter");
			await expect(terms).not.toBeChecked();
			await expect(filtering).not.toBeChecked();
			await expect(queue).toBeDisabled();
			expect(sent).toEqual([
				{ model, input: { prompt, resolution: "1080p", aspect_ratio: "3:4", duration: 45 } },
			]);
		},
		async (request, path) => {
			if (path !== "/poyo/submit") return null;
			sent.push(await request.json());
			return Response.json({ code: 400, error: { type: "validation_error" } }, { status: 400 });
		},
	);
});

for (const model of ["seedance-2-fast", "seedance-2-mini"])
	test(`${model} text starts at 1:1, offers Auto and restores either choice`, async ({ page }) => {
		test.setTimeout(90_000);
		const sent: unknown[] = [];
		const prompt = "A paper boat drifts down a gutter";
		await withVideoStudio(
			page,
			async () => {
				const picker = page.getByLabel("Video model and provider");
				const resolution = page.getByRole("combobox", { name: "Resolution" });
				const editor = page.getByRole("textbox", { name: "Prompt", exact: true });
				const review = page.getByRole("region", { name: "Review", exact: true });
				const ratio = (name: string) => page.getByRole("radio", { name, exact: true });
				const video = page.url();
				for (const choice of ["1:1", "auto"]) {
					// A new draft starts square even after a job that used Auto.
					await page.goto(video);
					await picker.selectOption(model);
					await expect(resolution).toHaveValue("720p");
					await expect(ratio("1:1")).toBeChecked();
					await ratio(choice).check();
					await editor.fill(prompt);
					await page.getByRole("button", { name: "Review request" }).press("Enter");
					const note = "Poyo.ai does not say how Auto picks the aspect ratio.";
					if (choice === "auto") await expect(review).toContainText(note);
					await review.getByRole("checkbox", { name: /I accept the estimate/ }).check();
					await expect(review.getByText(note)).toHaveCount(choice === "auto" ? 1 : 0);
					await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
					await viewQueuedJob(page);
					await page.getByRole("link", { name: "Run again", exact: true }).first().press("Enter");
					await expect(editor).toHaveValue(prompt);
					await expect(resolution).toHaveValue("720p");
					await expect(ratio(choice)).toBeChecked();
				}
				await page.goto(video);
				await picker.selectOption(model);
				await expect(ratio("1:1")).toBeChecked();
				expect(sent).toEqual(
					["1:1", "auto"].map((aspect_ratio) => ({
						model,
						input: {
							prompt,
							aspect_ratio,
							duration: 4,
							generate_audio: false,
							resolution: "720p",
							enable_safety_checker: false,
						},
					})),
				);
			},
			async (request, path) => {
				if (path !== "/poyo/submit") return null;
				sent.push(await request.json());
				return Response.json({ code: 400, error: { type: "validation_error" } }, { status: 400 });
			},
		);
	});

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

test("the built composer offers G14c 1080p text settings and discloses the FLUX 3 Save limit", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withVideoStudio(page, async () => {
		const picker = page.getByLabel("Video model and provider");
		const resolution = page.getByRole("combobox", { name: "Resolution" });
		const ratio = (value: string) => page.getByRole("radio", { name: value, exact: true });

		await picker.selectOption("seedance-2");
		await expect(resolution).toHaveValue("1080p");
		await expect(ratio("1:1")).toBeChecked();
		await ratio("21:9").check();
		await expect(resolution).toHaveValue("1080p");

		await picker.selectOption("flux-3/text-to-video");
		await expect(resolution).toHaveValue("1080p");
		await expect(ratio("21:9")).toBeChecked();
		for (const value of ["21:9", "2:1", "16:9", "9:16"]) await expect(ratio(value)).toBeEnabled();
		await expect(page.getByLabel("Duration (seconds)", { exact: true })).toHaveValue("5");
		await expect(page.getByRole("checkbox", { name: "Sound" })).toBeChecked();
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A lighthouse at dusk");
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(review.getByText(/expected 2,176 × 928 frame/)).toContainText(
			"8-bit SDR AVC in MP4 with optional AAC-LC audio, up to 64 MiB",
		);
	});
});

test("frame resets are announced only while the affected ratio and model are active", async ({
	page,
}) => {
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

		// A ratio still offered at the new tier stays selected without an announcement.
		await picker.selectOption("h3-max");
		await expect(page.getByRole("heading", { name: "H3 Max · Poyo.ai" })).toBeVisible();
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("768p");
		await page.getByRole("radio", { name: "4:3" }).check();
		await page.getByRole("combobox", { name: "Resolution" }).selectOption("1080p");
		await expect(page.getByRole("radio", { name: "4:3" })).toBeChecked();
		await expect(page.getByText(/^Aspect ratio changed from/)).toHaveCount(0);
	});
});

const seedanceMode = process.env.SILUET_SEEDANCE_QUALIFICATION;
for (const ratio of seedanceQualificationRatios) {
	if (seedanceMode === "held" || seedanceMode === "fixture") {
		test(`Seedance held 1080p ${ratio} refuses Review and Queue`, async ({ page }) => {
			test.setTimeout(60_000);
			const key = seedanceQualificationKey;
			const composer = videoQueueRowFor(key);
			expect(offersSeedanceQualificationFrame(composer, ratio)).toBe(false);
			const directory = await createOwnerDirectory();
			const sent: unknown[] = [];
			const fixture = poyoFixtures(new Uint8Array(), sent);
			let server: Studio | undefined;
			try {
				server = await startStudio(directory, "0", false, fixture.env);
				await signInWithPoyo(page, server);
				const { origin } = server.origin;
				await page.goto(`${origin}/video?model=seedance-2`);
				if (composer) {
					await page.getByLabel("Video model and provider").selectOption(key.model);
					await expect(page.getByRole("heading", { name: "seedance-2 · Poyo.ai" })).toBeVisible();
					const textMode = page.getByRole("radio", { name: "Text to video", exact: true });
					if (await textMode.count()) await textMode.check();
					else await expect(page.getByText("Text to video", { exact: true })).toBeVisible();

					const hasOption = (wire: string, value: string) =>
						composer.fields.some((field) => field.wire === wire && field.values?.includes(value));
					const tierOption = page.getByRole("option", { name: "1080p", exact: true });
					if (hasOption("resolution", "1080p")) {
						await expect(tierOption).toBeEnabled();
						await page.getByRole("combobox", { name: "Resolution" }).selectOption("1080p");
						const aspect = page.getByRole("radio", { name: ratio, exact: true });
						if (hasOption("aspect_ratio", ratio)) await expect(aspect).toBeDisabled();
						else await expect(aspect).toHaveCount(0);
					} else await expect(tierOption).toHaveCount(0);
				}

				const prompt = "A lighthouse shines above the waves";
				const defaults = composer
					? createDerivedVideoDraft(composer, prompt).options
					: {
							duration: 4,
							generate_audio: false,
						};
				const request = {
					operationKey: key,
					draft: {
						model: key.model,
						operation: key.operation,
						prompt,
						options: { ...defaults, resolution: "1080p", aspect_ratio: ratio },
					},
					count: 1,
					retryLimit: 0,
					acceptUnknown: false,
				};
				const client = ownerRequest(page);
				let token: string | undefined;
				if (composer) {
					const ordinary = await client.post(`${origin}/video/review`, {
						headers: { origin },
						data: { ...request, draft: { ...request.draft, options: defaults } },
					});
					expect(ordinary.status()).toBe(200);
					token = (await ordinary.json()).token;
					expect(token).toEqual(expect.any(String));
				}
				const review = await client.post(`${origin}/video/review`, {
					headers: { origin },
					data: request,
				});
				expect(review.status()).toBe(400);
				expect(await review.json()).toEqual({ error: "invalid" });
				const queue = await client.post(`${origin}/video/queue`, {
					headers: { origin },
					data: { ...request, acceptUnknown: true, ...(token && { token }) },
				});
				expect(queue.status()).toBe(400);
				expect(await queue.json()).toEqual({ error: "invalid" });

				await server.stop();
				server = undefined;
				expect(sent).toHaveLength(0);
				const installation = await openInstallation(directory);
				try {
					expect(await imageJobStore(installation).list()).toHaveLength(0);
				} finally {
					await installation.close();
				}
			} finally {
				await server?.stop();
				await fixture.stop();
				await rm(directory, { recursive: true, force: true });
			}
		});
	}
	if (seedanceMode !== "fixture" && seedanceMode !== "production") continue;
	test(`Seedance fixture 1080p ${ratio} queues once, saves and reopens offline`, async ({
		page,
	}) => {
		const buildRoot = process.env.SILUET_SEEDANCE_FIXTURE_BUILD || undefined;
		test.setTimeout(120_000);
		const directory = await createOwnerDirectory();
		const bytes = new Uint8Array(await seedanceFixture(ratio).arrayBuffer());
		const { width, height } = seedanceFixtures[ratio];
		const sent: unknown[] = [];
		const fixture = poyoFixtures(bytes, sent);
		const env = await pricedEnv(fixture.env);
		let server: Studio | undefined;
		let providerStopped = false;
		try {
			server = await startStudio(directory, "0", false, env, buildRoot);
			await signInWithPoyo(page, server);
			const { origin, port } = server.origin;
			await page.goto(`${origin}/video?model=seedance-2`);
			await page.getByLabel("Video model and provider").selectOption("seedance-2");
			await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("1080p");
			await expect(page.getByRole("radio", { name: "1:1", exact: true })).toBeChecked();
			await page.getByRole("radio", { name: ratio, exact: true }).check();
			const prompt = "A lighthouse shines above the waves";
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await page.getByRole("button", { name: "Review request" }).press("Enter");
			const review = page.getByRole("region", { name: "Review", exact: true });
			await expect(
				review.getByText("Estimated 360 Poyo.ai credits", { exact: false }),
			).toBeVisible();
			await expect(
				review.getByText(/does not document enable_safety_checker.*unverified/),
			).toBeVisible();
			await expect(
				review.getByText(
					`expected ${width.toLocaleString("en-US")} × ${height.toLocaleString("en-US")} frame`,
					{ exact: false },
				),
			).toBeVisible();
			await review
				.getByRole("checkbox", { name: "I accept the estimate and Gallery Save limitations." })
				.check();
			await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
			await viewQueuedJob(page);
			const open = page.getByRole("link", { name: "Open saved video" });
			await expect(open).toBeVisible({ timeout: 25_000 });
			const path = await open.getAttribute("href");
			if (!path) throw new Error("Jobs did not link to the saved video.");
			expect(sent).toEqual([
				{
					model: "seedance-2",
					input: {
						prompt,
						aspect_ratio: ratio,
						duration: 4,
						generate_audio: false,
						resolution: "1080p",
						enable_safety_checker: false,
					},
				},
			]);
			expect(fixture.requests).toContainEqual({
				path: `/poyo/status/${task}`,
				method: "GET",
				key: providerFixtureKeys.poyo,
			});
			expect(fixture.requests.filter(({ path }) => path === "/media/video")).toHaveLength(1);
			await server.stop();
			await fixture.stop();
			providerStopped = true;
			const installation = await openInstallation(directory);
			try {
				const [job] = await imageJobStore(installation).list();
				expect(job).toMatchObject({
					id: path.split("/").at(-1),
					provider: "poyo",
					model: "seedance-2",
					operation: "text-to-video",
					save_seconds: 15,
				});
				expect(JSON.parse(job?.contract ?? "{}")).toMatchObject({
					adapter: "poyo-video-v1",
					rowDigest:
						seedanceMode === "production"
							? serverVideoRowFor(seedanceQualificationKey)?.contract
							: qualifiedSeedance2FixtureRow().contract,
					frameAllowance: `seedance-2-1080p-${ratio.replace(":", "x")}-v1`,
				});
			} finally {
				await installation.close();
			}
			server = await startStudio(directory, port, false, env, buildRoot);

			const playback = page.waitForResponse(
				(response) => new URL(response.url()).pathname === `${path}/media`,
			);
			await page.goto(origin + path);
			const video = await loadSavedVideo(page);
			const full = await playback;
			expect(full.status()).toBe(206);
			expect(full.headers()["content-range"]).toBe(`bytes 0-${bytes.length - 1}/${bytes.length}`);
			expect(full.headers()["x-siluet-length"]).toBe(String(bytes.length));
			expect(await full.body()).toEqual(Buffer.from(bytes));

			await expect(video).toHaveAttribute("src", /^\/gallery\/[\w-]+\/playback$/);
			const fallback = page.getByText("This browser can't play this video.", { exact: false });
			if (await playsH264(video)) {
				await expect
					.poll(() =>
						video.evaluate((element: HTMLVideoElement) => [
							element.videoWidth,
							element.videoHeight,
						]),
					)
					.toEqual([width, height]);
				if (ratio === "3:4") await checkViewerFit(page, video);
				await watchNote(video);
				await startPlayback(video);
				await expect.poll(() => framesShown(video)).toBeGreaterThan(0);
				await expect
					.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
					.toBeGreaterThan(0);
				expect(await noteShown(video)).toBe(false);
				await video.evaluate((element: HTMLVideoElement) => element.pause());
			} else {
				await startPlayback(video);
				await expect(fallback).toBeVisible();
			}

			const download = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download video", exact: true }).press("Enter");
			expect(await readFile(await (await download).path())).toEqual(Buffer.from(bytes));
			const range = await ownerRequest(page).get(`${origin}${path}/media`, {
				headers: { range: "bytes=32-257" },
			});
			expect(range.status()).toBe(206);
			expect(range.headers()["content-range"]).toBe(`bytes 32-257/${bytes.length}`);
			expect(range.headers()["x-siluet-length"]).toBe("226");
			expect(await range.body()).toEqual(Buffer.from(bytes.subarray(32, 258)));
			await checkVideoDownload(page, origin, path, bytes);
			expect(sent).toHaveLength(1);
		} finally {
			await server?.stop();
			if (!providerStopped) await fixture.stop();
			await rm(directory, { recursive: true, force: true });
			await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
		}
	});
}

for (const [model, estimate] of [
	["magi-2", "70"],
	["muse-video-2", "72"],
	["pixverse-v7", "113.6"],
	["kling-3.0-turbo/standard", "85"],
	["kling-3.0-turbo/pro", "110"],
] as const) {
	test(`Poyo.ai quotes requested seconds for ${model} and queues only after Save acceptance`, async ({
		page,
	}) => {
		const directory = await createOwnerDirectory();
		const sent: unknown[] = [];
		const fixture = poyoFixtures(h3MaxShape(), sent);
		const env = await pricedEnv(fixture.env);
		let server: Studio | undefined;
		try {
			server = await startStudio(directory, "0", false, env);
			await signInWithPoyo(page, server);
			const review = page.getByRole("region", { name: "Review", exact: true });
			await page.goto(`${server.origin.origin}/video`);
			await page.getByLabel("Video model and provider").selectOption(model);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Sunrise over a lake");
			const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/video/review");
			await page.getByRole("button", { name: "Review request" }).press("Enter");
			const terms = await (await response).json();
			expect(terms.quote).toMatchObject({ status: "known", perRequest: estimate });
			expect(terms.requiresConsent).toBe(false);
			expect(terms.requiresTerms).toBe(true);
			expect(terms.preview.input.duration).toBe(5);
			await expect(review).toContainText(`Estimated ${estimate} Poyo.ai credits`);
			await expect(review.getByRole("checkbox", { name: /unknown price/ })).toHaveCount(0);
			const submit = review.getByRole("button", { name: "Queue 1 request" });
			const save = review.getByRole("checkbox", {
				name: "I accept the estimate and Gallery Save limitations.",
			});
			await expect(save).not.toBeChecked();
			const pixverse = model === "pixverse-v7";
			const closed = model === "magi-2" || model === "muse-video-2" || pixverse;
			if (closed) {
				expect(terms.preview.input).not.toHaveProperty("enable_safety_checker");
				await save.check();
				await expect(submit).toBeDisabled();
				await save.uncheck();
				await review.getByRole("checkbox", { name: /no enable_safety_checker field/ }).check();
			} else {
				expect(terms.preview.input.enable_safety_checker).toBe(false);
				await expect(review).toContainText(
					"Poyo.ai does not document enable_safety_checker for this model.",
				);
			}
			await expect(submit).toBeDisabled();
			await save.check();
			await expect(submit).toBeEnabled();
			expect(sent).toEqual([]);
			// Intercept once so Chromium retains the signed request body.
			const queueUrl = `${server.origin.origin}/video/queue`;
			await page.route(queueUrl, (route) => route.continue(), { times: 1 });
			const queuing = page.waitForResponse(queueUrl);
			await submit.press("Enter");
			const queued = await queuing;
			expect(queued.ok()).toBe(true);
			expect(queued.request().postDataJSON()).toMatchObject({
				acceptTerms: true,
				acceptUnknown: false,
				...(closed && { acknowledgeD4: true }),
			});
			await expect.poll(() => sent).toMatchObject([{ model, input: { duration: 5 } }]);
			if (model === "muse-video-2" || pixverse)
				expect(sent).toEqual([
					{
						model,
						input: {
							prompt: "Sunrise over a lake",
							duration: 5,
							resolution: pixverse ? "1080p" : "720p",
							aspect_ratio: "16:9",
							...(pixverse && { generate_audio: false }),
						},
					},
				]);
		} finally {
			await server?.stop();
			await fixture.stop();
			await rm(directory, { recursive: true, force: true });
			await rm(env.XDG_CACHE_HOME, { recursive: true, force: true });
		}
	});
}
