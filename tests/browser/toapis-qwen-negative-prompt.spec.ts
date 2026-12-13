import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import sharp from "sharp";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const model = "qwen-image-3.0";
const task = "tsk_img_diffraction_1";
const prompt = "A glass lantern at dawn";
const privateUrl = "https://example.test/negative-prompt-path?token=negative-prompt-secret";
const negative = `  Avoid diffraction at ${privateUrl}\nand avoid grain.  `;

test("Qwen negative prompt reviews, queues and saves a verified image for offline reopen", async ({
	browser,
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const png = await sharp({
		create: { width: 2048, height: 2048, channels: 3, background: "#797452" },
	})
		.png()
		.toBuffer();
	const posts: unknown[] = [];
	const provider = startProviderFixtures(async (request, path) => {
		if (path === "/toapis/models")
			return Response.json({
				success: true,
				object: "list",
				data: [model, `${model}-pro`, "doubao-seedream-5-5", "minimax-h3-image"].map((id) => ({
					id,
				})),
			});
		const job = { id: task, object: "generation.task", model };
		if (path === "/toapis/submit") {
			posts.push(await request.json());
			return Response.json({ ...job, status: "queued", progress: 0 });
		}
		if (path === `/toapis/status/${task}`)
			return Response.json({
				...job,
				status: "completed",
				progress: 100,
				expires_at: Math.floor(Date.now() / 1000) + 2_592_000,
				result: { type: "image", data: [{ url: "https://93.184.216.34/result/image" }] },
			});
		if (path === "/media/image")
			return new Response(png, { headers: { "content-type": "image/png" } });
		return null;
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	let fixtureStopped = false;
	try {
		studio = await startStudio(directory, "0", false, provider.env);
		const { origin, port } = studio.origin;
		await page.route(/^https?:/, (route) =>
			new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
		);
		await expect.poll(studio.token).not.toBe("");
		const password = crypto.randomUUID();
		await claimOwner(page, studio, password);
		const connected = await ownerRequest(page).post(
			`${origin}/settings/providers/toapis?/connect`,
			{
				headers: { origin, accept: "text/html" },
				form: { provider: "toapis", key: providerFixtureKeys.toapis },
			},
		);
		expect(connected.ok()).toBe(true);

		await page.goto(`${origin}/image`);
		const picker = page.getByLabel("Model", { exact: true });
		const operation = page.getByLabel("Operation", { exact: true });
		const input = page.getByRole("textbox", { name: "Negative prompt (optional)" });
		await picker.selectOption("toapis:minimax-h3-image");
		await expect(input).toHaveCount(0);
		for (const variant of [`${model}-pro`, model]) {
			await picker.selectOption(`toapis:${variant}`);
			await operation.selectOption("text-to-image");
			await expect(input).toBeVisible();
			await operation.selectOption("reference-image-edit");
			await expect(input).toBeVisible();
		}
		await operation.selectOption("text-to-image");
		await expect(input).toHaveValue("");
		await expect(input).toHaveAccessibleDescription(
			"Describe what to avoid in up to 500 characters.",
		);
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);

		const review = page.getByRole("region", { name: "Review request" });
		const openReview = review.getByRole("button", { name: "Review request", exact: true });
		await input.fill("𠮷".repeat(501));
		await expect(input).toHaveAttribute("aria-invalid", "true");
		await expect(input).toHaveAccessibleDescription(
			"Use up to 500 characters for negative prompt.",
		);
		await expect(openReview).toBeDisabled();
		await input.fill("𠮷".repeat(500));
		await expect(openReview).toBeEnabled();
		await input.fill("");
		await review.getByRole("tab", { name: "Outgoing request" }).click();
		const preview = review.locator("pre code");
		await expect(preview).toContainText('"prompt_extend": true');
		await expect(preview).not.toContainText("negative_prompt");
		await input.fill(" \t\n ");
		await expect(preview).not.toContainText("negative_prompt");
		await input.fill("-001");
		await expect(preview).toContainText('"negative_prompt": "-001"');
		await input.fill(negative);
		await expect(preview).toContainText("[URL hidden]");
		await expect(preview).not.toContainText("negative-prompt-secret");
		await review.getByRole("tab", { name: "Review", exact: true }).click();
		await openReview.click();
		await expect(review.getByText(/qwen-image-3.0 is verified.*free text.*f60fb7e/)).toBeVisible();
		for (const consent of await review
			.getByRole("checkbox", { name: /^I accept the unknown cost/ })
			.all())
			await consent.check();
		await review.getByRole("button", { name: "Queue 1 request" }).click();
		await viewQueuedJob(page);
		const saved = page.getByRole("link", { name: "Open saved image" });
		await expect(saved).toBeVisible({ timeout: 20_000 });
		const path = await saved.getAttribute("href");
		expect(path).toMatch(/^\/gallery\//);
		await expect(page.getByRole("article")).not.toContainText("negative-prompt-secret");
		expect(posts).toEqual([
			{
				model,
				prompt,
				size: "1:1",
				resolution: "2K",
				watermark: false,
				metadata: { prompt_extend: true, negative_prompt: negative },
				n: 1,
				disable_nsfw: false,
			},
		]);
		expect(
			provider.requests.filter(({ path }) => path === "/unexpected" || path.includes("upload")),
		).toEqual([]);
		const held = await page.evaluate(async () => ({
			local: Object.entries(localStorage),
			session: Object.entries(sessionStorage),
			indexed: await indexedDB.databases(),
		}));
		expect(JSON.stringify(held)).not.toContain("negative-prompt-secret");
		const diagnostics = await ownerRequest(page).get(`${origin}/settings/diagnostics/__data.json`);
		expect(diagnostics.ok()).toBe(true);
		expect(await diagnostics.text()).not.toContain("negative-prompt-secret");
		expect(studio.diagnostics()).not.toContain("negative-prompt-secret");

		await page.close();
		await studio.stop();
		await provider.stop();
		fixtureStopped = true;
		studio = await startStudio(directory, port, false, provider.env);
		const offline = await browser.newPage();
		try {
			await offline.route(
				(url) => url.origin !== origin,
				(route) => route.abort(),
			);
			await offline.goto(`${origin}/sign-in`);
			await offline.getByLabel("Username").fill("creator");
			await offline.getByLabel("Password", { exact: true }).fill(password);
			await offline.getByRole("button", { name: "Sign in", exact: true }).click();
			await expect(offline).toHaveURL(`${origin}/`);
			await offline.goto(origin + path);
			await expect(offline.getByText("PNG · ")).toBeVisible();
			const media = await ownerRequest(offline).get(`${origin}${path}/media?download=1`);
			expect(media.headers()["content-type"]).toBe("image/png");
			expect(await media.body()).toEqual(png);
		} finally {
			await offline.close();
		}
		expect(posts).toHaveLength(1);
	} finally {
		await studio?.stop();
		if (!fixtureStopped) await provider.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
