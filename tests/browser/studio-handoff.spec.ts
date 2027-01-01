import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { fixtureKeys } from "../fixtures/driver";
import { openFile, sendVideo, test } from "./studio-test";

test("the selected sibling survives a visit to its job and a handoff, even from Gallery", async ({
	page,
	studio,
	outside,
}) => {
	await page.goto(`${studio.origin}/image`);
	const navigation = page.getByRole("navigation", { name: "Studio navigation", exact: true });
	for (const name of ["Image Studio", "Video Studio", "Jobs", "Gallery"])
		await expect(navigation.getByRole("link", { name })).toBeVisible();

	const recent = page.getByRole("region", { name: "Recent jobs" });
	const clip = recent.getByRole("button", { name: /Tide loop.webm/ });
	await clip.click();
	await recent.getByRole("link", { name: /Tide loop.webm/ }).click();
	await expect(page.getByRole("button", { name: "Download Tide loop.webm" })).toBeVisible();
	await page.goBack();
	await expect(clip).toHaveAttribute("aria-pressed", "true");
	await recent.getByRole("link", { name: /Tide study.webp/ }).click();
	const download = page.getByRole("button", { name: "Download Tide study.webp" });
	await expect(download).toBeVisible();

	await openFile(page, studio, "Tide study.webp");
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("link", { name: "Open its job" }).click();
	await expect(download).toBeVisible();
	await page.getByRole("button", { name: "Show Tide loop.webm" }).press("Enter");
	await expect(page).toHaveURL(`${studio.origin}/jobs/tide?file=tide.webm`);
	await page.getByRole("button", { name: "Show Tide study.webp" }).press("Enter");
	await page.getByRole("button", { name: "Make into a video" }).click();
	const preview = page.getByRole("region", { name: "Preview", exact: true });
	await expect(preview.getByRole("heading", { name: "Source image" })).toBeVisible();
	await expect(preview.getByAltText("Tide study.webp")).toBeVisible();
	await expect(preview.getByText(/Waiting for a place/)).toBeVisible();
	await expect(preview.getByText("After dusk")).toHaveCount(0);
	await page.goBack();
	await expect(download).toBeVisible();
	await page.goBack();
	await expect(dialog.getByRole("button", { name: "Download Tide study.webp" })).toBeVisible();
	expect(outside.submissions).toHaveLength(0);
});

test("a missing file cannot substitute a sibling, and Home can open a file without its job", async ({
	page,
	studio,
}) => {
	await page.goto(`${studio.origin}/jobs/tide?file=gone`);
	await expect(page.getByText("This file is no longer available.")).toBeVisible();
	await expect(page.getByRole("button", { name: /^Download / })).toHaveCount(0);
	await page.getByRole("link", { name: "View remaining files" }).click();
	await expect(page.getByRole("button", { name: /^Download Tide/ })).toBeVisible();
	await page.getByRole("button", { name: /^Remove job:/ }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Remove", exact: true }).click();
	await expect(page).toHaveURL(`${studio.origin}/jobs`);
	await page.getByRole("link", { name: "Studio home" }).click();
	const orphan = page
		.getByRole("region", { name: "Recent work" })
		.getByRole("link", { name: /Tide loop.webm/ });
	await expect(orphan).toHaveAttribute("href", "/gallery?file=tide.webm");
	await orphan.click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByRole("button", { name: "Download Tide loop.webm" })).toBeVisible();
	await expect(dialog.getByRole("link", { name: "Open its job" })).toHaveCount(0);
});

test("phone editing, progress and completed results leave the source and draft under user control", async ({
	page,
	studio,
	folder,
	outside,
}) => {
	await page.goto(`${studio.origin}/settings/providers`);
	await page.getByLabel("API key").fill(fixtureKeys.valid);
	await page.getByRole("button", { name: "Connect" }).click();
	await expect(page.getByText("Connected", { exact: true })).toBeVisible();
	await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
	await page.setViewportSize({ width: 390, height: 844 });
	const home = page.getByRole("link", { name: "Studio home" });
	await home.click();
	await page.getByRole("link", { name: "Create a video" }).click();
	const model = page.getByRole("combobox", { name: "Model", exact: true });
	await expect(model).toBeFocused();
	await model.fill("reel");
	await page.getByRole("option", { name: "Reel 2 (Extend)" }).click();
	const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
	await expect(prompt).toBeFocused();
	await expect(prompt).toBeInViewport({ ratio: 1 });
	const privateText = "Ferry at dawn";
	await prompt.fill(privateText);
	await home.click();
	await page.getByRole("link", { name: /Open .*Tide study.webp/ }).click();
	await page.getByRole("button", { name: "Make into a video" }).click();
	await expect(page).toHaveURL(`${studio.origin}/video`);
	await expect(prompt).toHaveValue(privateText);
	const preview = page.getByRole("region", { name: "Preview", exact: true });
	const source = preview.getByAltText("Tide study.webp");
	await page.getByRole("button", { name: "View preview" }).click();
	await expect(preview).toBeFocused();
	await expect(source).toBeInViewport();
	await preview.getByRole("button", { name: "Edit request" }).click();
	await expect(prompt).toBeFocused();
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await page.getByRole("button", { name: "View progress" }).click();
	const jobs = page.getByRole("region", { name: "Recent jobs" });
	await expect(jobs).toBeFocused();
	await expect(jobs.getByText("Running")).toBeInViewport();
	await expect(source).toBeInViewport();

	await preview.getByRole("button", { name: "Edit request" }).click();
	await prompt.fill("Still editing");
	outside.finish("task-1", [await readFile(join(folder, "tide.webm"))]);
	const activity = page.getByRole("region", { name: "Activity" });
	const ready = activity.getByRole("button", { name: /result ready/i });
	await expect(ready).toBeVisible();
	await expect(prompt).toBeFocused();
	await expect(prompt).toHaveValue("Still editing");
	await expect(page).toHaveURL(`${studio.origin}/video`);
	await expect(source).toBeVisible();
	await jobs.getByRole("button", { name: "View latest result" }).click();
	await expect(preview.getByRole("heading", { name: privateText })).toBeVisible();
	await jobs.getByRole("button", { name: "Show source" }).click();
	await expect(source).toBeVisible();
	await ready.click();
	await expect(activity).not.toContainText(privateText);
	await activity.getByRole("link", { name: "View latest result" }).click();
	await expect(page.getByRole("heading", { level: 1, name: privateText })).toBeVisible();
	expect(outside.submissions).toHaveLength(1);
});

test("a new result leaves the manually selected comparison intact", async ({
	page,
	studio,
	folder,
	outside,
}) => {
	const still = await readFile(join(folder, "tide.webp"));
	outside.finish("task-1", [still, still]);
	await sendVideo(page, studio, outside);
	const preview = page.getByRole("region", { name: "Preview", exact: true });
	const compare = preview.getByRole("button", { name: "Compare", exact: true });
	await compare.click();
	const slider = preview.getByRole("slider", { name: "Compare results" });
	await slider.press("ArrowRight");
	await page.getByLabel("Prompt", { exact: true }).fill("Later");
	outside.finish("task-2", [await readFile(join(folder, "tide.webm"))]);
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await expect(preview.getByRole("button", { name: /^Show Later,/ })).toBeVisible();
	await expect(slider).toHaveValue("51");
	await expect(compare).toHaveAttribute("aria-pressed", "true");
	await expect(preview.getByRole("heading", { name: "A harbor at dawn" })).toBeVisible();
});
