import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { test } from "./studio-test";

test("the built Video Studio shows all M8 holds and refuses direct extension claims", async ({
	page,
	browserName,
}) => {
	const directory = await createOwnerDirectory();
	const fixture = startProviderFixtures();
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory, "0", false, fixture.env);
		const { origin } = studio.origin;
		await expect.poll(studio.token).not.toBe("");
		await claimOwner(page, studio, crypto.randomUUID());
		await page.goto(`${origin}/video?model=toapis:seedance-2-5`);

		const posts: string[] = [];
		page.on("request", (request) => {
			const path = new URL(request.url()).pathname;
			if (request.method() !== "GET" && !path.startsWith("/owner/")) posts.push(path);
		});
		const providerReads = fixture.requests.length;
		const picker = page.getByLabel("Video model and provider");
		const extend = page.getByRole("radio", { name: "Extend video", exact: true });
		const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
		const review = page.getByRole("region", { name: "Review", exact: true });
		const create = page.getByRole("radio", { name: "Create video", exact: true });

		await expect(picker).toHaveValue("seedance-2-5");
		await prompt.fill("Continue the shot after the train leaves");
		const lastSeedanceMode = page.getByRole("radio", { name: "Edit video", exact: true });
		await lastSeedanceMode.press("ArrowRight");
		await expect(extend).toBeChecked();
		await expect(review.getByRole("status")).toContainText("30-second limit");
		await expect(prompt).toHaveCount(0);
		await expect(page.getByRole("button", { name: /^Queue/ })).toHaveCount(0);
		// WebKit stops at the last radio instead of wrapping to the first.
		if (browserName === "webkit") await create.press("Space");
		else await extend.press("ArrowRight");
		await expect(create).toBeChecked();
		await expect(prompt).toHaveValue("Continue the shot after the train leaves");

		await picker.selectOption("toapis:seedance-2-5-flash");
		const duration = page.getByRole("combobox", { name: "Duration (seconds)" });
		await duration.selectOption("8");
		await extend.press("Space");
		await expect(duration).toHaveCount(0);
		if (browserName === "webkit")
			await page.getByRole("radio", { name: "Text to video", exact: true }).press("Space");
		else await extend.press("ArrowRight");
		await expect(duration).toHaveValue("8");

		await page.setViewportSize({ width: 320, height: 720 });
		for (const [value, provider, blocker, extendCount] of [
			["seedance-2-5", "ToAPIs", "30-second limit", 1],
			["toapis:seedance-2-5-flash", "ToAPIs", "30-second limit", 1],
			["happywan", "Poyo.ai", "both directions", 1],
			["happywan-prime", "Poyo.ai", "both directions", 1],
			["toapis:happywan", "ToAPIs", "both directions", 1],
			["toapis:happywan-prime", "ToAPIs", "both directions", 1],
			["flux-3/extend-video", "Poyo.ai", "returned file", 0],
			["muse-video-2", "Poyo.ai", "source video, price and Save", 1],
			["toapis:wan3.0-video", "ToAPIs", "duration limits", 1],
			["toapis:wan3.0-video-prime", "ToAPIs", "duration limits", 1],
			["toapis:gemini-omni-1.1-flash-preview-official", "ToAPIs", "maximum length", 1],
			["toapis:gemini-omni-flash-preview-official", "ToAPIs", "maximum length", 1],
		] as const) {
			await expect(picker.locator(`option[value="${value}"]`)).toHaveCount(1);
			await picker.selectOption(value);
			await expect(extend, `${value} Extend video radio`).toHaveCount(extendCount);
			if (value === "muse-video-2")
				await expect(
					page.getByRole("radio", { name: "Model overview", exact: true }),
				).toBeChecked();
			if (extendCount === 1) await extend.press("Space");
			await expect(review.getByRole("status")).toContainText(blocker);
			await expect(review.getByRole("definition")).toHaveText([
				provider,
				value.replace(/^toapis:/, ""),
				"Extend video",
			]);
			await expect(page.getByRole("button", { name: /^(Queue|Review request)/ })).toHaveCount(0);
		}
		expect(posts).toEqual([]);
		expect(fixture.requests).toHaveLength(providerReads);

		const session = ownerRequest(page);
		for (const [provider, model, route] of [
			["toapis", "seedance-2-5", "POST /v1/videos/generations"],
			["poyo", "flux-3/extend-video", "POST /api/generate/submit"],
			["poyo", "muse-video-2", "POST /api/generate/submit"],
		]) {
			const operation = "video-extension";
			const prompt = "Extend the clip";
			const source = "https://source.example.test/clip.mp4?signature=fixture";
			const input =
				provider === "toapis"
					? {
							acceptTerms: true,
							draft: {
								prompt,
								resolution: "720p",
								generate_audio: true,
								duration: 5,
								frames: [{ role: "reference_video", url: source }],
							},
						}
					: {
							acceptUnknown: true,
							draft: {
								model,
								operation,
								prompt,
								options: { resolution: "720p", duration: 5, aspect_ratio: "16:9" },
								references: [source],
							},
						};
			for (const path of ["/video/review", "/video/queue"]) {
				const response = await session.post(`${origin}${path}`, {
					headers: { origin, "content-type": "application/json" },
					data: {
						operationKey: { provider, model, route, operation },
						count: 1,
						retryLimit: 0,
						...input,
					},
				});
				expect(response.status()).toBe(400);
				expect(await response.json()).toEqual({ error: "invalid" });
			}
		}
		expect(fixture.requests).toHaveLength(providerReads);
	} finally {
		await studio?.stop();
		fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
