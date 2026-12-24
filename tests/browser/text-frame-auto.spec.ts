import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { measureAuto, measureFluxAuto } from "../fixtures/video/text-frame-candidate";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";
import { connectVideo } from "./text-frame-studio";

test.skip(!measureAuto, "Runs during G14c qualification of an Auto row.");

const description = "A heron wades in a shallow pond";
const expected = measureFluxAuto
	? {
			model: "flux-3/text-to-video",
			input: {
				prompt: description,
				aspect_ratio: "auto",
				duration: 5,
				resolution: "720p",
				sound: true,
				enable_safety_checker: false,
			},
		}
	: {
			model: "seedance-2",
			input: {
				prompt: description,
				aspect_ratio: "auto",
				duration: 4,
				generate_audio: false,
				resolution: "720p",
				enable_safety_checker: false,
			},
		};

test(`${measureFluxAuto ? "FLUX 3" : "Seedance 2"} Auto follows the chosen tier and restores a supported saved choice`, async ({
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
		await page.goto(`${server.origin.origin}/video?model=poyo:${expected.model}`);
		const resolution = page.getByRole("combobox", { name: "Resolution" });
		const ratio = (name: string) => page.getByRole("radio", { name, exact: true });
		const initialRatio = measureFluxAuto ? "21:9" : "1:1";
		await expect(resolution).toHaveValue("1080p");
		await expect(ratio(initialRatio)).toBeChecked();
		await expect(ratio("auto")).toBeDisabled();
		if (measureFluxAuto) {
			await expect(page.getByLabel("Duration (seconds)", { exact: true })).toHaveValue("5");
			await expect(page.getByRole("checkbox", { name: "Sound" })).toBeChecked();
		}
		await resolution.selectOption(measureFluxAuto ? "720p" : "480p");
		await ratio("auto").check();
		await resolution.selectOption("1080p");
		await expect(ratio(initialRatio)).toBeChecked();
		await expect(ratio("auto")).toBeDisabled();
		await expect(page.locator("[data-option-status]")).toContainText(
			`Aspect ratio changed from auto to ${initialRatio}`,
		);
		await resolution.selectOption("720p");
		await ratio("auto").check();
		const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
		await prompt.fill(description);
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		if (measureFluxAuto) {
			await expect(review).toContainText("Poyo.ai does not explain Auto.");
			await expect(review).toContainText("Siluet assumes 720p means HD");
			await expect(review).toContainText("the prompt selects one of eight sizes");
			await expect(review).toContainText("1,440 px per edge and 921,600 pixels in total");
			await expect(review).toContainText("is still charged and stays with Poyo.ai.");
			await expect(review).toContainText("Actual dimensions may differ.");
			await expect(review).toContainText(
				"Gallery saves clips up to 1,920 px per edge and 2,073,600 px.",
			);
			await expect(review).toContainText(
				"Gallery saves complete H.264/AAC MP4 files up to 20 seconds",
			);
			await expect(review).toContainText("Estimated 170 Poyo.ai credits");
		} else {
			await expect(review).toContainText("1,470 px per edge and 927,408 px");
			await expect(review).toContainText("Estimated 160 Poyo.ai credits");
		}
		await review
			.getByRole("checkbox", { name: "I accept the estimate and Gallery Save limitations." })
			.check();
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await viewQueuedJob(page);
		await page.getByRole("link", { name: "Run again", exact: true }).click();
		await expect(page.getByLabel("Video model and provider")).toHaveValue(expected.model);
		await expect(prompt).toHaveValue(description);
		await expect(resolution).toHaveValue("720p");
		await expect(ratio("auto")).toBeChecked();
		await expect.poll(() => submissions).toEqual([JSON.stringify(expected)]);
	} finally {
		await server?.stop();
		await provider.stop();
		await rm(scratch, { recursive: true, force: true });
	}
});
