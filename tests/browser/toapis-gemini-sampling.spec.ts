import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import { samplingRepresentative as model, samplingModels } from "../fixtures/gemini-sampling";
import { editedPng } from "../fixtures/reference-edit";
import { prompt, withEditStudio } from "./edit-studio-fixture";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

function controls(page: Page) {
	const review = page.getByRole("region", { name: "Review request" });
	return {
		picker: page.getByLabel("Model", { exact: true }),
		temperature: page.getByLabel("Temperature (optional)", { exact: true }),
		topP: page.getByLabel("Top P (optional)", { exact: true }),
		review,
		open: review.getByRole("button", { name: "Review request", exact: true }),
		queue: review.getByRole("button", { name: "Queue 1 request" }),
		consent: review.getByLabel("I accept the unknown cost of this request."),
	};
}
test("Gemini Official sampling stays editable through Review, Save and offline reopen", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures, restart, assertPrivate, assertOneSubmission }) => {
			await page.goto(`${origin}/image`);
			const { picker, temperature, topP, review, open, queue, consent } = controls(page);
			await picker.selectOption("toapis:gemini-3.1-flash-image-preview");
			await expect(temperature).toHaveCount(0);
			await expect(topP).toHaveCount(0);
			for (const id of [...samplingModels].reverse()) {
				await picker.selectOption(`toapis:${id}`);
				for (const mode of ["reference-image-edit", "text-to-image"]) {
					await page.getByLabel("Operation", { exact: true }).selectOption(mode);
					await expect(temperature).toHaveValue("");
					await expect(topP).toHaveValue("");
					await expect(temperature).toHaveAccessibleDescription(
						id.includes("-pro-")
							? /0 to 2 inclusive.*default undocumented/
							: /0 to 2 inclusive.*default 1/,
					);
					await expect(topP).toHaveAccessibleDescription(/0 to 1 inclusive.*default 0.95/);
				}
			}
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await expect(review).toContainText("Temperature left out: model default 1.");
			await expect(review).toContainText("Top P left out: model default 0.95.");
			await temperature.pressSequentially("0.");
			await expect(temperature).toHaveValue("0.");
			await expect(temperature).toHaveAttribute("aria-invalid", "true");
			await temperature.pressSequentially("12345");
			await expect(temperature).toHaveValue("0.12345");
			await topP.pressSequentially("0.950");
			await expect(topP).toHaveValue("0.950");
			await expect(review).toContainText("Top P set to 0.95.");
			await open.click();
			await consent.check();
			await expect(queue).toBeEnabled();
			for (const invalid of ["1.00000000000000001", "1e-500", "-1", "1.1", "0x1"]) {
				await topP.fill(invalid);
				await expect(topP).toHaveAccessibleDescription(/without rounding/);
				await expect(open).toBeDisabled();
				await expect(queue).toBeDisabled();
			}
			await topP.fill("0");
			await expect(review).toContainText("Top P set to 0.");
			await topP.fill("");
			await expect(review).toContainText("Top P left out: model default 0.95.");
			await topP.fill(" 0.67891 ");
			await expect(topP).toHaveValue(" 0.67891 ");
			await expect(review).toContainText("Temperature set to 0.12345.");
			await expect(review).toContainText("Top P set to 0.67891.");
			await expect(review).toContainText(d4Disclosure("toapis"));
			await expect(review).toContainText(
				/gemini-3.1-flash-image-official is verified.*number options.*recording-provider fixtures.*6de977f/,
			);
			await open.click();
			await expect(consent).not.toBeChecked();
			await expect(queue).toBeDisabled();
			await consent.check();
			await queue.click();
			await viewQueuedJob(page);
			const saved = page.getByRole("link", { name: "Open saved image" });
			await expect(saved).toBeVisible({ timeout: 20000 });
			const href = await saved.getAttribute("href");
			if (!href) throw new Error("Missing saved image");
			expect(fixtures.submissions).toEqual([
				{
					model,
					prompt,
					size: "1:1",
					n: 1,
					disable_nsfw: false,
					metadata: { temperature: 0.12345, topP: 0.67891, resolution: "4K", grounding: "none" },
				},
			]);
			assertOneSubmission();
			await assertPrivate();
			await fixtures.stop();
			await restart();
			await page.goto(origin + href);
			await expect(page.getByText("PNG · ")).toBeVisible();
			const download = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download image", exact: true }).click();
			expect(await readFile(await (await download).path())).toEqual(editedPng);
			await assertPrivate();
		},
		undefined,
		[...samplingModels, "gemini-3.1-flash-image-preview"],
		{ provider: { taskModel: model } },
	);
});

test("Run again restores Gemini fractions and zero, and respects Save prompts opt-out", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withEditStudio(
		page,
		"toapis",
		"rejected",
		async ({ origin, fixtures }) => {
			const { picker, temperature, topP, open, queue, consent } = controls(page);
			const submit = async () => {
				await open.click();
				await expect(consent).not.toBeChecked();
				await consent.check();
				await queue.click();
				await viewQueuedJob(page);
			};
			await page.goto(`${origin}/image`);
			await picker.selectOption(`toapis:${model}`);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await temperature.fill("0");
			await topP.fill("0.9876");
			await submit();
			const again = page.getByRole("link", { name: "Run again", exact: true });
			await again.click();
			await expect(temperature).toHaveValue("0");
			await expect(topP).toHaveValue("0.9876");
			await topP.fill("");
			await submit();
			await again.click();
			await expect(temperature).toHaveValue("0");
			await expect(topP).toHaveValue("");
			await page.goto(`${origin}/settings/privacy`);
			const save = page.getByRole("switch", { name: "Save prompts" });
			await save.click();
			await page.getByRole("button", { name: "Turn off and delete" }).click();
			await expect(save).not.toBeChecked();
			await page.goto(`${origin}/image`);
			await picker.selectOption(`toapis:${model}`);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await temperature.fill("0.42");
			await submit();
			await expect(page.getByText("Prompt not saved.", { exact: true })).toBeVisible();
			await expect(again).toHaveCount(0);
			expect(fixtures.submissions).toHaveLength(3);
		},
		undefined,
		[model],
		{ provider: { taskModel: model } },
	);
});
