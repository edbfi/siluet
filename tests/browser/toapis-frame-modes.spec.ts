import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import grokCheck from "../../src/lib/server/providers/toapis/grok-video-1.5.check.json";
import klingFlashCheck from "../../src/lib/server/providers/toapis/kling-4.0-flash.check.json";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { toapisFeed, toapisSnapshot } from "../fixtures/toapis-feed";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo, playAfterSeek, playsH264 } from "./saved-video-playback";
import { test } from "./studio-test";
import { expectVideoOutput } from "./video-output";

const key = providerFixtureKeys.restricted;
const first = "https://first.example.com/start.png?sig=private-first%2B#opening";
const httpStart = first.replace("https:", "http:");
const last = "https://last.example.com/end.jpg?sig=private-last#closing";
const privateData =
	/start\.png|end\.jpg|private-first|private-last|#opening|#closing|secret-result|provider-echo|first\.example|last\.example/;

function clipProvider(model: string, bytes: Buffer) {
	const bodies: unknown[] = [];
	let offline = false;
	let business: string | undefined;
	const task = { object: "generation.task", model, id: "frame_clip" };
	const fixture = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/toapis/video-models")
			return Response.json({ success: true, object: "list", data: [{ id: model }] });
		if (
			path === "/toapis/video-submit" &&
			request.headers.get("content-type") === "application/json"
		) {
			const body = await request.json();
			bodies.push(body);
			if (model === "kling-4.0-flash") {
				business = (body as { client_business_id: string }).client_business_id;
				// The text check's video reply is uncertain for frames. Only the lookup can attach a task.
				return Response.json({
					...klingFlashCheck.acknowledgement.body,
					client_business_id: business,
				});
			}
			return Response.json(
				model === "kling-v3" || model === "kling-v3-omni" || model.startsWith("MiniMax-Hailuo-")
					? { ...task, object: "video", task_id: task.id, status: "" }
					: { ...task, status: "queued" },
			);
		}
		if (business && path === `/toapis/video-status/${business}`)
			return Response.json({ ...task, client_business_id: business, status: "queued" });
		if (path === `/toapis/video-status/${task.id}`)
			return Response.json({
				...task,
				status: "completed",
				progress: 100,
				prompt: "provider-echo",
				...(model === "MiniMax-Hailuo-02" && { metadata: { last_frame_image: last } }),
				result: {
					type: "video",
					data: [{ url: "https://93.184.216.34/result/video?key=secret-result", format: "mp4" }],
				},
			});
		if (path === "/media/video") return new Response(new Uint8Array(bytes));
		return null;
	});
	return {
		...fixture,
		bodies,
		goOffline: () => {
			offline = true;
		},
	};
}

const klingNegative =
	"Avoid flares <<<image_2>>> https://notes.example.org/reeds?sig=private-glare";
const omniPrompt = "<<<image_1>>> to <<<image_2>>> over moonlit reeds.";
const omniNegative =
	"No silver sparks in <<<image_2>>> https://avoid.example.com/glare?sig=private-negative";
const omniOptions = {
	duration: 12,
	mode: "std",
	aspect_ratio: "9:16",
	audio: true,
	watermark: true,
};

async function reviewFlashReferences(page: Page) {
	await page.getByRole("radio", { name: "Guide with reference images" }).check();
	await page
		.getByRole("textbox", { name: "Prompt", exact: true })
		.fill("Fly from @image_1 to @image_2.");
	const group = page.getByRole("group", { name: "Reference images" });
	await expect(group).toContainText("@image_1");
	await expect(group).toContainText("Siluet cannot compare the files.");
	await group.getByRole("textbox", { name: "Reference image 1" }).fill(httpStart);
	await group.getByRole("button", { name: "Add a reference image" }).click();
	const second = group.getByRole("textbox", { name: "Reference image 2" });
	await second.fill(first.replace("#opening", "#other"));
	const review = page.getByRole("button", { name: "Review request" });
	await expect(group).toContainText("Use a different link for each image.");
	await expect(review).toBeDisabled();
	await second.fill(last);
	await review.click();
	const panel = page.getByRole("region", { name: "Review", exact: true });
	await expect(
		panel.getByRole("list", { name: "Reference images" }).getByRole("listitem"),
	).toHaveText(["Reference image 1 · first.example.com", "Reference image 2 · last.example.com"]);
	await expect(panel.locator("details").filter({ hasText: "Outgoing request" })).toHaveJSProperty(
		"open",
		false,
	);
	for (const text of ["16:9", "Seedance 2.5 Ext", "not individually tested"])
		await expect(panel).toContainText(text);
	await expect(panel).not.toContainText(/private-first|private-last/);
	await expect(panel.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
}

async function composeOmniPair(page: Page, entry: "keyboard" | "direct") {
	const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
	const negative = page.getByRole("textbox", { name: /Negative prompt/i });
	const review = page.getByRole("button", { name: "Review request" });
	const mode = page.getByRole("combobox", { name: "Mode", exact: true });
	const duration = page.getByLabel("Duration (seconds)", { exact: true });
	const audio = page.getByLabel("Audio", { exact: true });
	const watermark = page.getByLabel("Watermark", { exact: true });
	if (entry === "keyboard") {
		await expect(mode).toHaveValue("pro");
		await expect(mode.locator('option[value="4k"]')).toBeDisabled();
		await expect(duration).toHaveValue("5");
		await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
		await expect(audio).not.toBeChecked();
		await expect(watermark).not.toBeChecked();
		await expect(negative).toHaveValue("");
	}
	await mode.selectOption(omniOptions.mode);
	await duration.selectOption(String(omniOptions.duration));
	await page.getByRole("radio", { name: omniOptions.aspect_ratio, exact: true }).check();
	await audio.check();
	await watermark.check();
	await negative.fill(` ${omniNegative} `);
	if (entry === "direct") return prompt.fill(omniPrompt);

	// Move the caret inside existing prose. The negative field cannot supply a missing marker.
	await prompt.fill("  to  over moonlit reeds. ");
	await expect(review).toBeDisabled();
	await prompt.press("Home");
	await prompt.press("ArrowRight");
	await page.getByRole("button", { name: "Insert starting frame marker" }).press("Enter");
	await expect(prompt).toBeFocused();
	await expect(prompt).toHaveValue(" <<<image_1>>> to  over moonlit reeds. ");
	await expect(review).toBeDisabled();
	for (const _ of " to ") await page.keyboard.press("ArrowRight");
	await page.getByRole("button", { name: "Insert ending frame marker" }).press("Space");
	await expect(prompt).toBeFocused();
	await expect(prompt).toHaveValue(` ${omniPrompt} `);
	await expect(review).toBeEnabled();
}

const textRefusal = /refused[^.]*text|text[^.]*refused/i;

async function switchToHailuoPair(page: Page, prompt: string) {
	const resolution = page.getByRole("combobox", { name: "Resolution" });
	const duration = page.getByLabel("Duration (seconds)", { exact: true });
	const editor = page.getByRole("textbox", { name: "Prompt", exact: true });
	const starting = page.getByRole("textbox", { name: "Starting frame" });
	const review = page.getByRole("button", { name: "Review request" });
	const panel = page.getByRole("region", { name: "Review", exact: true });
	const consent = panel.getByRole("checkbox");
	const queue = page.getByRole("button", { name: "Queue 1 request" });
	await page.getByRole("radio", { name: "Animate a still", exact: true }).check();
	await expect(resolution).toHaveValue("1080P");
	await expect(duration).toHaveValue("6");
	await resolution.selectOption("512P");
	await expect(duration).toHaveValue("6");
	await editor.fill(prompt);
	await starting.fill(first);
	await review.click();
	await expectVideoOutput(panel, "512P");
	for (const notice of [
		textRefusal,
		/no (?:cause|reason)|without (?:a )?(?:cause|reason)/i,
		/may have (?:been )?(?:charged|incurred a charge)/i,
		/unconfirmed|not confirmed|does not know/i,
	])
		await expect(panel).toContainText(notice, { useInnerText: true });
	await expect(consent).not.toBeChecked();
	await consent.check();
	await expect(queue).toBeEnabled();

	await page.getByRole("radio", { name: "First and last frame", exact: true }).check();
	await expect(editor).toHaveValue(prompt);
	await expect(starting).toHaveValue("");
	await expect(page.getByRole("textbox", { name: "Ending frame" })).toHaveValue("");
	await expect(resolution).toHaveValue("768P");
	await expect(duration).toHaveValue("6");
	await expect(review).toBeDisabled();
	await expect(consent).toHaveCount(0);
	await expect(queue).toHaveCount(0);
	await expect(panel).not.toContainText(textRefusal);
}

for (const [model, operation, ratio, mode, frames, audioType] of [
	[
		"grok-video-1.5",
		"first-and-last-frame-to-video",
		"21:9",
		"First and last frame",
		[httpStart, last],
	],
	[
		"MiniMax-Hailuo-02",
		"first-and-last-frame-to-video",
		null,
		"First and last frame",
		[first, last],
	],
	["MiniMax-Hailuo-2.3", "first-frame-to-video", null, "Animate a still", [first]],
	["magi-2", "text-to-video", "4:3", "Text to video", []],
	["magi-2", "first-frame-to-video", "1:1", "Animate a still", [first]],
	["magi-2", "first-and-last-frame-to-video", "3:4", "First and last frame", [first, last]],
	["seedance-2", "text-to-video", "4:3", "Text to video", []],
	["seedance-2", "first-and-last-frame-to-video", "16:9", "First and last frame", [first, last]],
	["seedance-2-fast", "first-frame-to-video", "9:16", "Animate a still", [first]],
	["seedance-2-5-flash", "first-frame-to-video", "adaptive", "Animate a still", [httpStart]],
	[
		"seedance-2-5-flash",
		"first-and-last-frame-to-video",
		"adaptive",
		"First and last frame",
		[httpStart, last],
	],
	["MiniMax-H3-Max", "text-to-video", "16:9", "Text to video", []],
	["MiniMax-H3-Max", "first-frame-to-video", null, "Animate a still", [first]],
	["MiniMax-H3-Max", "first-and-last-frame-to-video", null, "First and last frame", [first, last]],
	["MiniMax-H3", "first-frame-to-video", null, "Animate a still", [first]],
	["MiniMax-H3", "first-and-last-frame-to-video", null, "First and last frame", [first, last]],
	["kling-4.0-flash", "first-frame-to-video", null, "Animate a still", [httpStart]],
	[
		"kling-v3-omni",
		"first-and-last-frame-to-video",
		"9:16",
		"First and last frame",
		[httpStart, last],
	],
	["kling-v3", "first-frame-to-video", null, "Animate a still", [first]],
	["kling-v3", "first-and-last-frame-to-video", null, "First and last frame", [first, last]],
	["viduq3-pro", "text-to-video", "3:4", "Text to video", []],
	["viduq3-pro", "first-frame-to-video", "9:16", "Animate a still", [first]],
	["viduq3-pro", "first-and-last-frame-to-video", "4:3", "First and last frame", [first, last]],
	["viduq3-pro", "text-to-video", "3:4", "Text to video", [], "all"],
	["viduq3-pro", "first-frame-to-video", "9:16", "Animate a still", [first], "speech_only"],
	[
		"viduq3-pro",
		"first-and-last-frame-to-video",
		"4:3",
		"First and last frame",
		[first, last],
		"sound-effect_only",
	],
] as const) {
	const grok = model === "grok-video-1.5";
	const flash = model === "seedance-2-5-flash";
	const fast = model === "seedance-2-fast";
	const seedance2 = model === "seedance-2" || fast;
	const seedanceText = seedance2 && !frames.length;
	const seedanceTier = frames.length === 1 ? "480p" : "720p";
	const vidu = model === "viduq3-pro";
	const tier = frames.length === 0 ? "1080p" : frames.length === 1 ? "540p" : "720p";
	const movement = frames.length === 0 ? "auto" : frames.length === 1 ? "small" : "large";
	const magi = model === "magi-2";
	const automatic = ratio === null;
	const hailuoPair = model === "MiniMax-Hailuo-02";
	const hailuo = hailuoPair || model === "MiniMax-Hailuo-2.3";
	const usesRoles = (automatic && !hailuo) || flash || (seedance2 && !seedanceText);
	const kling = model === "kling-v3";
	const omni = model === "kling-v3-omni";
	const hasNegativePrompt = kling || omni;
	const klingFlash = model === "kling-4.0-flash";
	const max = model === "MiniMax-H3-Max";
	const expansion = frames.length === 0 ? "balanced" : frames.length === 1 ? "disabled" : "quality";
	const options = max
		? {
				duration: 5,
				resolution: automatic ? "768P" : "1080P",
				...(ratio && { aspect_ratio: ratio }),
				watermark: false,
			}
		: vidu
			? { duration: 5, resolution: tier, aspect_ratio: ratio, audio: true }
			: kling
				? { duration: 5, mode: "std", audio: false, watermark: false }
				: automatic
					? hailuo
						? { duration: hailuoPair ? 6 : 10, resolution: "768P" }
						: klingFlash
							? { duration: 10, watermark: true }
							: { duration: 5, resolution: "768p", watermark: false }
					: flash
						? { duration: 5, resolution: seedanceTier, generate_audio: true, watermark: false }
						: seedance2
							? {
									duration: 5,
									resolution: seedanceTier,
									aspect_ratio: ratio,
									generate_audio: fast,
									...(fast && { seed: 0, watermark: false }),
								}
							: grok
								? { duration: 6, resolution: "720p", aspect_ratio: ratio }
								: omni
									? omniOptions
									: { duration: 5, aspect_ratio: ratio, generate_audio: true };
	const reviewOnly = magi && frames.length === 1;
	test(`${klingFlash ? "Kling 4.0 Flash" : model} ${operation}${vidu ? (audioType ? " audio type" : " movement") : ""} at ${ratio ?? "automatic"} ${reviewOnly ? "reviews only the starting frame" : "saves and reopens offline"}`, async ({
		page,
		browserName,
	}) => {
		test.setTimeout(90_000);
		const scratch = await createOwnerDirectory("siluet-magi-2-");
		const directory = join(scratch, "studio");
		const bytes = h264Aac();
		const provider = clipProvider(model, bytes);
		const env = { ...provider.env, XDG_CACHE_HOME: join(scratch, "cache") };
		const external: string[] = [];
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			await mkdir(directory, { mode: 0o700 });

			server = await startStudio(directory, "0", false, env);
			const { origin, port } = server.origin;
			await page.route("**/*", (route) => {
				const url = route.request().url();
				if (new URL(url).origin === origin) return route.continue();
				external.push(url);
				return route.abort();
			});
			await claimOwner(page, server, crypto.randomUUID());
			await connectProvider(page, origin, "toapis", key);
			await page.goto(`${origin}/settings/providers/toapis/models`);
			const checking = page.waitForResponse("**/providers/inventory");
			await page.getByRole("button", { name: "Check again: video models" }).click();
			expect((await checking).ok()).toBe(true);
			await page.goto(`${origin}/video`);
			await page.getByLabel("Video model and provider").selectOption(`toapis:${model}`);
			const prompt = omni ? omniPrompt : "A paper boat sails through the reeds.";
			if (klingFlash) await reviewFlashReferences(page);
			if (hailuoPair) await switchToHailuoPair(page, prompt);
			else await page.getByRole("radio", { name: mode, exact: true }).check();
			const reviewButton = page.getByRole("button", { name: "Review request" });
			const promptField = page.getByRole("textbox", { name: "Prompt", exact: true });
			const starting = page.getByRole("textbox", { name: "Starting frame" });
			if (frames[0]) await starting.fill(frames[0]);
			if (frames.length === 2) {
				const end = page.getByRole("textbox", { name: "Ending frame" });
				await end.fill(frames[0]);
				await expect(page.getByText("Choose two distinct frames.", { exact: false })).toBeVisible();
				await expect(reviewButton).toBeDisabled();
				await end.fill(frames[1]);
			}
			await promptField.fill("   ");
			await expect(reviewButton).toBeDisabled();
			if (!omni) await promptField.fill(` ${prompt} `);
			if ((seedance2 && !seedanceText) || hailuo) {
				await starting.fill(httpStart);
				await expect(reviewButton).toBeDisabled();
				await starting.fill(first);
			}
			await expect(
				page.getByText(
					vidu
						? "Public HTTPS link to a still image"
						: kling || klingFlash
							? "Use JPEG or PNG"
							: automatic
								? hailuo
									? /public HTTPS/i
									: "ToAPIs accepts JPEG, PNG, WebP, HEIC and HEIF."
								: flash
									? "Public HTTP or HTTPS link"
									: seedance2
										? "Public HTTPS image URL"
										: grok || omni
											? /public HTTP or HTTPS/i
											: "ToAPIs lists JPEG, PNG and WebP.",
					{ exact: false },
				),
			).toHaveCount(frames.length);
			await expect(page.locator('input[type="file"]')).toHaveCount(0);
			if (flash || seedance2) {
				const resolution = page.getByRole("combobox", { name: "Resolution" });
				if (seedanceText) {
					await expect(resolution).toHaveValue("1080p");
					await expect(resolution.getByRole("option")).toHaveText(["480p", "720p", "1080p"]);
					await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
					const narrower = page.getByRole("radio", { name: "4:3", exact: true });
					await narrower.check();
					await expect(narrower).toBeChecked();
				} else await expect(resolution.getByRole("option")).toHaveText(["480p", "720p"]);
				await expect(resolution).toHaveValue("720p");
				if (seedanceTier === "480p") await resolution.selectOption(seedanceTier);
				const audio = page.getByLabel("Generate audio", { exact: true });
				const watermark = page.getByLabel("Watermark", { exact: true });
				const seed = page.getByLabel("Seed (optional)", { exact: true });
				await expect(audio).toBeChecked();
				await expect(seed).toHaveValue("");
				if (seedanceText) {
					await expect(watermark).toHaveValue("unset");
					await audio.uncheck();
				} else if (flash) {
					await expect(page.getByRole("radio", { name: /^(?:\d+:\d+|adaptive)$/i })).toHaveCount(0);
					await expect(page.getByRole("combobox", { name: /\bratio\b/i })).toHaveCount(0);
					await expect(page.getByText(/Adaptive.*ToAPIs chooses/)).toBeVisible();
					await expect(watermark).not.toBeChecked();
				} else {
					await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
					await expect(page.getByRole("radio", { name: /^adaptive$/i })).toHaveCount(0);
					await expect(watermark).toHaveValue("unset");
					if (fast) {
						await page.getByRole("radio", { name: ratio, exact: true }).check();
						await seed.fill("0");
						await watermark.selectOption("false");
					} else {
						await audio.uncheck();
					}
				}
			} else if (hailuo) {
				await expect(page.getByRole("radio", { name: /^\d+:\d+$/ })).toHaveCount(0);
				if (hailuoPair) {
					await page
						.getByRole("combobox", { name: "Optimize prompt", exact: true })
						.selectOption("false");
				} else {
					await expect(page.getByRole("radio", { name: "First and last frame" })).toHaveCount(0);
					const resolution = page.getByRole("combobox", { name: "Resolution" });
					await expect(resolution).toHaveValue("1080P");
					await page.getByLabel("Duration (seconds)", { exact: true }).selectOption("10");
					await expect(resolution).toHaveValue("768P");
				}
			} else if (klingFlash) {
				const duration = page.getByLabel("Duration (seconds)", { exact: true });
				await expect(duration).toHaveValue("5");
				await duration.selectOption("10");
				const watermark = page.getByLabel("Watermark", { exact: true });
				await expect(watermark).not.toBeChecked();
				await watermark.check();
				await expect(page.getByRole("radio", { name: /^(?:\d+:\d+|auto|adaptive)$/i })).toHaveCount(
					0,
				);
				await expect(
					page.getByLabel(
						/^(?:Mode|Audio|Generate audio|Aspect ratio|Prompt adherence|Ending frame)\b/i,
					),
				).toHaveCount(0);
			} else if (omni) {
				await composeOmniPair(page, "keyboard");
			} else if (automatic) {
				await expect(page.getByRole("radio", { name: "16:9", exact: true })).toHaveCount(0);
				await expect(
					page.getByText(
						kling
							? "Siluet infers automatic framing from the input shape because ToAPIs specifies this for image-to-video."
							: "ToAPIs automatically follows the input shape.",
						{ exact: true },
					),
				).toBeVisible();
			} else {
				await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
				const choice = page.getByRole("radio", { name: ratio, exact: true });
				if (vidu) {
					const resolution = page.getByRole("combobox", { name: "Resolution" });
					await expect(resolution).toHaveValue(frames.length ? "720p" : "1080p");
					if (tier === "540p") await resolution.selectOption(tier);
					await choice.press("Space");
					await expect(choice).toBeChecked();
				} else if (grok) {
					const resolution = page.getByRole("combobox", { name: "Resolution", exact: true });
					const duration = page.getByLabel("Duration (seconds)", { exact: true });
					await expect(resolution).toHaveValue("1080p");
					await expect(duration).toHaveValue("8");
					await expect(choice).toBeDisabled();
					await resolution.selectOption("720p");
					await choice.check();
					await duration.selectOption("6");
				} else {
					await expect(page.getByRole("radio", { name: "21:9", exact: true })).toBeDisabled();
					await choice.check();
				}
			}
			await expect(page.getByLabel("Duration (seconds)", { exact: true })).toHaveValue(
				String(options.duration),
			);
			const matchStart =
				"Match the starting frame to the selected ratio. If the ratios differ, the video may depart from the starting frame.";
			await expect(
				page.getByText("ToAPIs does not say whether the selected ratio", { exact: false }),
			).toHaveCount((seedance2 || vidu) && frames.length ? 1 : 0);
			await expect(page.getByText(matchStart, { exact: true })).toHaveCount(
				magi && frames.length ? 1 : 0,
			);

			const control = page.getByRole("combobox", { name: "Prompt expansion" });
			if (max) {
				await expect(control).toHaveValue("");
				await control.selectOption("quality");
				await control.selectOption("");
				await reviewButton.click();
				const reviewPanel = page.getByRole("region", { name: "Review", exact: true });
				await expect(reviewPanel).toContainText(
					"Prompt expansion omitted (provider default balanced).",
				);
				await expect(reviewPanel.locator("pre")).not.toBeVisible();
				await reviewPanel.getByRole("checkbox").check();
				await control.selectOption(expansion);
				await expect(page.getByRole("button", { name: "Queue 1 request" })).toHaveCount(0);
			}
			if (vidu) {
				const amplitude = page.getByRole("combobox", { name: "Movement amplitude" });
				await expect(amplitude).toHaveValue("");
				const type = page.getByRole("combobox", { name: "Audio type" });
				const audio = page.getByRole("checkbox", { name: "Audio", exact: true });
				await expect(audio).toBeChecked();
				await expect(type).toHaveValue("");
				await expect(type.getByRole("option")).toHaveText([
					"Leave unset (provider default all)",
					"Speech and sound effects",
					"Speech only",
					"Sound effects only",
				]);
				await amplitude.selectOption("medium");
				await type.selectOption("speech_only");
				await audio.press("Space");
				await expect(type).toBeDisabled();
				await expect(type).toHaveValue("");
				await expect(amplitude).toHaveValue("medium");
				await reviewButton.click();
				const off = page.getByRole("region", { name: "Review", exact: true });
				await expect(off).toContainText("Audio type omitted because audio is off.");
				await audio.press("Space");
				await expect(type).toBeEnabled();
				await expect(type).toHaveValue("");
				await type.selectOption("all");
				await type.selectOption("");
				await amplitude.selectOption("");
				await reviewButton.click();
				const panel = page.getByRole("region", { name: "Review", exact: true });
				await expect(panel).toContainText("Movement amplitude omitted (provider default auto).");
				await expect(panel).toContainText("Audio type omitted (provider default all).");
				await expect(panel.locator("pre")).not.toBeVisible();
				await panel.getByRole("checkbox").check();
				if (audioType) await type.selectOption(audioType);
				else await amplitude.selectOption(movement);
				await expect(page.getByRole("button", { name: "Queue 1 request" })).toHaveCount(0);
			}
			const panel = page.getByRole("region", { name: "Review", exact: true });
			const queue = page.getByRole("button", { name: "Queue 1 request" });
			const consent = panel.getByRole("checkbox", {
				name: "I accept the unknown price and Gallery Save limitations.",
			});
			if (kling) await page.getByLabel("Prompt adherence (optional)").fill("0.6789");
			if (
				flash ||
				(seedance2 && !seedanceText) ||
				hailuo ||
				grok ||
				klingFlash ||
				hasNegativePrompt
			) {
				// Changing only a link signature still needs fresh consent, even inside a negative prompt.
				const field = kling
					? page.getByRole("textbox", { name: "Negative prompt" })
					: frames.length === 2
						? page.getByRole("textbox", { name: "Ending frame" })
						: starting;
				const value = kling ? ` ${klingNegative} ` : await field.inputValue();
				await field.fill(value.replace("?sig=", "?sig=previous-"));
				await reviewButton.click();
				await expect(consent).not.toBeChecked();
				await consent.check();
				await expect(queue).toBeEnabled();
				await field.fill(value);
				await expect(panel.getByRole("list", { name: "Frames" })).toHaveCount(0);
				await expect(queue).toHaveCount(0);
				await expect(consent).toHaveCount(0);
			}
			const reviewing = page.waitForResponse("**/video/review");
			await reviewButton.click();
			const review = await reviewing;
			expect(review.ok()).toBe(true);
			const reply = await review.json();
			const input = review.request().postDataJSON();
			expect(input).toEqual({
				batch: {
					composer: expect.stringMatching(/^[a-f0-9-]{36}$/),
					revision: expect.any(Number),
					attachments: [],
				},
				operationKey: {
					provider: "toapis",
					model,
					route: "POST /v1/videos/generations",
					operation,
				},
				draft: {
					model,
					operation,
					prompt: ` ${prompt} `,
					options: vidu
						? audioType
							? { ...options, "metadata.audio_type": audioType }
							: { ...options, "metadata.movement_amplitude": movement }
						: max
							? { ...options, "metadata.extra.prompt_expansion_mode": expansion }
							: kling
								? {
										...options,
										"metadata.cfg_scale": 0.6789,
										"metadata.negative_prompt": ` ${klingNegative} `,
									}
								: hailuoPair
									? { ...options, "metadata.prompt_optimizer": false }
									: omni
										? { ...options, "metadata.negative_prompt": ` ${omniNegative} ` }
										: options,
					...(frames.length && { frames }),
				},
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			});
			expect(reply.batch).toEqual({
				position: 1,
				status: [],
				terms: {
					batch: expect.stringMatching(/^[a-f0-9-]{36}$/),
					revision: input.batch.revision,
					requiresUploadConsent: false,
					slots: [],
				},
			});
			expect(reply.blockers).toEqual([]);
			const labels = [
				"Starting frame · first.example.com",
				"Ending frame · last.example.com",
			].slice(0, frames.length);
			expect(reply.frames).toEqual(labels);
			expect(JSON.stringify(reply)).not.toMatch(
				/start\.png|end\.jpg|private-first|private-last|#opening|#closing/,
			);
			if (omni) {
				expect(reply.quote.status).toBe("unknown");
				expect(reply.requiresConsent).toBe(true);
				await expect(panel.locator("pre")).not.toBeVisible();
				for (const text of [
					"Clip count unknown, zero submission retries, zero new uploads",
					"No silver sparks",
					"9:16",
					/12\s*(?:seconds|s\b)/,
					/Sound/i,
					"15 seconds",
					"api.toapis.com",
				])
					await expect(panel).toContainText(text, { useInnerText: true });
				await expect(panel).not.toContainText(/moonlit reeds|avoid\.example|private-negative/);
				await panel.getByText("Outgoing request", { exact: true }).click();
				const preview = panel.locator("pre");
				await expect(preview).toBeVisible();
				await expect(preview).not.toContainText(
					/moonlit reeds|silver sparks|<<<image_|avoid\.example|private-negative/,
				);
				expect(JSON.parse(await preview.innerText())).toEqual(reply.preview);
			} else if (klingFlash) {
				expect(reply.quote.status).toBe("unknown");
				expect(reply.requiresConsent).toBe(true);
				await expectVideoOutput(panel, "720p");
				await expect(panel).not.toContainText(prompt);
				for (const text of [
					"Clip count unknown, zero submission retries, zero new uploads",
					"Starting frame · 10 seconds · 720p SDR",
					"Watermark is on",
					"3–20 seconds and gives no watermark default",
					"no audio control",
					"Silence is not guaranteed",
					"follows the starting frame",
					"ToAPIs chooses the pixels",
					"ToAPIs receives the full links, including queries and fragments",
					"Siluet never opens them",
					"@image_1",
					"JPEG or PNG up to 30 MB",
					"300 px per side",
					"2:5 to 5:2",
					"ToAPIs does not document disable_nsfw",
					"disable_nsfw: false",
					"Siluet expects one clip. ToAPIs does not state how many clips this model returns.",
					"With zero or multiple clips, there is no Save or provider link in Jobs",
					"may still be charged if tracking or delivery fails",
					"Gallery saves complete H.264/AAC MP4 files up to 20 seconds",
					"1 second for container rounding",
					"64 MiB",
					"api.toapis.com",
					klingFlashCheck.date,
					klingFlashCheck.page.sha256,
					"starting frame mode offline",
					`ToAPIs listed ${model} for this key`,
					"text check at toapis.com supports the MP4 assumption",
					"text check received a “video” reply",
					"May have been submitted",
					"Check submission",
					"reserved business ID before tracking and automatic Save",
					"checks once without sending the request again",
				])
					await expect(panel).toContainText(text, { useInnerText: true });
			} else if (grok) {
				expect(reply.quote.status).toBe("unknown");
				expect(reply.requiresConsent).toBe(true);
				await expectVideoOutput(panel, "720p · 21:9");
				await expect(panel).not.toContainText(prompt);
				for (const text of [
					"Clip count unknown, zero submission retries, zero new uploads",
					/\b6\s*(?:seconds|s\b)/,
					/\bICO\b/i,
					"25 MiB",
					"512 pixels",
					"ToAPIs offers no lookup",
					"ToAPIs does not state how many clips this model returns.",
					"disable_nsfw: false",
					"api.toapis.com",
					grokCheck.page.sha256,
				])
					await expect(panel).toContainText(text, { useInnerText: true });
				await panel.getByText("Outgoing request", { exact: true }).click();
				await expect(panel.locator("pre")).toBeVisible();
				expect(JSON.parse(await panel.locator("pre").innerText())).toEqual(reply.preview);
			} else if (hailuo) {
				expect(reply.quote.status).toBe("unknown");
				expect(reply.requiresConsent).toBe(true);
				await expectVideoOutput(panel, "768P");
				await expect(panel).not.toContainText(textRefusal);
				await expect(panel).not.toContainText(prompt);
				for (const text of [
					"Clip count unknown, zero submission retries, zero new uploads",
					hailuoPair ? /\b6 (?:seconds|s\b)/ : /\b10 (?:seconds|s\b)/,
					hailuoPair ? /crop/i : /ToAPIs (?:chooses|determines)/,
					hailuoPair ? "Optimize prompt set to off." : "Optimize prompt omitted",
					"20 MB",
					"300",
					"2:5",
					"5:2",
					"no lookup",
				])
					await expect(panel).toContainText(text, { useInnerText: true });
			} else if (flash || seedance2) {
				expect(reply.quote.status).toBe("unknown");
				await expectVideoOutput(panel, `${seedanceTier} · ${ratio}`);
				if (seedance2) {
					const { output } = reply.wording;
					expect(output).toContain("ToAPIs does not state how many clips this model returns.");
					expect(output).toContain("ToAPIs still charges for the request");
					expect(output).toContain("If several clips arrive, Jobs keeps no result links.");
					await expect(panel).toContainText(output, { useInnerText: true });
					await expect(panel).not.toContainText(prompt);
				}
				for (const text of [
					...(seedanceText
						? ["BytePlus"]
						: ["receives each complete link, including the signed query"]),
					`5 seconds · 24 fps · Audio ${flash || fast ? "on" : "off"}`,
					"estimated token deposit",
					seedanceText
						? "one submission with no uploads or retries"
						: "Clip count unknown, zero submission retries, zero new uploads",
					"backup link for the same clip",
					"Fallback may be available on eligible accounts and regions. Its availability and price are unknown.",
					...(seedanceText ? [] : ["20 minutes per round"]),
					...(flash
						? [
								"Adaptive · ToAPIs chooses",
								"ToAPIs does not state how many clips this model returns.",
								"30 seconds",
								"64 MiB",
							]
						: [
								"15 seconds",
								"2026-12-09",
								"8159090",
								seedanceText
									? "offline on Seedance 2 Standard"
									: "Seedance 2 Standard with starting and ending frames",
								fast ? "Seed 0 selected" : "Seed unset",
								fast ? "Watermark is off" : "Watermark unset",
							]),
				])
					await expect(panel).toContainText(text, { useInnerText: true });
			} else if (max) {
				await expectVideoOutput(panel, automatic ? "768P" : "1080P · 16:9");
				await expect(panel.locator("pre")).not.toBeVisible();
				for (const text of [
					`Prompt expansion set to ${expansion}`,
					"MiniMax-Hailuo-02",
					"not tested individually",
					"nested extra object",
					"second review",
					"disable_nsfw as false",
					automatic ? "2026-12-14" : "2026-12-09",
				]) {
					await expect(panel.getByText(text, { exact: false }).first()).toBeVisible();
				}
			} else if (!magi) {
				await expectVideoOutput(panel, vidu ? `${tier} · ${ratio}` : kling ? "Mode std" : "768p");
				for (const text of [
					...(vidu && frames.length
						? [
								`viduq3-pro · 5 seconds · audio on · ${frames.length} frame`,
								"Seed unset",
								"Vidu Q3 Pro is the offline representative",
								"4580b5c",
								"does not specify whether the requested ratio or starting image sets the shape",
								tier === "540p" ? "2:7 and 7:2" : "3:8 and 8:3",
								"ToAPIs receives the full links",
								"a charged job untracked",
								"disable_nsfw: false",
							]
						: vidu
							? ["Seed unset", "Vidu Q3 Pro", "4580b5c", "disable_nsfw: false"]
							: kling
								? [
										`kling-v3 · ${operation} · 5 seconds`,
										"This mode requests 720p.",
										"Siluet infers automatic framing",
										"Audio is off",
										"Sound rate",
										"Watermark is off",
										"disable_nsfw: false",
										"Siluet expects one clip",
										"ab1fdbf",
									]
								: [
										"MiniMax-H3 Standard",
										"ToAPIs automatically follows the input shape",
										"82b777c",
									]),
					vidu ? "16 seconds" : "15 seconds",
					"64 MiB",
					vidu && !frames.length ? "2026-12-09" : "2026-12-14",
					"api.toapis.com",
					"1 potentially billable submission",
				]) {
					await expect(panel.getByText(text, { exact: false }).first()).toBeVisible();
				}
				await expect(panel).not.toContainText(/×|margin|dimensions|starting frame sets/i);
				if (kling)
					await expect(panel.getByText(`Prompt: ${prompt}`, { exact: true })).toBeVisible();
				else if (frames.length) await expect(panel).not.toContainText(prompt);
				if (vidu) {
					await expect(panel.locator("pre")).not.toBeVisible();
					await expect(panel).toContainText(
						audioType ? `Audio type ${audioType} (` : `Movement amplitude ${movement}.`,
					);
					await expect(panel).toContainText("MiniMax-Hailuo-02");
					await expect(panel).toContainText("not tested individually");
				}
				if (kling && frames.length === 2)
					await expect(panel).toContainText("pair example uses pro");
				if (frames.length === 2) await expect(panel).toContainText("matching shapes");
			} else {
				await expect(panel).toContainText("MAGI-2 is the offline ToAPIs representative");
				await expect(panel).toContainText("30 seconds");
				await expectVideoOutput(panel, `1080p · ${ratio}`);
				await expect(panel).not.toContainText(
					/label suggests|dimensions are unknown|does not (state|specify) the dimensions/i,
				);
				await expect(panel).toContainText("same billing rules apply to all modes");
				await expect(panel).toContainText("eligibility for model fallback are unknown");
				await expect(panel).not.toContainText("enables its fallback");
				await expect(panel).toContainText("28e6d67");
			}
			await expect(panel).toContainText("If it returns more than one, Siluet saves none.");
			if (frames.length) {
				await expect(panel.getByRole("list", { name: "Frames" }).getByRole("listitem")).toHaveText(
					labels,
				);
				if (magi) await expect(panel).toContainText(matchStart);
			}
			if (kling) {
				await expect(panel.locator("pre")).not.toBeVisible();
				await expect(panel).toContainText("Prompt adherence 0.6789.");
				await expect(
					panel.getByText("Negative prompt: Avoid flares <<<image_2>>> [URL hidden]"),
				).toBeVisible();
				expect(JSON.stringify(reply)).not.toMatch(/notes\.example|private-glare/);
			}
			const roles = frames.map((url, i) => ({ url, role: i === 0 ? "first_frame" : "last_frame" }));
			const outgoing = !magi
				? {
						model,
						prompt,
						...options,
						disable_nsfw: false,
						...(grok && { video_generation_mode: "first_frame_image_to_video" }),
						...(seedance2 && { return_last_frame: false }),
						...(flash && {
							video_operation: "generate",
							aspect_ratio: "adaptive",
							output_format: "mp4",
							return_last_frame: false,
						}),
						...(vidu && {
							metadata: audioType ? { audio_type: audioType } : { movement_amplitude: movement },
						}),
						...(max && { metadata: { extra: { prompt_expansion_mode: expansion } } }),
						...(kling && { metadata: { cfg_scale: 0.6789, negative_prompt: klingNegative } }),
						...(klingFlash && { resolution: "720p", dynamic_range: "sdr" }),
					}
				: {
						model,
						prompt,
						video_generation_mode: frames.length ? "first_frame_image_to_video" : "text_to_video",
						duration: 5,
						resolution: "1080p",
						aspect_ratio: ratio,
						generate_audio: true,
					};
			expect(reply.preview).toEqual({
				...outgoing,
				...(seedanceText && { prompt: "[Prompt hidden]" }),
				...(hailuo
					? {
							prompt: "[Prompt hidden]",
							image_urls: [expect.stringMatching(/Starting frame/)],
							...(hailuoPair && {
								metadata: {
									prompt_optimizer: false,
									last_frame_image: expect.stringMatching(/Ending frame/),
								},
							}),
						}
					: vidu
						? frames.length && { prompt: "[Prompt hidden]", image_urls: labels }
						: grok
							? { prompt: "[Prompt hidden]", image: labels[0], last_frame: labels[1] }
							: { client_business_id: "[Siluet assigns a correlation ID at Queue]" }),
				...(kling && {
					metadata: { cfg_scale: 0.6789, negative_prompt: "[Negative prompt hidden]" },
				}),
				...(omni && {
					prompt: expect.any(String),
					metadata: {
						negative_prompt: expect.any(String),
						image_list: [
							{ image_url: expect.stringMatching(/Starting frame/i), type: "first_frame" },
							{ image_url: expect.stringMatching(/Ending frame/i), type: "end_frame" },
						],
					},
				}),
				...(usesRoles
					? {
							prompt: "[Prompt hidden]",
							image_with_roles: roles.map(({ role }, i) => ({ role, url: labels[i] })),
						}
					: magi && frames.length && { image_urls: ["[Starting frame URL hidden]"] }),
				...(magi && frames.length === 2 && { last_frame_url: "[Ending frame URL hidden]" }),
			});
			const risk = panel.getByRole("checkbox", {
				name: /ToAPIs allows only the fields listed for MAGI-2/,
			});
			const total = panel.getByRole("checkbox", { name: "I accept the unknown total charge." });
			const saveRisk = panel.getByRole("checkbox", { name: /I accept Gallery’s Save limits/ });
			if (seedanceText) {
				await expect(total).not.toBeChecked();
				await expect(saveRisk).not.toBeChecked();
				await total.check();
				await expect(queue).toBeDisabled();
				await saveRisk.check();
			} else if (!magi) {
				await expect(panel.getByRole("checkbox")).toHaveCount(1);
				await expect(consent).not.toBeChecked();
				await expect(queue).toBeDisabled();
				if (vidu) await consent.press("Space");
				else await consent.check();
			} else {
				await expect(risk).not.toBeChecked();
				await expect(total).not.toBeChecked();
				await total.check();
				await expect(queue).toBeDisabled();
				await total.uncheck();
				await risk.check();
				await expect(queue).toBeDisabled();
				await total.check();
			}
			await expect(queue).toBeEnabled();
			const accepted = {
				...input,
				batch: { ...input.batch, terms: reply.batch.terms, acceptUploadCost: false },
				token: reply.token,
				acceptUnknown: true,
				...(magi && { acknowledgeD4: true }),
				...(seedanceText && { acceptTerms: true }),
			};
			const invalidClaims = seedanceText
				? [{ acceptUnknown: false }, { acceptTerms: false }]
				: hasNegativePrompt
					? [
							{
								draft: {
									...input.draft,
									options: { ...input.draft.options, "metadata.negative_prompt": "No mist" },
								},
							},
						]
					: hailuoPair
						? [
								{ acceptUnknown: false },
								{
									draft: {
										...input.draft,
										options: { ...input.draft.options, resolution: "1080P" },
									},
								},
								{ draft: { ...input.draft, frames: [first, last.replace("https:", "http:")] } },
							]
						: operation === "text-to-video" && magi
							? [{ acceptUnknown: false }, { acknowledgeD4: undefined }]
							: [];
			for (const change of invalidClaims) {
				const refused = await ownerRequest(page).post(`${origin}/video/queue`, {
					headers: { origin },
					data: { ...accepted, ...change },
				});
				expect(refused.status()).toBe(400);
				expect(await refused.json()).toEqual({ error: "invalid" });
			}
			expect(provider.bodies).toEqual([]);
			if (reviewOnly) {
				await expect(panel).toContainText("not tested individually");
				await page.getByRole("radio", { name: "3:4", exact: true }).check();
				await expect(reviewButton).toBeEnabled();
				await expect(risk).not.toBeVisible();
				await expect(total).not.toBeVisible();
				await expect(queue).not.toBeVisible();
				expect(external).toEqual([]);
				return;
			}
			const queuing = page.waitForResponse("**/video/queue");
			await queue.click();
			const queued = await queuing;
			expect(queued.ok()).toBe(true);
			expect(queued.request().postDataJSON()).toEqual(accepted);
			const { jobId } = await queued.json();
			await viewQueuedJob(page, jobId);
			const job = page.locator(`#job-${jobId}`);
			const transferRequests = () =>
				provider.requests.filter(
					({ path }) => !["/toapis/models", "/toapis/video-models"].includes(path),
				);
			const submit = { path: "/toapis/video-submit", method: "POST", key };
			const lookup = { path: `/toapis/video-status/siluet-${jobId}`, method: "GET", key };
			if (klingFlash) {
				await expect(job.getByText("May have been submitted", { exact: true })).toBeVisible();
				const check = job.getByRole("button", { name: "Check submission", exact: true });
				await expect(check).toBeEnabled({ timeout: 30_000 });
				expect(transferRequests()).toEqual([submit]);
				const checkingSubmission = page.waitForResponse(
					(response) =>
						response.request().method() === "POST" &&
						new URL(response.url()).searchParams.has("/lookup"),
				);
				await check.click();
				expect((await checkingSubmission).ok()).toBe(true);
				expect(transferRequests()).toEqual([submit, lookup]);
				await expect(check).toHaveCount(0);
			}
			await expect(job.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
				"href",
				`/gallery/${jobId}`,
				{ timeout: 30_000 },
			);
			if (vidu && frames.length)
				await expect(job).not.toContainText(/fallback pricing|standard route/i);
			expect(provider.bodies).toEqual([
				{
					...outgoing,
					...(omni && {
						metadata: {
							negative_prompt: omniNegative,
							image_list: [
								{ image_url: httpStart, type: "first_frame" },
								{ image_url: last, type: "end_frame" },
							],
						},
					}),
					...(usesRoles
						? { image_with_roles: roles }
						: magi && frames.length && { image_urls: [first], last_frame_url: last }),
					...(hailuo
						? {
								image_urls: [first],
								...(hailuoPair && {
									metadata: { prompt_optimizer: false, last_frame_image: last },
								}),
							}
						: vidu
							? frames.length && { image_urls: frames }
							: grok
								? { image: httpStart, last_frame: last }
								: { client_business_id: `siluet-${jobId}` }),
				},
			]);
			expect(await page.content()).not.toMatch(privateData);
			expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
				privateData,
			);
			if (max || vidu || flash || seedance2 || hailuo || grok || klingFlash || hasNegativePrompt) {
				const privateSettings =
					/audio_type|Audio type|speech_only|sound-effect_only|movement_amplitude|Movement amplitude|prompt_expansion_mode|Prompt expansion (set|omitted)|prompt_optimizer|Optimize prompt|last_frame_image/;
				const report = await ownerRequest(page).get(
					`${origin}/settings/diagnostics/__data.json?job=${jobId}&report=latest`,
				);
				expect(report.ok()).toBe(true);
				await expect(job).not.toContainText(privateSettings);
				for (const text of [server.diagnostics(), await report.text()]) {
					expect(text).not.toMatch(privateData);
					expect(text).not.toMatch(privateSettings);
					expect(text).not.toContain(prompt);
					if (kling) expect(text).not.toMatch(/Avoid flares|private-glare/);
					if (omni) expect(text).not.toMatch(/moonlit reeds|silver sparks|private-negative/);
				}
			}
			await server.stop();
			const diagnostics = server.diagnostics();
			server = undefined;
			expect(diagnostics).not.toMatch(privateData);
			for (const name of await readdir(directory)) {
				if (/^(studio|diagnostics)\.db/.test(name))
					expect(await readFile(join(directory, name), "latin1")).not.toMatch(privateData);
			}

			const outbound = provider.requests.length;
			provider.goOffline();
			server = await startStudio(directory, port, false, env);
			await page.goto(`${origin}/gallery/${jobId}`);
			expect(await page.content()).not.toMatch(privateData);
			const video = await loadSavedVideo(page);
			await expect(video).toBeVisible();
			if (browserName === "firefox" && !(await playsH264(video))) {
				await expect(
					page.getByText("This browser can't play this video.", { exact: false }),
				).toBeVisible();
			} else {
				await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration)).toBe(2);
				await playAfterSeek(video, 1);
			}
			const download = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download video", exact: true }).click();
			expect(await readFile(await (await download).path())).toEqual(bytes);
			expect(provider.requests).toHaveLength(outbound);
			expect(external).toEqual([]);
			expect(transferRequests()).toEqual([
				submit,
				...(klingFlash ? [lookup] : []),
				{ path: "/toapis/video-status/frame_clip", method: "GET", key },
				{ path: "/media/video", method: "GET", key: null },
			]);
		} finally {
			await server?.stop();
			await provider.stop();
			await rm(scratch, { recursive: true, force: true });
		}
	});
}

for (const model of [
	"grok-video-1.5",
	"kling-v3",
	"kling-v3-omni",
	"MiniMax-H3-Max",
	"seedance-2-5-flash",
	"seedance-2",
]) {
	test(`${model} Run again restores only the reviewed settings after refusal`, async ({ page }) => {
		await checkRefusedVideo(page, model);
	});
}

async function standardTextRates(cacheHome: string) {
	const model = "seedance-2";
	await writeReviewPricing(
		cacheHome,
		0,
		undefined,
		{},
		toapisFeed({
			...toapisSnapshot,
			models: {
				...toapisSnapshot.models,
				[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
			},
			rates: [
				...toapisSnapshot.rates,
				...[
					["1080p", "3.45"],
					["720p", "2.34"],
				].map(([resolution, usd]) => ({
					model,
					usd,
					tier: { resolution, duration: "5s", has_video_input: "false" },
				})),
			],
		}),
	);
}

async function checkStandardTiers(page: Page) {
	const tier = page.getByRole("combobox", { name: "Resolution" });
	const high = tier.locator('option[value="1080p"]');
	const duration = page.getByLabel("Duration (seconds)", { exact: true });
	const adaptive = page.getByRole("radio", { name: /^adaptive$/i });
	const fixed = page.getByRole("radio", { name: "16:9", exact: true });
	const review = page.getByRole("button", { name: "Review request" });
	const panel = page.getByRole("region", { name: "Review", exact: true });
	const approve = async (rate: string) => {
		await review.click();
		await expect(panel).toContainText(`$${rate} per million total tokens`);
		await expect(panel.getByRole("checkbox")).toHaveCount(2);
		for (const checkbox of await panel.getByRole("checkbox").all()) {
			await expect(checkbox).not.toBeChecked();
			await checkbox.check();
		}
	};
	await expect(tier).toHaveValue("1080p");
	await approve("3.45");
	await adaptive.check();
	await expect(page.getByText(/Resolution changed from 1080p to 720p/)).toBeVisible();
	await expect(tier).toHaveValue("720p");
	await expect(high).toBeDisabled();
	await approve("2.34");
	await fixed.check();
	await expect(tier).toHaveValue("720p");
	await tier.selectOption("1080p");
	await approve("3.45");
	await duration.selectOption("-1");
	await review.click();
	await expect(panel.locator("details").filter({ hasText: "Outgoing request" })).toHaveJSProperty(
		"open",
		false,
	);
	await expect(panel).toContainText("15 seconds, the upstream model's documented maximum");
	await expect(panel).toContainText("Siluet uses BytePlus sizes");
	await expect(panel).not.toContainText(/per million total tokens|428,544|927,408/);
	await adaptive.check();
	await expect(tier).toHaveValue("720p");
	await expect(duration).toHaveValue("-1");
	await fixed.check();
	await expect(duration).toHaveValue("-1");
	await duration.selectOption("5");
}

for (const [model, edition] of [
	["seedance-2-5-flash", "2.5 Flash"],
	["seedance-2-fast", "2 Fast"],
	["seedance-2", "2 Standard"],
])
	test(`Seedance ${edition} text Smart and Adaptive restore without approval and stay out of frames`, async ({
		page,
	}) => {
		await checkRefusedVideo(page, model, true);
	});

async function checkRefusedVideo(page: Page, model: string, text = false) {
	const flash = model === "seedance-2-5-flash";
	const standardText = text && model === "seedance-2";
	const separateApprovals = text && !flash;
	const grok = model === "grok-video-1.5";
	const omni = model === "kling-v3-omni";
	const kling = model === "kling-v3";
	const frameRefusal = grok || kling || omni || (!text && model === "seedance-2");
	const initial = grok || omni || flash ? httpStart : first;
	const h3 = model === "MiniMax-H3-Max";
	const setting = h3 ? "balanced" : "480p";
	const scratch = await createOwnerDirectory();
	const posts: unknown[] = [];
	const provider = startProviderFixtures(async (request, path) => {
		if (path === "/toapis/video-models")
			return Response.json({
				success: true,
				object: "list",
				data: (text
					? ["seedance-2", "seedance-2-fast", "seedance-2-mini", "seedance-2-5-flash"]
					: [model]
				).map((id) => ({ id })),
			});
		if (path !== "/toapis/video-submit") return null;
		posts.push(await request.json());
		const code = frameRefusal ? "invalid_private_assets" : "invalid_request";
		return Response.json({ error: { code, message: "Request refused" } }, { status: 400 });
	});
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		const directory = join(scratch, "studio");
		await mkdir(directory, { mode: 0o700 });
		const env = { ...provider.env, XDG_CACHE_HOME: join(scratch, "cache") };
		if (standardText) await standardTextRates(env.XDG_CACHE_HOME);
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", key);
		await page.goto(`${origin}/settings/providers/toapis/models`);
		const checking = page.waitForResponse("**/providers/inventory");
		await page.getByRole("button", { name: "Check again: video models" }).click();
		expect((await checking).ok()).toBe(true);
		await page.goto(`${origin}/video`);
		const picker = page.getByLabel("Video model and provider");
		await picker.selectOption(`toapis:${model}`);
		await page
			.getByRole("radio", { name: text ? "Text to video" : "First and last frame", exact: true })
			.check();
		const control = page.getByRole("combobox", { name: h3 ? "Prompt expansion" : "Resolution" });
		const prompt = omni ? omniPrompt : "A glider over fields";
		const editor = page.getByRole("textbox", { name: "Prompt", exact: true });
		const start = page.getByRole("textbox", { name: "Starting frame" });
		const end = page.getByRole("textbox", { name: "Ending frame" });
		if (!text) {
			await start.fill(initial);
			await end.fill(last);
		}
		const adherence = page.getByLabel("Prompt adherence (optional)");
		const negative = page.getByRole("textbox", { name: "Negative prompt" });
		if (omni) await composeOmniPair(page, "direct");
		else if (kling) {
			await editor.fill(prompt);
			await adherence.fill("0");
			await negative.fill(` ${klingNegative} `);
		} else {
			await editor.fill(prompt);
			if (standardText) await checkStandardTiers(page);
			await control.selectOption(setting);
		}
		const duration = page.getByLabel("Duration (seconds)", { exact: true });
		const ratio = page.getByRole("radio", {
			name: omni ? omniOptions.aspect_ratio : "21:9",
			exact: true,
		});
		if (grok) {
			await duration.selectOption("6");
			await ratio.check();
		}
		const review = page.getByRole("button", { name: "Review request" });
		const adaptive = page.getByRole("radio", { name: /^adaptive$/i });
		if (text) {
			await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
			await adaptive.check();
			await expect(duration).toHaveValue("5");
			await duration.selectOption({ label: "Smart" });
		}
		await review.click();
		const consent = page.getByRole("checkbox", {
			name: separateApprovals
				? "I accept the unknown total charge."
				: "I accept the unknown price and Gallery Save limitations.",
		});
		const saveRisk = page.getByRole("checkbox", { name: /I accept Gallery’s Save limits/ });
		if (text) {
			const panel = page.getByRole("region", { name: "Review", exact: true });
			await expect(
				panel.getByText(
					flash
						? /Smart.*BytePlus.*30 seconds.*10%.*actual token/
						: /Smart.*BytePlus.*4–15.*15 seconds.*10%.*actual token/,
				),
			).toBeVisible();
			await expect(
				panel.getByText(
					/Siluet infers from BytePlus.*prompt.*480p.*992 px.*428,544 pixels.*ToAPIs.*guarantee/,
				),
			).toBeVisible();
			await expect(
				panel.locator("details").filter({ hasText: "Outgoing request" }),
			).toHaveJSProperty("open", false);
			await expect(panel.getByRole("checkbox")).toHaveCount(separateApprovals ? 2 : 1);
			await expect(consent).not.toBeChecked();
		}
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		if (separateApprovals) {
			await expect(saveRisk).not.toBeChecked();
			await saveRisk.check();
			await expect(queue).toBeDisabled();
		}
		await consent.check();
		await queue.click();
		await viewQueuedJob(page);
		if (frameRefusal)
			await expect(
				page.getByText("ToAPIs refused a frame before creating a task.", { exact: false }),
			).toBeVisible();
		const again = page.getByRole("link", { name: "Run again", exact: true });
		await expect(again).toBeVisible();
		if (kling || omni) {
			await server.stop();
			server = await startStudio(directory, port, false, env);
			await page.reload();
		}
		await again.click();
		await expect(picker).toHaveValue(`toapis:${model}`);
		if (kling) {
			await expect(negative).toHaveValue(klingNegative);
			await expect(adherence).toHaveValue("0");
		} else if (omni) {
			await expect(negative).toHaveValue(omniNegative);
			await expect(page.getByRole("combobox", { name: "Mode", exact: true })).toHaveValue(
				omniOptions.mode,
			);
			await expect(page.getByLabel("Audio", { exact: true })).toBeChecked();
			await expect(page.getByLabel("Watermark", { exact: true })).toBeChecked();
		} else await expect(control).toHaveValue(setting);
		if (grok || omni) {
			await expect(duration).toHaveValue(omni ? String(omniOptions.duration) : "6");
			await expect(ratio).toBeChecked();
		}
		await expect(editor).toHaveValue(prompt);
		if (!text) {
			await expect(start).toHaveValue("");
			await expect(end).toHaveValue("");
			await expect(review).toBeDisabled();
		}
		await expect(consent).toHaveCount(0);
		expect(await page.content()).not.toMatch(privateData);
		if (!text) {
			await start.fill(initial);
			await end.fill(last);
		}
		await review.click();
		if (separateApprovals) await expect(saveRisk).not.toBeChecked();
		await expect(consent).toBeVisible();
		await expect(consent).not.toBeChecked();
		await expect(queue).toBeDisabled();
		if (text) {
			await expect(duration).toHaveValue("-1");
			await expect(adaptive).toBeChecked();
			expect(posts[0]).toMatchObject({ model, duration: -1, aspect_ratio: "adaptive" });
			if (separateApprovals) await saveRisk.check();
			await consent.check();
			await ratio.check();
			await expect(consent).toHaveCount(0);
			await adaptive.check();
			await review.click();
			if (separateApprovals) await expect(saveRisk).not.toBeChecked();
			await expect(consent).not.toBeChecked();
			await consent.check();
			await duration.selectOption("5");
			await expect(consent).toHaveCount(0);
			await duration.selectOption("-1");
			await picker.selectOption(standardText ? "toapis:seedance-2-fast" : "toapis:seedance-2");
			await expect(adaptive).not.toBeChecked();
			await expect(duration).toHaveValue("5");
			if (standardText) {
				await adaptive.check();
				await duration.selectOption("-1");
				await picker.selectOption("toapis:seedance-2-mini");
				await expect(adaptive).toHaveCount(0);
				await expect(duration).toHaveValue("10");
			}
			await picker.selectOption(`toapis:${model}`);
			await adaptive.check();
			await duration.selectOption("-1");
			await page.getByRole("radio", { name: "First and last frame", exact: true }).check();
			await expect(duration).toHaveValue("5");
			await expect(duration.locator("option[value='-1']")).toHaveCount(0);
			await expect(adaptive).toHaveCount(0);
		}
		if (h3) {
			await picker.selectOption("toapis:MiniMax-H3");
			await expect(control).toHaveCount(0);
			await picker.selectOption(`toapis:${model}`);
			await expect(control).toHaveValue("");
		}
		expect(posts).toHaveLength(1);
	} finally {
		await server?.stop();
		provider.stop();
		await rm(scratch, { recursive: true, force: true });
	}
}
