import { readFile, rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openInstallation } from "../../src/lib/server/db/installation";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { toapisFeed, toapisSnapshot } from "../fixtures/toapis-feed";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";

const model = "seedance-2-mini";

const frameHost = "mini-frames.example.com";
const frames = [
	{ url: `https://${frameHost}/start.png?sig=private-start`, role: "first_frame" },
	{ url: `https://${frameHost}/end.webp?sig=private-end#image`, role: "last_frame" },
] as const;
const imageReferences = [
	{ url: `https://${frameHost}/clock.png?sig=private-image`, role: "reference_image" },
	{ url: `https://${frameHost}/dial.webp?sig=private-dial#image`, role: "reference_image" },
] as const;
const videoReferences = [
	{ url: `https://${frameHost}/clock.mp4?sig=private-video#clip`, role: "reference_video" },
] as const;
const threeVideoReferences = [
	{
		url: "https://mini-first.example.com/private-jetty.mp4?sig=first-signed-token#first-position",
		role: "reference_video",
	},
	{
		url: "https://mini-second.example.net/private-cove.mov?sig=second-signed-token#second-position",
		role: "reference_video",
	},
	{
		url: "https://mini-third.example.org/private-bay.mp4?sig=third-signed-token#third-position",
		role: "reference_video",
	},
] as const;
// G11c: two ordered image links and two signed audio links on Mini's multimodal key.
const imageAudioReferences = [
	{
		url: "https://mini-guide.example.com/private-side.png?sig=second-token#side-position",
		role: "reference_image",
	},
	{
		url: "https://mini-guide.example.com/private-guide.png?sig=image-signed-token#image-position",
		role: "reference_image",
	},
	{
		url: "http://mini-song.example.org/private-song.mp3?sig=music-token#music-position",
		role: "reference_audio",
	},
	{
		url: "https://mini-rhythm.example.net/private-rhythm.wav?sig=audio-signed-token#audio-position",
		role: "reference_audio",
	},
] as const;
const imageAudioTerms =
	"I agree to send all complete reference links, including signed queries, to ToAPIs and accept Gallery's Save limits.";
const unknownTotalAcceptance = "I accept the unknown total charge.";
const singleVideoHint = "Refer to the video as video 1 in your prompt.";
const multipleVideoHint = "The ToAPIs guide gives ‘video 1’ as a prompt example.";
const priceAcceptance = "I accept the unknown price and Gallery Save limitations.";
const videoUrlError =
	"Enter one public HTTP or HTTPS video URL without credentials, up to 2,048 UTF-8 bytes.";
const modes = [
	{ operation: "text-to-video", label: "Text to video", frames: [] },
	{ operation: "first-frame-to-video", label: "Animate a still", frames: frames.slice(0, 1) },
	{ operation: "first-and-last-frame-to-video", label: "First and last frame", frames },
	{
		operation: "image-reference-to-video",
		label: "Guide with reference images",
		frames: [],
		references: imageReferences,
		wire: "image_with_roles",
	},
	{
		operation: "video-reference-to-video",
		label: "Guide with reference videos",
		frames: [],
		references: videoReferences,
		wire: "video_with_roles",
	},
] as const;

const multiVideoMode = { ...modes[4], references: threeVideoReferences } as const;
const selectedScalars = { seed: 0, watermark: false } as const;
const scalarTextMode = { ...modes[0], scalars: selectedScalars } as const;
const imageAudioMode = {
	operation: "multimodal-reference-to-video",
	label: "Guide with images and audio",
	frames: [],
	references: imageAudioReferences,
	scalars: selectedScalars,
} as const;
type Mode =
	(typeof modes)[number] | typeof multiVideoMode | typeof scalarTextMode | typeof imageAudioMode;

/** Add and reorder images while the audio stays in place. */
async function enterImageAudio(page: Page) {
	const group = page.getByRole("group", { name: "Reference images and audio", exact: true });
	const image = group.getByRole("textbox", { name: "Reference image", exact: true });
	const audio = group.getByRole("textbox", { name: "Audio reference", exact: true });
	const review = page.getByRole("button", { name: "Review request" });
	await expect(group.getByRole("textbox")).toHaveCount(2);
	await expect(group.getByRole("button", { name: "Attach WAV" })).toBeVisible();
	await expect(audio).toHaveAccessibleDescription(/WAV or MP3, 2–15 seconds and up to 15 MB/);
	await image.fill(imageAudioReferences[1].url.replace("https:", "http:"));
	await audio.fill(` ${imageAudioReferences[3].url} `);
	await expect(image).toHaveAccessibleDescription(/Reference image requires a public HTTPS URL/);
	await expect(review).toBeDisabled();
	await image.fill(imageAudioReferences[3].url);
	await expect(audio).toHaveAccessibleDescription(/Use a different link for the audio reference/);
	await expect(review).toBeDisabled();
	await image.fill(` ${imageAudioReferences[1].url} `);
	const add = group.getByRole("button", { name: "Add a reference image" });
	await add.click();
	const second = group.getByRole("textbox", { name: "Reference image 2" });
	await expect(second).toBeFocused();
	await expect(review).toBeDisabled();
	await second.fill(imageAudioReferences[0].url);
	await group.getByRole("button", { name: "Move up reference image 2" }).click();
	await expect(group.getByRole("button", { name: "Move down reference image 1" })).toBeFocused();
	await expect(second).toHaveValue(` ${imageAudioReferences[1].url} `);
	await expect(audio).toHaveValue(` ${imageAudioReferences[3].url} `);
	const addAudio = group.getByRole("button", { name: "Add an audio reference" });
	const wav = group.getByLabel("Attach WAV", { exact: true });
	await addAudio.click();
	const secondSound = group.getByRole("textbox", { name: "Audio reference 2" });
	await expect(secondSound).toBeFocused();
	await expect(wav).toBeDisabled();
	await expect(wav).toHaveAccessibleDescription(/Remove extra audio references/);
	await group.getByRole("button", { name: "Remove audio reference 2" }).click();
	const single = (await reviewRequest(page)).request().postDataJSON().draft;
	expect(single.referenceAudio).toBe(await audio.inputValue());
	expect(single).not.toHaveProperty("referenceAudioUrls");
	await addAudio.click();
	await secondSound.fill(imageAudioReferences[2].url);
	await addAudio.click();
	await expect(addAudio).toHaveCount(0);
	await expect(review).toBeDisabled();
	await group.getByRole("button", { name: "Remove audio reference 3" }).click();
	await expect(secondSound).toBeFocused();
	await group.getByRole("button", { name: "Move up audio reference 2" }).click();
	await expect(group.getByRole("button", { name: "Move down audio reference 1" })).toBeFocused();
	await expect(secondSound).toHaveValue(` ${imageAudioReferences[3].url} `);
	await expect(review).toBeEnabled();
	await expect(
		page.getByText("The ToAPIs guide suggests ‘image 1’ and ‘audio 1’ in prompts.", {
			exact: false,
		}),
	).toHaveCount(1);
	const tier = page.getByRole("combobox", { name: "Resolution" });
	await expect(tier.getByRole("option")).toHaveText(["480p", "720p"]);
	await expect(tier).toHaveValue("720p");
	await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
	const seed = page.getByRole("textbox", { name: "Seed (optional)", exact: true });
	const watermark = page.getByRole("combobox", { name: "Watermark", exact: true });
	await expect(seed).toHaveValue("");
	await expect(watermark).toHaveValue("unset");
	await seed.fill("0");
	await watermark.selectOption({ label: "Off" });
}

/** Both acceptances start unchecked, each alone leaves Queue disabled, and a new Review clears them. */
async function acceptImageAudio(page: Page) {
	const panel = page.getByRole("region", { name: "Review", exact: true });
	const terms = panel.getByRole("checkbox", { name: imageAudioTerms, exact: true });
	const total = panel.getByRole("checkbox", { name: unknownTotalAcceptance, exact: true });
	const queue = page.getByRole("button", { name: "Queue 1 request" });
	await expect(terms).not.toBeChecked();
	await expect(total).not.toBeChecked();
	await terms.check();
	await expect(queue).toBeDisabled();
	await terms.uncheck();
	await total.check();
	await expect(queue).toBeDisabled();
	await terms.check();
	await expect(queue).toBeEnabled();
	for (const name of ["Reference image 2", "Audio reference 2", "Seed (optional)", "Watermark"]) {
		const field = page.getByRole(name === "Watermark" ? "combobox" : "textbox", {
			name,
			exact: true,
		});
		const original = await field.inputValue();
		if (name === "Watermark") await field.selectOption({ label: "On" });
		else await field.fill(name === "Seed (optional)" ? "-1" : `${original.trim()}-changed`);
		await expect(queue).toHaveCount(0);
		await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("480p");
		await expect(page.getByRole("radio", { name: "9:16", exact: true })).toBeChecked();
		if (name === "Watermark") await field.selectOption(original);
		else await field.fill(original);
		const again = await reviewRequest(page);
		const reply = await again.json();
		expect(reply.acceptTerms).toBe(false);
		expect(reply.preview).toMatchObject(selectedScalars);
		await expect(terms).not.toBeChecked();
		await expect(total).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await terms.check();
		await total.check();
	}
	// Swapping repeated links must also retire an interrupted, unclaimed approval.
	const second = page.getByRole("textbox", { name: "Reference image 2", exact: true });
	const originalSecond = await second.inputValue();
	await second.fill(
		await page.getByRole("textbox", { name: "Reference image 1", exact: true }).inputValue(),
	);
	await reviewRequest(page);
	await terms.check();
	await total.check();
	await page.route("**/video/queue", (route) => route.abort(), { times: 1 });
	await queue.click();
	const retry = page.getByRole("button", { name: "Retry the interrupted request" });
	await expect(retry).toBeVisible();
	await page.route("**/owner/composer", (route) => route.abort(), { times: 2 });
	await page.getByRole("button", { name: "Move up reference image 2" }).click();
	let retries = 0;
	page.on("request", (request) => {
		if (request.url().endsWith("/video/queue")) retries++;
	});
	await retry.click();
	await expect(
		page.getByText("The retry could not be confirmed. Check Jobs before queuing."),
	).toBeVisible();
	expect(retries).toBe(0);
	await retry.click();
	await expect(
		page.getByText("The interrupted request was never queued. Nothing was sent."),
	).toBeVisible();
	await second.fill(originalSecond);
	await reviewRequest(page);
	await terms.check();
	await total.check();
}

async function reviewRequest(page: Page) {
	const reviewing = page.waitForResponse(
		(response) => new URL(response.url()).pathname === "/video/review",
	);
	await page.getByRole("button", { name: "Review request" }).click();
	const review = await reviewing;
	expect(review.ok()).toBe(true);
	return review;
}

async function enterTextScalars(page: Page) {
	const seed = page.getByRole("textbox", { name: "Seed (optional)", exact: true });
	const watermark = page.getByRole("combobox", { name: "Watermark", exact: true });
	const reviewButton = page.getByRole("button", { name: "Review request" });
	const reviewPanel = page.getByRole("region", { name: "Review", exact: true });
	const queue = page.getByRole("button", { name: "Queue 1 request" });
	const consent = reviewPanel.getByRole("checkbox", {
		name: priceAcceptance,
		exact: true,
	});
	await expect(seed).toHaveAttribute("inputmode", "text");
	await expect(seed).toHaveValue("");
	await expect(watermark).toHaveValue("unset");
	await expect(watermark.getByRole("option")).toHaveText(["Leave unset", "On", "Off"]);
	await expect(page.getByLabel("Duration (seconds)")).toHaveValue("10");
	await expect(page.getByRole("combobox", { name: "Resolution" })).toHaveValue("720p");
	await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
	await expect(page.getByRole("checkbox", { name: "Generate audio" })).toBeChecked();
	for (const text of ["-2", "4294967296", "0.5"]) {
		await seed.fill(text);
		await expect(seed).toHaveAttribute("aria-invalid", "true");
		await expect(seed).toHaveAccessibleDescription(/whole number seed from -1 to 4,294,967,295/);
		await expect(reviewButton).toBeDisabled();
	}
	await seed.fill("-1");
	await watermark.selectOption({ label: "On" });
	const on = await reviewRequest(page);
	expect(on.request().postDataJSON().draft.options).toMatchObject({ seed: -1, watermark: true });
	expect((await on.json()).preview).toMatchObject({ seed: -1, watermark: true });
	await expect(reviewPanel.getByText(/no repeatability guarantee/)).toBeVisible();
	await expect(reviewPanel.getByText(/no special meaning for seed -1/)).toBeVisible();
	await expect(reviewPanel.getByText(/does not document the watermark style/)).toBeVisible();
	await expect(consent).not.toBeChecked();
	await consent.check();
	await expect(queue).toBeEnabled();

	await watermark.selectOption({ label: "Off" });
	await expect(queue).toHaveCount(0);
	const off = await reviewRequest(page);
	expect((await off.json()).preview).toMatchObject({ seed: -1, watermark: false });
	await expect(reviewPanel.getByText(/does not document the watermark style/)).toHaveCount(0);
	await expect(consent).not.toBeChecked();
	await consent.check();
	await expect(queue).toBeEnabled();

	await watermark.selectOption({ label: "Leave unset" });
	await expect(queue).toHaveCount(0);
	await seed.fill("");
	const cleared = await reviewRequest(page);
	const clearedOptions = cleared.request().postDataJSON().draft.options;
	const { preview } = await cleared.json();
	for (const value of [clearedOptions, preview]) {
		expect(value).not.toHaveProperty("seed");
		expect(value).not.toHaveProperty("watermark");
	}
	await expect(reviewPanel.getByText("Seed unset.", { exact: true })).toBeVisible();
	await expect(reviewPanel.getByText(/watermark default unspecified/)).toBeVisible();
	await expect(consent).not.toBeChecked();
	await consent.check();
	await seed.fill(String(scalarTextMode.scalars.seed));
	await expect(queue).toHaveCount(0);
	await watermark.selectOption(String(scalarTextMode.scalars.watermark));
}

async function enterThreeVideoReferences(page: Page) {
	const add = page.getByRole("button", { name: "Add a reference video", exact: true });
	await add.press("Enter");
	const group = page.getByRole("group", { name: "Video references", exact: true });
	const slot = (number: number) =>
		group.getByRole("textbox", { name: `Video reference ${number}`, exact: true });
	await expect(slot(2)).toBeFocused();
	await group.getByRole("button", { name: "Remove video reference 2", exact: true }).press("Enter");
	await expect(page.getByRole("textbox", { name: "Video reference", exact: true })).toBeFocused();
	await add.press("Enter");
	await expect(slot(2)).toBeFocused();
	await add.press("Enter");
	await expect(slot(3)).toBeFocused();
	await expect(add).toHaveCount(0);
	await expect(group.getByRole("textbox")).toHaveCount(3);
	await slot(3).fill(` ${threeVideoReferences[2].url} `);
	// A blank or malformed middle slot keeps its index and blocks Review.
	const review = page.getByRole("button", { name: "Review request" });
	await expect(slot(2)).toHaveValue("");
	await expect(slot(2)).toHaveAttribute("aria-invalid", "true");
	await expect(slot(2)).toHaveAccessibleDescription(new RegExp(videoUrlError));
	await expect(group).toHaveAccessibleDescription(/Add 1 to 3 public video links/);
	await expect(review).toBeDisabled();
	await slot(2).fill(threeVideoReferences[1].url.replace("https:", "ftp:"));
	await expect(slot(2)).toHaveAccessibleDescription(new RegExp(videoUrlError));
	await expect(review).toBeDisabled();
	await slot(2).fill(` ${threeVideoReferences[1].url} `);
	await expect(slot(2)).not.toHaveAttribute("aria-invalid", "true");
	await expect(page.getByText(multipleVideoHint, { exact: true })).toHaveCount(1);
	await expect(page.getByText(singleVideoHint, { exact: true })).toHaveCount(0);

	await reviewRequest(page);
	const acceptance = page.getByRole("checkbox", { name: priceAcceptance, exact: true });
	await acceptance.check();
	const queue = page.getByRole("button", { name: "Queue 1 request" });
	await expect(queue).toBeEnabled();
	await group
		.getByRole("button", { name: "Move up video reference 2", exact: true })
		.press("Enter");
	await expect(group.getByRole("status")).toHaveText("Video reference 2 moved to position 1 of 3.");
	await expect(
		group.getByRole("button", { name: "Move down video reference 1", exact: true }),
	).toBeFocused();
	await expect(slot(1)).toHaveValue(` ${threeVideoReferences[1].url} `);
	await expect(slot(2)).toHaveValue(` ${threeVideoReferences[0].url} `);
	await expect(slot(3)).toHaveValue(` ${threeVideoReferences[2].url} `);
	await expect(queue).toHaveCount(0);
}

function expectPrivate(markers: readonly string[], ...surfaces: string[]) {
	for (const surface of surfaces) {
		for (const marker of markers) expect(surface).not.toContain(marker);
	}
}

async function miniJourney(page: Page, mode: Mode, outcome: "saved" | "failed" = "saved") {
	const enteredReferences = "references" in mode ? mode.references : [];
	const scalars = "scalars" in mode ? mode.scalars : undefined;
	const videoReference = mode.operation === "video-reference-to-video";
	const imageAudio = mode.operation === imageAudioMode.operation;
	const multipleVideos = videoReference && enteredReferences.length > 1;
	// These journeys check every link marker across Review, Jobs, storage and diagnostics.
	const deepPrivacy = multipleVideos || imageAudio;
	const references = multipleVideos
		? [threeVideoReferences[1], threeVideoReferences[0], threeVideoReferences[2]]
		: enteredReferences;
	const referenceUrls = references.map(({ url }) => new URL(url));
	const linkMarkers = referenceUrls.flatMap(({ pathname, searchParams, hash }) =>
		[pathname.slice(1), searchParams.get("sig") ?? "", hash.slice(1)].filter(Boolean),
	);
	const referenceHosts = referenceUrls.map(({ hostname }) => hostname);
	const privateMarkers = [...referenceHosts, ...linkMarkers];
	if (outcome === "failed")
		privateMarkers.push(
			"mini_fixture_asset_failure",
			"reference_media_unreadable",
			"Asset review echoed",
		);
	const browserDiagnostics: string[] = [];
	if (deepPrivacy) {
		page.on("console", (message) => browserDiagnostics.push(message.text()));
		page.on("pageerror", (error) => browserDiagnostics.push(error.message));
	}
	const rate = videoReference ? "3.14159" : imageAudio ? "1.23456" : "1.88806";
	const referenceLabels = imageAudio
		? ["Reference image 1", "Reference image 2", "Audio reference 1", "Audio reference 2"]
		: references.map((_, index) =>
				videoReference
					? `Video reference${multipleVideos ? ` ${index + 1}` : ""}`
					: `Reference image ${index + 1}`,
			);
	const referenceWire = imageAudio
		? { image_with_roles: references.slice(0, 2), audio_with_roles: references.slice(2) }
		: "wire" in mode
			? { [mode.wire]: references }
			: {};
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const pricingFeed = toapisFeed({
		...toapisSnapshot,
		models: {
			...toapisSnapshot.models,
			[model]: { ...toapisSnapshot.models["seedance-2-5"], source: model },
		},
		rates: [
			...toapisSnapshot.rates,
			{ model, tier: { resolution: "480p", has_video_input: "false" }, usd: "1.23456" },
			{ model, tier: { resolution: "720p", has_video_input: "false" }, usd: "1.88806" },
			{ model, tier: { resolution: "720p", has_video_input: "true" }, usd: "3.14159" },
		],
	});
	const nearExpiry = await writeReviewPricing(
		cacheHome,
		30 * 24 * 60 * 60 - 180,
		undefined,
		{},
		pricingFeed,
	);
	const fixtureTime = nearExpiry.toapisExpiry - 120_000;
	const bytes = h264Aac();
	// The exact Mini ID and these request values are documented in the Seedance 2 API reference.
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation
	const draft = {
		prompt: imageAudio
			? "Use image 1 and follow the rhythm of audio 1."
			: "A blue clock rotates slowly.",
		duration: 8,
		resolution: imageAudio ? "480p" : "720p",
		aspect_ratio: imageAudio ? "9:16" : "16:9",
	};
	const provider = seedanceProvider(
		bytes,
		async (request) => {
			const body = await request.json();
			expect(body).toEqual({
				model,
				...draft,
				client_business_id: expect.stringMatching(
					/^siluet-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
				),
				generate_audio: true,
				disable_nsfw: false,
				return_last_frame: false,
				...(mode.frames.length && { image_with_roles: mode.frames }),
				...referenceWire,
				...scalars,
			});
			return body.client_business_id;
		},
		model,
	);
	const fixture = startProviderFixtures((request, path) => {
		if (outcome === "failed" && path === "/toapis/video-status/clip_1")
			return Response.json({
				object: "generation.task",
				id: "clip_1",
				model,
				status: "failed",
				error: {
					code: "mini_fixture_asset_failure",
					reason: "reference_media_unreadable",
					message: `Asset review echoed ${references.map(({ url }) => url).join(" ")}`,
				},
				billing: { status: "pending" },
			});
		return provider(request, path);
	});
	const env = {
		...fixture.env,
		XDG_CACHE_HOME: cacheHome,
		SILUET_TEST_PROVIDER_TIME: String(fixtureTime),
	};
	const submissions = () => fixture.requests.filter(({ path }) => path === "/toapis/video-submit");
	const sourceHosts = new Set([frameHost, ...referenceHosts]);
	const browserReads: string[] = [];
	await page.route(
		(url) => sourceHosts.has(url.hostname),
		(route) => {
			browserReads.push(route.request().url());
			return route.abort();
		},
	);
	const expectNoSourceTraffic = () => {
		expect(browserReads).toEqual([]);
		expect(
			fixture.requests.filter(
				({ path }) => path === "/unexpected" || path.includes("upload") || path.startsWith("/dns/"),
			),
		).toEqual([]);
	};
	const expectPrivateJobs = async () => {
		expectPrivate(
			privateMarkers,
			await page.content(),
			browserDiagnostics.join("\n"),
			await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
		);
	};
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		await page.clock.setFixedTime(new Date(fixtureTime));
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		const settings = `${origin}/settings/providers`;
		await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
		await page.goto(`${settings}/toapis/models`);
		const checking = page.waitForResponse(
			(response) => new URL(response.url()).pathname === "/providers/inventory",
		);
		await page.getByRole("button", { name: "Check again: video models" }).click();
		expect((await checking).ok()).toBe(true);

		await page.goto(`${origin}/video?model=toapis:${model}`);
		await expect(page.getByLabel("Video model and provider")).toHaveValue(`toapis:${model}`);
		await page.goto(`${origin}/video`);
		const picker = page.getByLabel("Video model and provider");
		await expect(picker).toHaveValue("seedance-2-5");
		await expect(picker.locator(`option[value="${model}"]`)).toHaveCount(1);
		await expect(picker.locator(`option[value="toapis:${model}"]`)).toHaveCount(1);
		// The Poyo.ai picker offers the same model ID.
		await picker.selectOption(model);
		await expect(
			page.getByRole("heading", { name: `${model} · Poyo.ai`, exact: true }),
		).toBeVisible();
		await picker.selectOption("seedance-2-5");
		await page.getByRole("radio", { name: "First and last frame" }).check();
		await page
			.getByRole("textbox", { name: "Starting frame" })
			.fill("https://old.example.com/start.png");
		await page
			.getByRole("textbox", { name: "Ending frame" })
			.fill("https://old.example.com/end.png");
		await picker.selectOption(`toapis:${model}`);
		await expect(
			page.getByRole("heading", { name: `${model} · ToAPIs`, exact: true }),
		).toBeVisible();
		await expect(page.getByRole("radio", { name: "Text to video", exact: true })).toBeChecked();
		await expect(page.getByRole("textbox", { name: "Starting frame" })).toHaveCount(0);
		await expect(page.getByRole("textbox", { name: "Ending frame" })).toHaveCount(0);
		await page.getByRole("radio", { name: mode.label, exact: true }).check();
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(draft.prompt);
		if (mode.frames.length) {
			const starting = page.getByRole("textbox", { name: "Starting frame" });
			const ending = page.getByRole("textbox", { name: "Ending frame" });
			await expect(starting).toHaveValue("");
			await expect(ending).toHaveCount(mode.frames.length - 1);
			await expect(page.locator('input[type="file"]')).toHaveCount(
				mode.frames.length === 1 ? 1 : 0,
			);
			if (mode.frames.length === 2) {
				await expect(ending).toHaveValue("");
				const second = mode.frames[1];
				if (!second) throw new Error("Missing ending frame fixture");
				await ending.fill(second.url);
			}
			const [first] = mode.frames;
			if (!first) throw new Error("Missing first frame fixture");
			await starting.fill(first.url.replace("https:", "http:"));
			await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
			await starting.fill(` ${first.url} `);
			await expect(page.getByRole("radio", { name: "adaptive", exact: true })).toHaveCount(0);
		}
		if (references.length) {
			await expect(page.locator('input[type="file"]')).toHaveCount(imageAudio ? 1 : 0);
			await expect(page.getByRole("textbox", { name: "Starting frame" })).toHaveCount(0);
			await expect(page.getByLabel("Duration (seconds)")).toHaveValue("10");
			await expect(page.getByRole("radio", { name: "adaptive", exact: true })).toHaveCount(0);
			const first = enteredReferences[0];
			if (!first) throw new Error("Missing reference fixture");
			if (imageAudio) await enterImageAudio(page);
			const firstSlot = page.getByRole("textbox", {
				name: videoReference ? "Video reference" : "Reference image 1",
				exact: true,
			});
			if (!imageAudio) {
				await firstSlot.fill(first.url.replace("https:", videoReference ? "ftp:" : "http:"));
				await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
				await firstSlot.fill(` ${first.url} `);
			}
			if (imageAudio) {
				// The ordered references were filled above.
			} else if (videoReference) {
				await expect(
					page.getByRole("button", { name: "Add a reference video", exact: true }),
				).toBeVisible();
				await expect(page.getByText(singleVideoHint, { exact: true })).toHaveCount(1);
				if (multipleVideos) await enterThreeVideoReferences(page);
			} else {
				for (const [index, reference] of references.entries()) {
					if (index === 0) continue;
					await page.getByRole("button", { name: "Add a reference image" }).click();
					await page
						.getByRole("textbox", { name: referenceLabels[index], exact: true })
						.fill(` ${reference.url} `);
				}
				await expect(page.getByText(/Refer to images as image 1/)).toHaveCount(1);
			}
		}
		if (scalars && !imageAudio) await enterTextScalars(page);
		await page.getByLabel("Duration (seconds)").selectOption(String(draft.duration));
		await page.getByRole("combobox", { name: "Resolution" }).selectOption(draft.resolution);
		await page.getByRole("radio", { name: draft.aspect_ratio, exact: true }).check();
		await expect(page.getByRole("checkbox", { name: "Generate audio" })).toBeChecked();

		const review = await reviewRequest(page);
		const reply = await review.json();
		const { token, blockers, quote } = reply;
		const input = review.request().postDataJSON();
		const draftRequest = {
			...input,
			batch: { ...input.batch, terms: reply.batch.terms, acceptUploadCost: false },
		};
		if (scalars) {
			expect(input.draft.options).toMatchObject(scalars);
			expect(reply.preview).toMatchObject(scalars);
			await expect(page.getByText(/Seed 0 selected.*no repeatability guarantee/)).toBeVisible();
			await expect(page.getByText("Watermark is off.", { exact: true })).toBeVisible();
			await expect(
				page.getByText(/no special meaning|watermark default unspecified|watermark style/),
			).toHaveCount(0);
			await expect(page.getByText(/H\.264\/AAC MP4.*15 seconds.*1 second/)).toBeVisible();
		}
		if (mode.frames.length) {
			expect(reply.frames).toEqual([
				`Starting frame · ${frameHost}`,
				...(mode.frames.length === 2 ? [`Ending frame · ${frameHost}`] : []),
			]);
			const answer = JSON.stringify(reply);
			for (const secret of ["start.png", "end.webp", "private-start", "private-end", "#image"])
				expect(answer).not.toContain(secret);
		}
		if (references.length) {
			const hostLabels = referenceLabels.map(
				(label, index) => `${label} · ${referenceHosts[index]}`,
			);
			expect(reply.references).toEqual(hostLabels);
			await expect(
				page
					.getByRole("region", { name: "Review", exact: true })
					.getByRole("list", {
						name: imageAudio
							? "Reference images and audio"
							: videoReference
								? multipleVideos
									? "Video references"
									: "Video reference"
								: "Reference images",
						exact: true,
					})
					.getByRole("listitem"),
			).toHaveText(hostLabels);
			const answer = JSON.stringify(reply);
			const reviewMarkers = deepPrivacy
				? linkMarkers
				: referenceUrls.flatMap(({ pathname, search }) => [pathname, search.slice(1)]);
			expectPrivate(reviewMarkers, answer);
		}
		expect(token).toEqual(expect.any(String));
		expect(blockers).toEqual([]);
		expect(quote).toMatchObject({
			status: "unknown",
			reason: "token-usage-unknown",
			advertisedUnitRate: {
				usd: rate,
				unit: "million-total-tokens",
				sourceDate: nearExpiry.observedAt,
			},
		});
		expect(Date.parse(quote.advertisedUnitRate.expiresAt)).toBe(nearExpiry.toapisExpiry);
		const expiry = quote.advertisedUnitRate.expiresAt;
		await expect(page.locator(`time[datetime="${expiry}"]`)).toHaveText(
			`${expiry.slice(0, 19).replace("T", " ")} UTC`,
		);
		await expect(
			page.getByText(`ToAPIs listed ${model} for this key`, { exact: false }),
		).toBeVisible();
		await expect(
			page.getByText(`$${rate} per million total tokens`, { exact: false }),
		).toBeVisible();
		await expect(
			page.getByText("Total unknown. The total depends on token usage.", { exact: true }),
		).toBeVisible();
		await page.getByText("Outgoing request", { exact: true }).click();
		await expect(page.locator("pre").filter({ hasText: model })).toBeVisible();
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		if (scalars) {
			const preview = page.locator("pre").filter({ hasText: model });
			expect(JSON.parse((await preview.textContent()) ?? "{}")).toEqual(reply.preview);
			const refusals = [
				{ ...draftRequest, acceptUnknown: false },
				{
					...draftRequest,
					acceptUnknown: true,
					draft: {
						...draftRequest.draft,
						options: { ...draftRequest.draft.options, watermark: true },
					},
				},
			];
			for (const refusal of refusals) {
				const response = await ownerRequest(page).post(`${origin}/video/queue`, {
					headers: { origin },
					data: { ...refusal, token, ...(imageAudio && { acceptTerms: true }) },
				});
				expect(response.status()).toBe(400);
				expect(await response.json()).toEqual({ error: "invalid" });
			}
		}
		expect(submissions()).toHaveLength(0);
		if (mode.frames.length) {
			const preview = page.locator("pre").filter({ hasText: model });
			await expect(preview).toContainText(frameHost);
			await expect(preview).not.toContainText("private-");
			await expect(page.getByText("One clip, zero retries, zero new uploads")).toBeVisible();
			await expect(page.getByText(/Asset review can keep the task queued/)).toBeVisible();
			await expect(page.getByText(/1,920 px per edge and 2,073,600 total pixels/)).toBeVisible();
			await expect(page.getByText(/15 seconds.+1 second for container rounding/)).toBeVisible();
		} else if (references.length) {
			const preview = page.locator("pre").filter({ hasText: model });
			for (const hostname of referenceHosts) await expect(preview).not.toContainText(hostname);
			await expect(
				page.getByRole("link", { name: "Seedance 2 API reference · 2026-12-09" }),
			).toHaveAttribute(
				"href",
				"https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation",
			);
			await expect(page.getByText(/verified ToAPIs representative for/)).toBeVisible();
			if (videoReference)
				await expect(
					page.getByText(/ToAPIs does not document how it counts reference-video tokens/),
				).toBeVisible();
			if (imageAudio) {
				const reviewPanel = page.getByRole("region", { name: "Review", exact: true });
				for (const statement of [
					/ToAPIs retrieves the images and sounds from their links\./,
					/WAV or MP3, 2–15 seconds and up to 15 MB\. The platform has a separate 100 MiB/,
					/480p · 9:16 · 2 reference images · 2 audio references/,
					/does not guarantee which sounds will be heard/,
					/pre-authorizes an estimated token deposit at submission/,
					/disable_nsfw: false takes effect only for eligible accounts and regions/,
				])
					await expect(reviewPanel.getByText(statement)).toBeVisible();
				expectPrivate(linkMarkers, (await reviewPanel.textContent()) ?? "");
			}
			if (multipleVideos) {
				const reviewPanel = page.getByRole("region", { name: "Review", exact: true });
				await expect(
					reviewPanel.getByText(
						/Siluet sends the links in the displayed order\. ToAPIs does not specify how the model numbers them\./,
					),
				).toBeVisible();
				await expect(
					reviewPanel.getByText(
						/recommends at most 15 seconds of combined reference duration\. Siluet does not enforce this recommendation\./,
					),
				).toBeVisible();
				expectPrivate(linkMarkers, (await reviewPanel.textContent()) ?? "");
			}
			const hidden = referenceLabels.map((label, index) => ({
				role: references[index].role,
				url: `[${label} URL hidden]`,
			}));
			if (imageAudio) {
				expect(reply.preview.image_with_roles).toEqual(hidden.slice(0, 2));
				expect(reply.preview.audio_with_roles).toEqual(hidden.slice(2));
			} else {
				if (!("wire" in mode)) throw new Error("Missing reference wire.");
				expect(reply.preview[mode.wire]).toEqual(hidden);
				expect(JSON.parse((await preview.textContent()) ?? "{}")[mode.wire]).toEqual(hidden);
			}
			await expect(page.getByText(/1,920 px per edge and 2,073,600 total pixels/)).toBeVisible();
			const links = references.map(({ url }) => url);
			const changed = links.map((url, index) =>
				index === 0 ? url.replace("sig=", "sig=changed-") : url,
			);
			const mutations = [changed];
			if (imageAudio) mutations.push([links[0], links[1], links[3], links[2]]);
			if (multipleVideos)
				mutations.push([...links].reverse(), links.slice(1), [links[0], "", links[2]]);
			for (const references of mutations) {
				const refused = await ownerRequest(page).post(`${origin}/video/queue`, {
					headers: { origin },
					data: {
						...draftRequest,
						draft: {
							...draftRequest.draft,
							...(imageAudio
								? { references: references.slice(0, 2), referenceAudioUrls: references.slice(2) }
								: { references }),
						},
						token,
						acceptUnknown: true,
						...(imageAudio && { acceptTerms: true }),
					},
				});
				expect(refused.status()).toBe(400);
				expect(await refused.json()).toEqual({ error: "invalid" });
			}
			expect(submissions()).toHaveLength(0);
		} else {
			await expect(
				page.getByText("1 potentially billable submission", { exact: true }),
			).toBeVisible();
		}
		await expect(page.getByRole("region", { name: "Review", exact: true })).not.toContainText(
			/api call logs|retention|upstream processors|fetched copies|sharing the complete/i,
		);
		if (imageAudio) await acceptImageAudio(page);
		else
			await page
				.getByRole("checkbox", {
					name: priceAcceptance,
					exact: true,
				})
				.check();
		const retry = page.getByRole("button", { name: "Retry the interrupted request" });
		let claimedId: string | undefined;
		if (mode.operation === "first-frame-to-video") {
			// Lose the edit notification as well as the first Queue request.
			const seed = page.getByRole("textbox", { name: "Seed (optional)", exact: true });
			await page.route("**/video/queue", (route) => route.abort(), { times: 1 });
			await queue.click();
			await expect(retry).toBeVisible();
			await page.route("**/owner/composer", (route) => route.abort(), { times: 1 });
			await seed.fill("0");
			const refused = page.waitForResponse("**/video/queue");
			await retry.click();
			expect(await (await refused).json()).toMatchObject({ error: "stale" });
			expect(submissions()).toHaveLength(0);
			expectNoSourceTraffic();

			// This time the job is claimed, but the reply never reaches Studio.
			await seed.fill("");
			await reviewRequest(page);
			await page.getByRole("checkbox", { name: priceAcceptance, exact: true }).check();
			await page.route(
				"**/video/queue",
				async (route) => {
					const response = await route.fetch();
					claimedId = (await response.json()).jobId;
					await route.abort();
				},
				{ times: 1 },
			);
			await queue.click();
			await expect(retry).toBeVisible();
			expect(claimedId).toEqual(expect.any(String));
			await page.route("**/owner/composer", (route) => route.abort(), { times: 1 });
			await page
				.getByRole("combobox", { name: "Watermark", exact: true })
				.selectOption({ label: "On" });
		}
		const queuing = page.waitForResponse("**/video/queue");
		await (claimedId ? retry : queue).click();
		const queued = await queuing;
		expect(queued.ok()).toBe(true);
		const request = queued.request().postDataJSON();
		const { jobId } = await queued.json();
		if (claimedId) expect(jobId).toBe(claimedId);
		const jobs = `${origin}/jobs/${jobId}`;
		const job = page.locator(`#job-${jobId}`);
		await viewQueuedJob(page, jobId);
		await expect(
			job.getByText(outcome === "saved" ? "Completed" : "Job failed", { exact: true }),
		).toBeVisible({ timeout: 25_000 });
		if (deepPrivacy) {
			await expect(job.getByText(referenceLabels.join(" · "), { exact: true })).toBeVisible();
			await expectPrivateJobs();
		}
		const gallery = `${origin}/gallery/${jobId}`;
		const openSaved = job.getByRole("link", { name: "Open saved video" });
		if (outcome === "saved") {
			await openSaved.click();
			await expect(page).toHaveURL(gallery);
		} else {
			await expect(
				job.getByText("The provider reported that the job failed.", { exact: true }),
			).toBeVisible();
			await expect(job.getByText("Pending", { exact: true })).toBeVisible();
			await expect(job.getByText("Confirmed refund", { exact: true })).toHaveCount(0);
			await expect(openSaved).toHaveCount(0);
			expect(fixture.requests.filter(({ path }) => path === "/media/video")).toEqual([]);
		}
		expect(fixture.requests).toContainEqual({
			path: "/toapis/video-status/clip_1",
			method: "GET",
			key: providerFixtureKeys.restricted,
		});
		const expectedPost = {
			path: "/toapis/video-submit",
			method: "POST",
			key: providerFixtureKeys.restricted,
		};
		expect(submissions()).toEqual([expectedPost]);

		if (outcome === "saved") {
			const removal = await ownerRequest(page).post(`${settings}/toapis?/remove`, {
				headers: { origin, "x-sveltekit-action": "true" },
				form: { provider: "toapis" },
			});
			expect(removal.ok()).toBe(true);
			expect((await removal.json()).type).toBe("success");
		}
		const providerRequests = fixture.requests.length;
		await server.stop();
		const diagnostics = server.diagnostics();
		server = undefined;
		if (deepPrivacy) {
			const db = await openInstallation(directory);
			try {
				const rows = await db.use((tx) => tx.all(sql`SELECT * FROM image_job`));
				expect(rows).toMatchObject([{ id: jobId }]);
				expectPrivate(privateMarkers, diagnostics, JSON.stringify(rows));
			} finally {
				await db.close();
			}
		}
		expectNoSourceTraffic();
		if (outcome === "failed") return;

		// Resume after the quoted rate expires. Restarting at the original fixture time
		// would move the owner's clock behind its last recorded session activity.
		server = await startStudio(directory, port, false, {
			...env,
			SILUET_TEST_PROVIDER_TIME: String(nearExpiry.toapisExpiry + 1000),
		});
		const replay = await ownerRequest(page).post(`${origin}/video/queue`, {
			data: request,
			headers: { origin },
		});
		expect(replay.ok()).toBe(true);
		expect(await replay.json()).toEqual({ jobId });
		if (references.length) {
			await page.goto(jobs);
			await expect(job.getByText(referenceLabels.join(" · "), { exact: true })).toBeVisible();
			if (deepPrivacy) {
				await expectPrivateJobs();
			} else {
				await expect(page.locator("body")).not.toContainText(frameHost);
				expect(
					await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
				).not.toContain(frameHost);
			}
		}
		expect(fixture.requests).toHaveLength(providerRequests);
		if (deepPrivacy || scalars) await fixture.stop();
		await page.goto(gallery);
		await expect(await loadSavedVideo(page)).toBeVisible();
		const downloading = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).click();
		const file = await downloading;
		expect(file.suggestedFilename()).toBe(`siluet-video-${jobId.slice(0, 8)}.mp4`);
		expect(await readFile(await file.path())).toEqual(bytes);
		expect(fixture.requests).toHaveLength(providerRequests);
		expect(submissions()).toEqual([expectedPost]);
		expectNoSourceTraffic();
		if (deepPrivacy) expectPrivate(privateMarkers, server.diagnostics());
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
}

for (const mode of modes) {
	test(`ToAPIs Seedance 2 Mini queues one ${mode.operation} task and reopens its saved clip offline`, async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await miniJourney(page, mode);
	});
}

test("ToAPIs Seedance 2 Mini queues its reviewed seed and watermark and downloads the saved clip offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await miniJourney(page, scalarTextMode);
});

test("ToAPIs Seedance 2 Mini queues three reordered video references and reopens its saved clip offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await miniJourney(page, multiVideoMode);
});

test("ToAPIs Seedance 2 Mini keeps all three references private when the failed task echoes them", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await miniJourney(page, multiVideoMode, "failed");
});

test("ToAPIs Seedance 2 Mini queues ordered images and audio references and reopens its saved clip offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await miniJourney(page, imageAudioMode);
});
