import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { poyoVideoProvider, task } from "../fixtures/poyo-video";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { happyWanClips } from "../fixtures/video/happywan";
import { fileIdentity, writeTextFrameClip } from "../fixtures/video/text-frame-mp4";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo, playAfterSeek, playsH264 } from "./saved-video-playback";
import { test } from "./studio-test";
import { expectVideoOutput } from "./video-output";

const audio = "https://sound.example.net/guide.mp3?sig=secret-link#track";
const first = "https://images.example.com/one.jpg?q=secret-link#one";
const other = "http://media.example.org/image.jpg?q=secret-link#two";

test("Poyo HappyWan changes how the closing link is sent and requires a fresh Review", async ({
	page,
}) => {
	const directory = await createOwnerDirectory();
	const sent: unknown[] = [];
	const submit = poyoVideoProvider(new Uint8Array(), sent);
	const fixture = startProviderFixtures(async (request, path) =>
		path === `/poyo/status/${task}`
			? Response.json({ code: 200, data: { task_id: task, status: "failed" } })
			: submit(request, path),
	);
	const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, env);
		const { origin } = server.origin;
		await claimOwner(page, server, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		await page.goto(`${origin}/video`);
		const model = page.getByLabel("Video model and provider");
		const pair = page.getByRole("radio", { name: "First and last frame" });
		const separate = page.getByRole("checkbox", { name: "Send the closing link separately" });
		await model.selectOption("happywan-prime");
		await pair.check();
		await separate.check();
		await model.selectOption("happywan");
		await expect(separate).toHaveCount(0);
		await pair.check();
		await expect(separate).not.toBeChecked();
		const prompt = "Follow the boat to shore";
		const editor = page.getByRole("textbox", { name: "Prompt", exact: true });
		await editor.fill(prompt);
		await page.getByRole("textbox", { name: "Starting frame" }).fill(first);
		await page.getByRole("textbox", { name: "Ending frame" }).fill(other);
		const request = page.getByRole("button", { name: "Review request" });
		const review = page.getByRole("region", { name: "Review", exact: true });
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		const safety = review.getByRole("checkbox", { name: /no enable_safety_checker field/ });
		const price = review.getByRole("checkbox", {
			name: "I accept the unknown price and Gallery Save limitations.",
		});
		const preview = review.locator("pre");
		await request.press("Enter");
		await expect(review.getByText("Poyo.ai receives both links together.")).toBeVisible();
		await expect(preview).toBeHidden();
		await safety.check();
		await price.check();
		await expect(queue).toBeEnabled();
		await separate.check();
		await expect(queue).toHaveCount(0);
		const reviewing = page.waitForResponse(`${origin}/video/review`);
		await request.press("Enter");
		expect(await (await reviewing).text()).not.toContain("secret-link");
		await expect(review.getByText("Poyo.ai receives the closing link separately.")).toBeVisible();
		await expect(preview).toBeHidden();
		await review.getByText("Outgoing request").click();
		expect(JSON.parse(await preview.innerText())).toMatchObject({
			input: {
				image_urls: ["[Starting frame URL hidden]"],
				last_frame_url: "[Ending frame URL hidden]",
			},
		});
		await expect(safety).not.toBeChecked();
		await expect(price).not.toBeChecked();
		await safety.check();
		await price.check();
		const queued = page.waitForResponse(`${origin}/video/queue`);
		await queue.press("Enter");
		expect((await queued).ok()).toBe(true);
		await expect
			.poll(() => sent)
			.toEqual([
				{
					model: "happywan",
					input: {
						prompt,
						duration: 5,
						resolution: "1080p",
						aspect_ratio: "16:9",
						generate_audio: true,
						return_last_frame: false,
						output_format: "mp4",
						image_urls: [first],
						last_frame_url: other,
						reference_task_type: "auto",
					},
				},
			]);
		await viewQueuedJob(page);
		await expect(page.getByRole("article")).toContainText("Job failed", { timeout: 25_000 });
		await page.getByRole("link", { name: "Run again", exact: true }).press("Enter");
		await expect(pair).toBeChecked();
		await expect(editor).toHaveValue(prompt);
		await expect(separate).not.toBeChecked();
		await expect(page.getByRole("textbox", { name: "Starting frame" })).toHaveValue("");
		await expect(page.getByRole("textbox", { name: "Ending frame" })).toHaveValue("");
		await expect(request).toBeDisabled();
	} finally {
		await server?.stop();
		await fixture.stop();
		for (const path of [directory, env.XDG_CACHE_HOME])
			await rm(path, { recursive: true, force: true });
	}
});

for (const mode of ["text", "references"])
	test(`Poyo HappyWan ${mode} signs both disclosures and reopens one saved MP4 offline`, async ({
		page,
		browserName,
	}) => {
		test.setTimeout(120_000);
		const scratch = await createOwnerDirectory();
		const directory = join(scratch, "studio");
		const file = join(scratch, "happywan.mp4");
		const sent: unknown[] = [];
		const respond = poyoVideoProvider(Bun.file(file), sent);
		let offline = false;
		const fixture = startProviderFixtures((request, path) =>
			offline ? new Response(null, { status: 503 }) : respond(request, path),
		);
		const env = { ...fixture.env, XDG_CACHE_HOME: await bundledPricingHome() };
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		const links =
			mode === "references"
				? Array.from({ length: 50 }, (_, i) =>
						i === 1
							? other
							: i < 3
								? first
								: `https://images.example.com/${i}.png?sig=secret-link#frame`,
					)
				: [];
		try {
			await mkdir(directory, { mode: 0o700 });
			const { bytes, sha256 } = await writeTextFrameClip(file, happyWanClips["16:9"], {
				interleave: true,
			});
			server = await startStudio(directory, "0", false, env);
			const { origin, port } = server.origin;
			const external: string[] = [];
			await page.route("**/*", (route) => {
				const url = new URL(route.request().url());
				if (url.origin === origin) return route.continue();
				external.push(url.origin);
				return route.abort();
			});
			await claimOwner(page, server, crypto.randomUUID());
			await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
			await page.goto(`${origin}/video`);
			await page.getByLabel("Video model and provider").selectOption("happywan");
			if (links.length) {
				await page.getByRole("radio", { name: "Guide with reference images" }).check();
				const group = page.getByRole("group", { name: "Reference images" });
				await expect(group.locator('input[type="file"]')).toHaveCount(0);
				for (const [i, link] of links.entries()) {
					if (i > 0)
						await group.getByRole("button", { name: "Add a reference image" }).press("Enter");
					await group
						.getByRole("textbox", { name: `Reference image ${i + 1} · prompt name Image${i + 1}` })
						.fill(link);
				}
				await expect(group.getByRole("button", { name: "Add a reference image" })).toHaveCount(0);
				const sound = page.getByRole("textbox", { name: /Reference audio 1 · prompt name Audio1/ });
				await sound.fill(first);
				await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
				await sound.fill(audio.padEnd(8193, "x"));
				await expect(sound).toHaveAttribute("aria-invalid", "true");
				await expect(sound).toHaveAccessibleDescription(/8,192/);
				await expect(group).not.toContainText("8,192");
				await expect(page.getByRole("button", { name: "Review request" })).toBeDisabled();
				await sound.fill(` ${audio} `);
				await expect(sound).toHaveAttribute("aria-invalid", "false");
				// Exercise the browser's aggregate bound with valid multibyte links.
				const images = group.getByRole("textbox");
				const long = `https://images.example.com/${"光".repeat(7800)}`;
				for (let i = 0; i < 23; i++) await images.nth(i).fill(long);
				await page.getByRole("button", { name: "Review request" }).press("Enter");
				await expect(page.getByText(/request exceeds 512 KiB/)).toBeVisible();
				await expect(images).toHaveCount(50);
				await expect(sound).toHaveValue(` ${audio} `);
				for (let i = 0; i < 23; i++) await images.nth(i).fill(links[i]);
			} else
				await page
					.getByRole("textbox", { name: "Prompt", exact: true })
					.fill("Sunrise over the lake");
			await expect(page.getByRole("radio", { name: "16:9" })).toBeChecked();
			await page.getByLabel("Duration (seconds)", { exact: true }).selectOption("45");
			await page.getByRole("checkbox", { name: "Generate audio" }).uncheck();
			const reviewing = page.waitForResponse(`${origin}/video/review`);
			await page.getByRole("button", { name: "Review request" }).press("Enter");
			expect(await (await reviewing).text()).not.toContain("secret-link");
			const review = page.getByRole("region", { name: "Review", exact: true });
			if (links.length) {
				await expect(
					review.getByText("1080p · 16:9 · 50 reference images · 1 audio reference"),
				).toBeVisible();
				await expect(
					review
						.getByRole("list", { name: "Reference images and optional audio" })
						.getByRole("listitem"),
				).toHaveText([
					...links.map((link, i) => `Reference image ${i + 1} · ${new URL(link).hostname}`),
					"Reference audio 1 · sound.example.net",
				]);
				await expect(review).toContainText("Image1 to Image50");
				await expect(review).toContainText("HappyWan Standard is verified with fixtures");
				for (const detail of [
					"Audio1 guides generation",
					"2–45 seconds",
					"15 MB",
					"requests a silent video",
					"image and audio guidance",
					"Reference audio 1 URL hidden",
					"Reference image 50 URL hidden",
				])
					await expect(review).toContainText(detail);
				await expect(review).toContainText("Siluet infers that this also applies on Poyo.ai.");
			} else await expectVideoOutput(review, "1080p · 16:9");
			await expect(review).toContainText("Alibaba Cloud lists 1,920 × 1,080 pixels");
			await expect(review).toContainText("Total unknown.");
			await expect(review).toContainText("32 credits per output second");
			const d4 = review.getByRole("checkbox", { name: /no enable_safety_checker field/ });
			const unknown = review.getByRole("checkbox", {
				name: "I accept the unknown price and Gallery Save limitations.",
			});
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await expect(unknown).not.toBeChecked();
			await expect(d4).not.toBeChecked();
			await d4.check();
			await expect(queue).toBeDisabled();
			await unknown.check();
			const endpoint = `${origin}/video/queue`;
			const queuing = page.waitForResponse(endpoint);
			await queue.press("Enter");
			const queued = await queuing;
			expect(queued.ok()).toBe(true);
			const receipt = queued.request().postDataBuffer();
			if (!receipt) throw new Error("Missing HappyWan Queue request");
			const { jobId } = await queued.json();
			expect(jobId[14]).toBe("7");
			await viewQueuedJob(page, jobId);
			await expect(page.getByLabel("Billing", { exact: true })).toContainText(
				"Poyo.ai publishes a rate per output second.",
			);
			const open = page.getByRole("link", { name: "Open saved video" });
			await expect(open).toBeVisible({ timeout: 25_000 });
			expect(await page.content()).not.toContain("secret-link");
			expect(server.diagnostics()).not.toMatch(
				/secret-link|sound\.example|images\.example|media\.example/,
			);
			if (links.length) {
				await expect(page.getByText(/Reference image 50 · Reference audio 1/)).toBeAttached();
				expect(await page.content()).not.toMatch(/sound\.example|images\.example|media\.example/);
			}
			await open.press("Enter");
			const gallery = `${origin}/gallery/${jobId}`;
			await expect(page).toHaveURL(gallery);
			expect([...new Set(fixture.requests.map(({ path }) => path))].sort()).toEqual([
				"/media/video",
				"/poyo/balance",
				`/poyo/status/${task}`,
				"/poyo/submit",
			]);
			offline = true;
			const count = fixture.requests.length;
			await server.stop();
			server = await startStudio(directory, port, false, env);
			const removed = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
				headers: { origin, accept: "text/html" },
				form: { provider: "poyo" },
			});
			expect(removed.ok()).toBe(true);
			const replay = await ownerRequest(page).post(endpoint, {
				headers: { origin, "content-type": "application/json" },
				data: receipt,
			});
			expect(await replay.json()).toEqual({ jobId });
			await page.goto(gallery);
			const video = await loadSavedVideo(page);
			if (browserName === "firefox" && !(await playsH264(video))) {
				await expect(
					page.getByText("This browser can't play this video.", { exact: false }),
				).toBeVisible();
			} else {
				await expect
					.poll(() =>
						video.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight, v.duration]),
					)
					.toEqual([1920, 1080, 45]);
				await playAfterSeek(video, 22.5);
			}
			const download = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download video", exact: true }).click();
			expect(await fileIdentity(await (await download).path())).toEqual({ bytes, sha256 });
			expect(sent).toEqual([
				{
					model: "happywan",
					input: {
						duration: 45,
						resolution: "1080p",
						aspect_ratio: "16:9",
						generate_audio: false,
						return_last_frame: false,
						output_format: "mp4",
						...(links.length
							? {
									reference_image_urls: links,
									reference_audio_urls: [audio],
									reference_task_type: "reference",
								}
							: { prompt: "Sunrise over the lake", reference_task_type: "auto" }),
					},
				},
			]);
			expect(fixture.requests).toHaveLength(count);
			expect(external).toEqual([]);
		} finally {
			await server?.stop();
			await fixture.stop();
			for (const path of [scratch, env.XDG_CACHE_HOME])
				await rm(path, { recursive: true, force: true });
		}
	});
