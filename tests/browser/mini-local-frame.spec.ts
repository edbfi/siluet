import { readFile, rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import sharp from "sharp";
import { exifOrientation } from "../fixtures/local-image";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { seedanceProvider } from "../fixtures/seedance-provider";
import { h264Aac } from "../fixtures/video/mp4-boxes";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";

const model = "seedance-2-mini";
const prompt = "A paper pinwheel turns in the wind.";
const uploadedUrl = "https://mini-upload.example.net/private-frame?sig=upload-token#marker";

for (const format of ["jpeg", "png"] as const) {
	test(`Mini local ${format}: Review, one upload and video, Save and offline download`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const directory = await createOwnerDirectory();
		const video = h264Aac();
		const sends: string[] = [];
		let staged: Buffer | undefined;
		const provider = seedanceProvider(
			video,
			async (request) => {
				sends.push("generation");
				const body = await request.json();
				expect(body).toEqual({
					duration: 10,
					resolution: "720p",
					aspect_ratio: "16:9",
					generate_audio: true,
					disable_nsfw: false,
					return_last_frame: false,
					model,
					prompt,
					image_with_roles: [{ role: "first_frame", url: uploadedUrl }],
					client_business_id: expect.stringMatching(/^siluet-[a-f0-9-]{36}$/),
				});
				return body.client_business_id;
			},
			model,
		);
		const fixture = startProviderFixtures(async (request, path) => {
			if (path !== "/toapis/upload") return provider(request, path);
			sends.push("upload");
			const form = await request.formData();
			expect([...form.keys()]).toEqual(["file"]);
			const file = form.get("file");
			if (!(file instanceof File)) throw new Error("Missing multipart image.");
			const sent = Buffer.from(await file.arrayBuffer());
			expect(sent).toEqual(staged);
			expect(file.name).toBe(format === "jpeg" ? "reference.jpg" : "reference.png");
			expect(file.type).toBe(`image/${format}`);
			return Response.json({
				success: true,
				data: { id: "frame-upload", url: uploadedUrl, mime_type: file.type, size: file.size },
			});
		});
		let server: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			server = await startStudio(directory, "0", false, fixture.env);
			const { origin, port } = server.origin;
			await page.route(
				(url) => url.origin !== origin,
				(route) => route.abort(),
			);
			await claimOwner(page, server, crypto.randomUUID());
			await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
			await page.goto(`${origin}/settings/providers/toapis/models`);
			const inventory = page.waitForResponse((response) =>
				response.url().endsWith("/providers/inventory"),
			);
			await page.getByRole("button", { name: "Check again: video models" }).click();
			expect((await inventory).ok()).toBe(true);
			await page.goto(`${origin}/video?model=toapis:${model}`);
			await page.getByRole("radio", { name: "First and last frame" }).check();
			await expect(page.locator('input[type="file"]')).toHaveCount(0);
			await page.getByRole("radio", { name: "Animate a still" }).check();
			await page.getByRole("textbox", { name: "Prompt" }).fill(prompt);
			await expect(page.getByLabel("Ending frame file")).toHaveCount(0);
			const raw = await sharp({
				create: { width: 350, height: 300, channels: 3, background: "#286570" },
			})
				.toFormat(format)
				.toBuffer();
			const input =
				format === "jpeg"
					? Buffer.concat([raw.subarray(0, 2), exifOrientation(6), raw.subarray(2)])
					: raw;
			const baseline = fixture.requests.length;
			await page.getByLabel("Starting frame file").setInputFiles({
				name: `private-start.${format}`,
				mimeType: `image/${format}`,
				buffer: input,
			});
			await expect(page.getByText("Cleaned copy ready.")).toBeVisible();
			await expect(page.getByText("Slot 1 · First upload")).toBeVisible();
			await expect(page.getByRole("radio", { name: "16:9", exact: true })).toBeChecked();
			const reviewResponse = page.waitForResponse((response) =>
				response.url().endsWith("/video/file-review"),
			);
			await page.getByRole("button", { name: "Review request" }).press("Enter");
			const reviewed = await reviewResponse;
			expect(reviewed.ok()).toBe(true);
			const { files } = await reviewed.json();
			const [{ stage }] = files;
			expect(stage.transform).toBe(format === "jpeg" ? "reencoded-rotation" : "none");
			staged = await (
				await ownerRequest(page).get(`${origin}/image/files/${stage.draft}/${stage.handle}`)
			).body();
			expect(fixture.requests).toHaveLength(baseline);
			expect(sends).toEqual([]);
			const size = format === "jpeg" ? "300 × 350" : "350 × 300";
			const review = page.getByRole("region", { name: "Review", exact: true });
			await expect(
				review.getByText(`Siluet checked the staged Starting frame at ${size} px`, {
					exact: false,
				}),
			).toBeVisible();
			await expect(review.getByRole("list", { name: "Frames" })).toHaveText(
				"Starting frame · local file",
			);
			await review.getByText("Outgoing request", { exact: true }).press("Enter");
			await expect(
				review.getByText("1 upload · POST https://api.toapis.com/v1/uploads/images"),
			).toBeVisible();
			await expect(review.getByText("[Starting frame upload]", { exact: false })).toBeVisible();
			const consent = review.getByRole("checkbox", {
				name: "I accept the unknown video total and Gallery’s Save limits.",
			});
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await expect(queue).toBeDisabled();
			await consent.press("Space");
			await expect(queue).toBeDisabled();
			const upload = review.getByRole("checkbox", {
				name: "I accept the unknown cost of the new uploads.",
			});
			await expect(upload).not.toBeChecked();
			await upload.press("Space");
			await expect(queue).toBeEnabled();
			await page.route(
				"**/video/file-queue",
				(route) => route.fulfill({ status: 409, json: { error: "cooldown" } }),
				{ times: 1 },
			);
			await queue.press("Enter");
			await expect(
				page.getByText(
					"The provider is cooling down. Nothing was sent. Queue this Review again shortly.",
				),
			).toBeVisible();
			expect(sends).toEqual([]);
			await queue.press("Enter");
			await expect(review.getByText("Adds job 2 to this batch.")).toBeVisible();
			await expect(review).toContainText("Reusing this upload · No expiry supplied by ToAPIs");
			await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
			await expect(consent).toHaveCount(0);
			await expect(upload).toHaveCount(0);
			await page.getByRole("radio", { name: "9:16", exact: true }).check();
			await expect(review).toContainText("Starts a new batch.");
			await page.getByRole("radio", { name: "16:9", exact: true }).check();
			await expect(review).toContainText("Adds job 2 to this batch.");
			await expect(review).toContainText("Reusing this upload · No expiry supplied by ToAPIs");
			await viewQueuedJob(page);
			await expect(page.getByText("Starting frame · 1 file")).toBeVisible();
			const open = page.getByRole("link", { name: "Open saved video" });
			await expect(open).toBeVisible({ timeout: 25_000 });
			await open.press("Enter");
			await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
			const gallery = page.url();
			expect(sends).toEqual(["upload", "generation"]);
			expect(fixture.requests.some(({ path }) => path === "/unexpected")).toBe(false);
			expect(fixture.requests.some(({ path }) => path.includes("mini-upload.example.net"))).toBe(
				false,
			);
			const recorded = fixture.requests.length;
			await server.stop();
			await fixture.stop();
			server = await startStudio(directory, port, false, fixture.env);
			await page.goto(gallery);
			await expect(await loadSavedVideo(page)).toBeVisible();
			const downloading = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download video", exact: true }).press("Enter");
			expect(await readFile(await (await downloading).path())).toEqual(video);
			expect(fixture.requests).toHaveLength(recorded);
		} finally {
			await server?.stop();
			await fixture.stop();
			await rm(directory, { recursive: true, force: true });
		}
	});
}
