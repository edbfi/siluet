import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { measureAuto } from "../fixtures/video/text-frame-candidate";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";
import { connectVideo } from "./text-frame-studio";

test.skip(!measureAuto, "Runs during G14c qualification of the shipped Auto row.");

test("Seedance 2 Auto follows the chosen tier and restores a supported saved choice", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const scratch = await createOwnerDirectory("siluet-text-auto-");
	// A refused submission retains the exact draft without needing a media transfer.
	const submissions: string[] = [];
	const provider = startProviderFixtures(async (request, path) => {
		if (path !== "/poyo/submit" || request.method !== "POST") return null;
		submissions.push(await request.text());
		return Response.json({ code: 400, error: { type: "validation_error" } }, { status: 400 });
	});
	let server: Awaited<ReturnType<typeof connectVideo>>["server"] | undefined;
	try {
		({ server } = await connectVideo(page, join(scratch, "studio"), provider));
		await page.goto(`${server.origin.origin}/video?model=poyo:seedance-2`);
		const resolution = page.getByRole("combobox", { name: "Resolution" });
		const ratio = (name: string) => page.getByRole("radio", { name, exact: true });
		await expect(resolution).toHaveValue("1080p");
		await expect(ratio("1:1")).toBeChecked();
		await expect(ratio("auto")).toBeDisabled();
		await resolution.selectOption("480p");
		await ratio("auto").check();
		await resolution.selectOption("1080p");
		await expect(ratio("1:1")).toBeChecked();
		await expect(page.locator("[data-option-status]")).toContainText(
			"Aspect ratio changed from auto to 1:1",
		);
		await resolution.selectOption("720p");
		await ratio("auto").check();
		const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
		await prompt.fill("A heron wades in a shallow pond");
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		await expect(review).toContainText("1,470 px per edge and 927,408 px");
		await expect(review).toContainText("Estimated 160 Poyo.ai credits");
		await review
			.getByRole("checkbox", { name: "I accept the estimate and Gallery Save limitations." })
			.check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await viewQueuedJob(page);
		await page.getByRole("link", { name: "Run again", exact: true }).click();
		await expect(prompt).toHaveValue("A heron wades in a shallow pond");
		await expect(resolution).toHaveValue("720p");
		await expect(ratio("auto")).toBeChecked();
		await expect
			.poll(() => submissions)
			.toEqual([
				JSON.stringify({
					model: "seedance-2",
					input: {
						prompt: "A heron wades in a shallow pond",
						aspect_ratio: "auto",
						duration: 4,
						generate_audio: false,
						resolution: "720p",
						enable_safety_checker: false,
					},
				}),
			]);
	} finally {
		await server?.stop();
		await provider.stop();
		await rm(scratch, { recursive: true, force: true });
	}
});
