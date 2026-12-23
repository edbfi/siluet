// Seedance 2.5 Ext images, videos and audio on ToAPIs, from the keyboard to a saved clip that
// reopens offline after a restart. Provider replies are fixtures.
// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5-ext/generation
import { readFile, rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { writeReviewPricing } from "../fixtures/review-pricing";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";

const model = "seedance-2.5-ext";
const image = "https://images.example.com/heron.png?sig=private-image";
const clips = [1, 2].map((n) => `http://clips.example.org/${n}.mp4?sig=private-clip-${n}#t=1`);
const sound = "https://sounds.example.net/reeds.mp3?sig=private-sound";
const prompt = "The heron in image 1 moves as in video 1 to the rhythm of audio 1.";

test("ToAPIs seedance-2.5-ext queues an image, two videos and a sound once and reopens the saved clip", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "One engine covers this member's controls.");
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await createOwnerDirectory();
	const pricing = await writeReviewPricing(cacheHome, 30 * 24 * 60 * 60 - 180);
	const now = pricing.toapisExpiry - 120_000;
	const bytes = h264Aac();
	const sent: Record<string, unknown>[] = [];
	const provider = seedanceProvider(
		bytes,
		async (request) => {
			const body = await request.json();
			sent.push(body);
			return body.client_business_id;
		},
		model,
	);
	const fixture = startProviderFixtures((request, path) => provider(request, path));
	const env = {
		...fixture.env,
		XDG_CACHE_HOME: cacheHome,
		SILUET_TEST_PROVIDER_TIME: String(now),
	};
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		await page.clock.setFixedTime(new Date(now));
		server = await startStudio(directory, "0", false, env);
		const { origin, port } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
		await page.goto(`${origin}/video?model=toapis:${model}`);
		const mode = page.getByRole("radio", { name: "Guide with images, videos and audio" });
		await mode.press("Space");
		await expect(mode).toBeChecked();
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		const group = page.getByRole("group", { name: "Reference images, videos and audio" });
		const field = (name: string) => group.getByRole("textbox", { name, exact: true });
		const button = (name: string) => group.getByRole("button", { name, exact: true });
		const seconds = page.getByRole("combobox", { name: "Seconds", exact: true });
		const fifteen = seconds.getByRole("option", { name: "15", exact: true });
		const review = page.getByRole("button", { name: "Review request" });
		await expect(group.getByRole("textbox")).toHaveCount(0);
		await expect(group.locator('input[type="file"]')).toHaveCount(0);
		await expect(group).toHaveAccessibleDescription(
			/up to 30 images, 10 videos and 10 audio files.+Add a reference video or audio\./,
		);
		await expect(group).not.toContainText("Poyo.ai");
		await expect(seconds).toHaveValue("4");
		await expect(review).toBeDisabled();

		// Another operation starts its own list, and coming back starts this one again.
		await button("Add an audio reference").press("Enter");
		await page.getByRole("radio", { name: "Guide with reference images" }).check();
		await expect(page.getByRole("textbox", { name: "Reference image 1" })).toBeVisible();
		await expect(page.getByRole("textbox", { name: /^Reference/ })).toHaveCount(1);
		await mode.check();
		await expect(group.getByRole("textbox")).toHaveCount(0);

		// No request of this operation can last 15 seconds, so the page never offers it.
		await expect(fifteen).toBeDisabled();
		await seconds.selectOption("21");

		await button("Add an audio reference").press("Enter");
		await expect(field("Reference audio 1")).toBeFocused();
		await field("Reference audio 1").fill(sound);
		await expect(group).toContainText("Add an image or a video beside the audio.");
		await expect(review).toBeDisabled();
		await button("Add a reference video").press("Enter");
		await expect(field("Reference video 1")).toBeFocused();
		await field("Reference video 1").fill(clips[1]);
		await expect(review).toBeEnabled();

		// Each kind keeps its own order, whichever is added last.
		await button("Add a reference image").press("Enter");
		await expect(field("Reference image 1")).toBeFocused();
		await field("Reference image 1").fill(image.replace("https:", "http:"));
		await expect(field("Reference image 1")).toHaveAccessibleDescription(/public HTTPS URL/);
		await expect(field("Reference image 1")).toHaveAttribute("aria-invalid", "true");
		await field("Reference image 1").fill(clips[1].replace("http:", "https:"));
		await field("Reference video 1").fill(clips[1].replace("http:", "https:"));
		await expect(field("Reference video 1")).toHaveAccessibleDescription(
			/Use a different link for each kind of reference\./,
		);
		await expect(review).toBeDisabled();
		await field("Reference image 1").fill(image);
		await field("Reference video 1").fill(clips[1]);
		// The last field of a kind hands focus to its own Add button, beside the other kinds.
		for (const [kind, add, link] of [
			["image", "Add a reference image", image],
			["audio", "Add an audio reference", sound],
			["video", "Add a reference video", clips[1]],
		]) {
			await button(`Remove reference ${kind} 1`).press("Enter");
			await expect(button(add)).toBeFocused();
			await button(add).press("Enter");
			await field(`Reference ${kind} 1`).fill(link);
		}
		await button("Add a reference video").press("Enter");
		await expect(field("Reference video 2")).toBeFocused();
		await field("Reference video 2").fill(clips[0]);
		await button("Move up reference video 2").press("Enter");
		await expect(button("Move down reference video 1")).toBeFocused();
		await expect(group.getByRole("status")).toHaveText(
			"Reference video 2 moved to position 1 of 2.",
		);
		await expect(field("Reference video 1")).toHaveValue(clips[0]);
		await expect(button("Move down reference video 2")).toBeDisabled();
		await expect(button("Move up reference audio 1")).toBeDisabled();

		// Ten sounds fill their list and leave the others alone. Removing them keeps focus in the list.
		const addSound = button("Add an audio reference");
		for (let n = 2; n <= 10; n++) await addSound.press("Enter");
		await expect(addSound).toHaveCount(0);
		await expect(button("Add a reference video")).toBeVisible();
		for (let n = 10; n > 1; n--) await button(`Remove reference audio ${n}`).press("Enter");
		await expect(field("Reference audio 1")).toBeFocused();
		await expect(group.getByRole("textbox")).toHaveCount(4);
		await expect(field("Reference audio 1")).toHaveValue(sound);
		await page.getByRole("combobox", { name: "Size (aspect ratio)" }).selectOption("9:16");

		// Model access was never checked, so Review explains that and offers no Queue button.
		const panel = page.getByRole("region", { name: "Review", exact: true });
		const reviewed = () => page.waitForResponse("**/video/review");
		const promptField = page.getByRole("textbox", { name: "Prompt", exact: true });
		await promptField.fill(prompt.padEnd(512 * 1024));
		await review.press("Enter");
		await expect(panel).toContainText("This request exceeds 512 KiB.");
		await promptField.fill(prompt);
		const blocking = reviewed();
		await review.press("Enter");
		expect(await (await blocking).json()).toMatchObject({ inspection: true });
		await expect(panel.getByText("Reference audio 1 · sounds.example.net")).toBeVisible();
		await expect(panel.getByRole("button", { name: "Queue 1 request" })).toHaveCount(0);
		const reviewing = reviewed();
		await panel.getByRole("button", { name: "Check again: ToAPIs model access" }).press("Enter");
		const answer = await reviewing;
		expect(await answer.text()).not.toContain("private");
		expect((await answer.json()).blockers).toEqual([]);
		await expect(
			panel.getByRole("list", { name: "Reference images, videos and audio" }).getByRole("listitem"),
		).toHaveText([
			"Reference image 1 · images.example.com",
			"Reference video 1 · clips.example.org",
			"Reference video 2 · clips.example.org",
			"Reference audio 1 · sounds.example.net",
		]);
		await expect(panel).toContainText("Guide with images, videos and audio · ");
		await expect(panel).toContainText("21 seconds · 1 image, 2 videos, 1 audio file.");
		await expect(panel).toContainText("no length, size or format for videos and audio");
		await expect(panel).toContainText(
			"from a new address, Siluet cannot tell it from a result and may save it as the result.",
		);
		await expect(panel).toContainText("ToAPIs gives no exact rate for this selection.");
		const queue = panel.getByRole("button", { name: "Queue 1 request" });
		const boxes = panel.getByRole("checkbox");
		await expect(boxes).toHaveCount(2);
		await expect(panel.getByLabel("I accept the unknown total charge.")).not.toBeChecked();
		await boxes.nth(0).press("Space");
		await expect(queue).toBeDisabled();
		await boxes.nth(1).press("Space");
		await page.route("**/video/queue", (route) => route.continue(), { times: 1 });
		const queuing = page.waitForResponse("**/video/queue");
		await queue.press("Enter");
		const queued = await queuing;
		expect(queued.ok()).toBe(true);
		const { jobId } = await queued.json();
		await viewQueuedJob(page, jobId);
		const job = page.locator(`#job-${jobId}`);
		await expect(job).toContainText(
			"Reference image 1 · Reference video 1 · Reference video 2 · Reference audio 1",
		);
		await expect(job.getByRole("link", { name: "Open saved video" })).toBeVisible({
			timeout: 25_000,
		});
		expect(await page.content()).not.toContain("private-");
		const body = {
			seconds: 21,
			size: "9:16",
			resolution: "720p",
			disable_nsfw: false,
			model,
			prompt,
			reference_images: [image],
			video_with_roles: clips.map((url) => ({ url, role: "reference_video" })),
			audio_with_roles: [{ url: sound, role: "reference_audio" }],
			client_business_id: `siluet-${jobId}`,
		};
		expect(sent).toEqual([body]);

		// Remove the key, restart and stop the provider. The claim replays and the clip is Siluet's copy.
		const removal = await ownerRequest(page).post(`${origin}/settings/providers/toapis?/remove`, {
			headers: { origin, "x-sveltekit-action": "true" },
			form: { provider: "toapis" },
		});
		expect(removal.ok()).toBe(true);
		await server.stop();
		server = await startStudio(directory, port, false, {
			...env,
			SILUET_TEST_PROVIDER_TIME: String(pricing.toapisExpiry + 1000),
		});
		const replay = await ownerRequest(page).post(`${origin}/video/queue`, {
			data: queued.request().postDataJSON(),
			headers: { origin },
		});
		expect(await replay.json()).toEqual({ jobId });
		fixture.stop();
		await page.goto(`${origin}/gallery/${jobId}`);
		await expect(await loadSavedVideo(page)).toBeVisible();
		const downloading = page.waitForEvent("download");
		await page.getByRole("link", { name: "Download video", exact: true }).click();
		expect(await readFile(await (await downloading).path())).toEqual(bytes);
		expect(sent).toEqual([body]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
		await rm(cacheHome, { recursive: true, force: true });
	}
});
