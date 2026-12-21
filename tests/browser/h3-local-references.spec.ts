import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import sharp from "sharp";
import { h3LocalReferenceRisk } from "../../src/lib/shared/video-studio/h3-local-references";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { h3MaxShape } from "../fixtures/video/real-clips";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { checkOfflinePlayback, loadSavedVideo } from "./saved-video-playback";
import { test } from "./studio-test";

test("H3 Max local reference uses its staged shape, requires current consent and saves one video", async ({
	page,
}) => {
	test.setTimeout(150_000);
	const directory = await createOwnerDirectory();
	const video = h3MaxShape();
	const task = "h3-local-reference-fixture";
	const link = "https://images.example.com/photo.png?sig=Keep%2BCase";
	const hosted = "https://files.poyo.ai/uploaded.png?sig=hosted-sentinel";
	const uploads: File[] = [];
	const posts: unknown[] = [];
	const fixture = startProviderFixtures(async (request, path) => {
		if (path === "/poyo/upload") {
			const file = (await request.formData()).get("file");
			if (!(file instanceof File)) return new Response(null, { status: 400 });
			uploads.push(file);
			return Response.json({
				code: 200,
				success: true,
				data: {
					file_id: "fixture-upload",
					file_url: hosted,
					mime_type: file.type,
					file_size: file.size,
					expires_at: "2099-01-01T00:00:00",
				},
			});
		}
		if (path === "/poyo/submit") {
			posts.push(await request.json());
			return Response.json({ code: 200, data: { task_id: task } });
		}
		if (path === `/poyo/status/${task}`) {
			return Response.json({
				code: 200,
				data: {
					task_id: task,
					status: "finished",
					files: [{ file_type: "video", file_url: "https://93.184.216.34/result/video" }],
				},
			});
		}
		if (path === "/media/video") return new Response(video);
		return null;
	});
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	const outside: string[] = [];
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin, port } = server.origin;
		await page.route("**/*", (route) => {
			const url = route.request().url();
			if (new URL(url).origin === origin) return route.continue();
			outside.push(url);
			return route.abort();
		});
		await expect.poll(server.token).not.toBe("");
		await claimOwner(page, server, crypto.randomUUID());
		expect(
			(
				await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
					headers: { origin, accept: "text/html" },
					form: { provider: "poyo", key: providerFixtureKeys.poyo },
				})
			).ok(),
		).toBe(true);
		await page.goto(`${origin}/video?model=h3-max`);
		await page.getByRole("radio", { name: "Guide with reference images" }).check();
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A still from Image 1");
		const tier = page.getByRole("combobox", { name: "Resolution" });
		await tier.selectOption("768p");
		await expect(page.getByText(/16 MiB.*10,000,000 bytes/)).toBeVisible();
		const buffer = await sharp({
			create: { width: 90, height: 120, channels: 3, background: "#884455" },
		})
			.png()
			.toBuffer();
		await page
			.getByLabel("Reference image 1 file")
			.setInputFiles({ name: "private-name.png", mimeType: "image/png", buffer });
		const ratio = page.getByRole("group", { name: "Aspect ratio" });
		await expect(ratio.getByRole("radio", { name: "3:4", exact: false })).toBeChecked();
		await tier.selectOption("1080p");
		await expect(ratio.getByRole("radio", { name: "3:4", exact: false })).toBeChecked();
		await expect(tier).toHaveValue("1080p");
		await tier.selectOption("768p");
		await ratio.getByRole("radio", { name: "16:9", exact: false }).check();
		await page.getByRole("button", { name: "Remove the file for reference image 1" }).click();
		await page
			.getByLabel("Reference image 1 file")
			.setInputFiles({ name: "private-name.png", mimeType: "image/png", buffer });
		await expect(ratio.getByRole("radio", { name: "16:9", exact: false })).toBeChecked();
		await expect(page.getByRole("button", { name: /Match|Use 3:4/ })).toBeVisible();
		// Match changes the request, so it sets an accepted Review aside as any edit does.
		const reviewButton = page.getByRole("button", { name: "Review request" });
		const review = page.getByRole("region", { name: "Review", exact: true });
		const risk = review.getByRole("checkbox", { name: h3LocalReferenceRisk });
		await reviewButton.click();
		await risk.check();
		await page.getByRole("button", { name: /Match|Use 3:4/ }).click();
		await expect(risk).toHaveCount(0);
		await expect(ratio.getByRole("radio", { name: "3:4", exact: false })).toBeChecked();
		// A copy prepared again after a change elsewhere sets an accepted Review aside too.
		const cleaningElsewhere = async (enabled: boolean) => {
			const { revision } = await (
				await ownerRequest(page).get(`${origin}/settings/privacy/state`)
			).json();
			const saved = await ownerRequest(page).post(`${origin}/settings/privacy?/cleaning`, {
				headers: { origin, accept: "text/html" },
				form: { expectedRevision: String(revision), ...(enabled ? { enabled: "on" } : {}) },
			});
			expect(saved.ok()).toBe(true);
			await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
		};
		// Each change waits for its copy, so the next tab refresh is never dropped.
		const notCleaned = page.getByText("File checked · Not cleaned.");
		const cleaned = page.getByText("Cleaned copy ready.");
		await reviewButton.click();
		await risk.check();
		await cleaningElsewhere(false);
		await expect(risk).toHaveCount(0);
		await expect(notCleaned).toBeVisible();
		// A Review answer that arrives after its copy was prepared again is set aside.
		const arrived = Promise.withResolvers<void>();
		const released = Promise.withResolvers<void>();
		await page.route("**/video/file-review", async (route) => {
			const response = await route.fetch();
			arrived.resolve();
			await released.promise;
			await route.fulfill({ response });
		});
		await reviewButton.click();
		await arrived.promise;
		await cleaningElsewhere(true);
		await expect(cleaned).toBeVisible();
		released.resolve();
		await expect(
			page.getByText("Reference image 1 was prepared again. Review the request again."),
		).toBeVisible();
		await expect(risk).toHaveCount(0);
		await page.unroute("**/video/file-review");
		await page.getByRole("button", { name: "Add a reference image" }).click();
		await page.getByRole("textbox", { name: /Reference image 2/ }).fill(link);
		await page.getByRole("button", { name: "Move up reference image 2" }).click();
		await expect(
			page.getByText(/Siluet does not open links, so it cannot match reference image 1/),
		).toBeVisible();
		await page.getByRole("button", { name: "Add a reference image" }).click();
		await page.getByRole("textbox", { name: /Reference image 3/ }).fill(link);

		await reviewButton.click();
		const unknown = review.getByRole("checkbox", {
			name: "I accept that the generation price is unknown.",
		});
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(risk).not.toBeChecked();
		await expect(unknown).not.toBeChecked();
		await risk.check();
		await expect(queue).toBeDisabled();
		await unknown.check();
		await expect(queue).toBeEnabled();
		await reviewButton.click();
		await expect(risk).not.toBeChecked();
		await expect(unknown).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await expect(
			review.getByRole("list", { name: "Reference images" }).getByRole("listitem"),
		).toHaveText([
			"Reference image 1 · images.example.com",
			"Reference image 2 · Cleaned",
			"Reference image 3 · images.example.com",
		]);
		// File transfers carry no separate upload price or settlement line (Poyo.ai attachment pricing).
		await expect(review).toContainText("1 upload, then 1 potentially billable video generation");
		await expect(review).not.toContainText(/upload (?:cost|price|fee)|settlement/i);
		await review.getByText("Outgoing request").click();
		await expect(review.getByText("[Reference image 2 upload]", { exact: false })).toBeVisible();
		await expect(review).not.toContainText(/private-name|Keep%2BCase|hosted-sentinel/);
		await risk.check();
		await unknown.check();
		await queue.click();
		await viewQueuedJob(page);
		const article = page.getByRole("article");
		await expect(article.getByText("Completed", { exact: true })).toBeVisible({ timeout: 25_000 });
		await expect(article).not.toContainText(
			/private-name|Keep%2BCase|hosted-sentinel|images\.example\.com/,
		);
		await expect(article).not.toContainText(/upload (?:cost|price|fee)|settlement/i);
		const open = article.getByRole("link", { name: "Open saved video" });
		await expect(open).toBeVisible({ timeout: 25_000 });
		await open.press("Enter");
		await expect(page).toHaveURL(/\/gallery\/[0-9a-f-]+$/);
		const savedPath = new URL(page.url()).pathname;
		expect(savedPath).toMatch(/^\/gallery\/[0-9a-f-]+$/);
		await server.stop();
		server = await startStudio(directory, port, false, fixture.env);
		expect(
			(
				await ownerRequest(page).post(`${origin}/settings/providers/poyo?/remove`, {
					headers: { origin, accept: "text/html" },
					form: { provider: "poyo" },
				})
			).ok(),
		).toBe(true);
		await page.goto(origin + savedPath);
		await checkOfflinePlayback(page, await loadSavedVideo(page));
		expect(
			await (await ownerRequest(page).get(`${origin + savedPath}/media?download=1`)).body(),
		).toEqual(Buffer.from(video));
		expect(uploads.map(({ name, type }) => [name, type])).toEqual([["reference.png", "image/png"]]);
		expect(posts).toHaveLength(1);
		expect(posts[0]).toMatchObject({
			model: "h3-max",
			input: { reference_image_urls: [link, hosted, link] },
		});
		expect(outside).toEqual([]);
	} finally {
		await server?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
