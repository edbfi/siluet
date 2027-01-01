import { join } from "node:path";
import { expect } from "@playwright/test";
import { test } from "./studio-test";

test("combine model filters with keyboard search, then switch without losing a draft", async ({
	page,
	studio,
	folder,
	outside,
}) => {
	await page.goto(`${studio.origin}/video`);
	const request = page.getByRole("region", { name: "Request" });
	const filters = request.getByRole("button", { name: /^Filters/ });
	const model = request.getByRole("combobox", { name: "Model" });
	const choices = request.getByRole("listbox", { name: "Model" }).getByRole("option");
	await model.fill("re");
	await expect(choices).toHaveCount(2);
	await filters.click();
	for (const name of ["Image", "Video", "Extend", "Last frame"]) {
		await request.getByRole("checkbox", { name, exact: true }).check();
	}
	await expect(filters).toHaveAccessibleName("Filters (4)");
	await expect(model).toHaveValue("re");
	await expect(request.getByText("1 model matches.")).toBeVisible();
	await model.fill("reel");
	await expect(choices).toHaveAccessibleName(
		/Reel 2 \(Extend\).*First frame, Last frame.*Takes images and video/,
	);
	await expect(model).toHaveAttribute("aria-activedescendant", /.+/);
	await model.press("Enter");
	await expect(model).toHaveValue("Reel 2 (Extend)");
	await expect(request.getByRole("img", { name: "Takes images and video" })).toBeVisible();
	await expect(request.getByRole("switch", { name: "Sound" })).toBeVisible();
	const prompt = request.getByLabel("Prompt", { exact: true });
	await prompt.fill("Slow waves");
	await request.getByLabel("Add video for Video").setInputFiles(join(folder, "tide.webm"));
	await expect(request.getByRole("button", { name: "Preview Video" })).toBeVisible();
	await filters.click();
	await request.getByRole("button", { name: "Clear filters" }).click();
	await model.fill("reel");
	await expect(choices).toHaveCount(2);
	// The draft's clip puts Extend ahead of Generate, which only has an unspecific file field.
	await expect(choices.first()).toHaveAccessibleName(/^Reel 2 \(Extend\)/);
	await choices.last().click();
	await expect(model).toHaveValue("Reel 2 (Generate)");
	await expect(prompt).toHaveValue("Slow waves");
	await expect(request.getByRole("group", { name: "tide.webm" })).toBeVisible();
	expect(outside.submissions).toHaveLength(0);
});

test("on a phone the first missing field clears Send and an alternative unfolds in place", async ({
	page,
	studio,
}) => {
	await page.setViewportSize({ width: 360, height: 640 });
	await page.goto(`${studio.origin}/video`);
	await page.getByRole("combobox", { name: "Model" }).fill("generate");
	await page.getByRole("option", { name: "Reel 2 (Generate)" }).click();
	const prompt = page.getByLabel("Prompt", { exact: true });
	await expect(prompt).toBeFocused();
	await expect(prompt).toBeInViewport({ ratio: 1 });
	const shots = page.getByRole("button", { name: "Go to Shots" });
	const bottom = await prompt.evaluate((field) => field.getBoundingClientRect().bottom);
	expect(bottom).toBeLessThan(await shots.evaluate((button) => button.getBoundingClientRect().top));
	const add = page.getByRole("button", { name: "Add shot", exact: true });
	await expect(add).toBeHidden();
	await shots.click();
	await expect(add).toBeFocused();
	await expect(add).toBeInViewport({ ratio: 1 });
});
