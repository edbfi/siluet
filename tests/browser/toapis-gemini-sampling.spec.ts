import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import {
	geminiOutputModels,
	samplingRepresentative as model,
	samplingRequest,
} from "../fixtures/gemini-sampling";
import { editedPng } from "../fixtures/reference-edit";
import { prompt, withEditStudio } from "./edit-studio-fixture";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const defaultThinking = "The model chooses how much to think. ToAPIs states no exact default.";

function controls(page: Page) {
	const review = page.getByRole("region", { name: "Review request" });
	const open = review.getByRole("button", { name: "Review request", exact: true });
	const queue = review.getByRole("button", { name: "Queue 1 request" });
	const consent = review.getByLabel("I accept the unknown cost of this request.");
	return {
		picker: page.getByLabel("Model", { exact: true }),
		safety: page.locator("summary").filter({ hasText: "Safety settings" }),
		threshold: page.getByLabel("Hate speech threshold (optional)", { exact: true }),
		method: page.getByLabel("Hate speech method (optional)", { exact: true }),
		level: page.getByLabel("Thinking level (optional)", { exact: true }),
		budget: page.getByLabel("Thinking budget (optional)", { exact: true }),
		thinking: review.locator("[data-studio-thinking]"),
		temperature: page.getByLabel("Temperature (optional)", { exact: true }),
		topP: page.getByLabel("Top P (optional)", { exact: true }),
		format: page.getByLabel("Output format", { exact: true }),
		quality: page.getByLabel("JPEG quality (optional)", { exact: true }),
		review,
		open,
		queue,
		consent,
		async approve() {
			await open.click();
			await expect(consent).not.toBeChecked();
			await expect(queue).toBeDisabled();
			await consent.check();
			await expect(queue).toBeEnabled();
		},
	};
}

test("Gemini Official sampling, thinking and JPEG quality reach Queue, then Save preserves a delivered PNG offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures, restart, assertPrivate, assertOneSubmission }) => {
			await page.goto(`${origin}/image`);
			const {
				picker,
				safety,
				threshold,
				method,
				level,
				budget,
				thinking,
				temperature,
				topP,
				format,
				quality,
				review,
				open,
				queue,
				consent,
				approve,
			} = controls(page);
			const expectedType = review.locator("[data-studio-expected-type]");
			await picker.selectOption("toapis:gemini-3.1-flash-image-preview");
			await expect(safety).toHaveCount(0);
			await expect(temperature).toHaveCount(0);
			await expect(topP).toHaveCount(0);
			await expect(format).toHaveCount(0);
			await expect(level).toHaveCount(0);
			await expect(budget).toHaveCount(0);
			for (const id of [...geminiOutputModels].reverse()) {
				await picker.selectOption(`toapis:${id}`);
				for (const mode of ["reference-image-edit", "text-to-image"]) {
					await page.getByLabel("Operation", { exact: true }).selectOption(mode);
					await expect(safety).toBeVisible();
					await expect(threshold).toBeHidden();
					await expect(format.locator("option")).toHaveText(["PNG", "JPEG", "WebP"]);
					await expect(format).toHaveValue("image/png");
					await expect(quality).toHaveCount(0);
					if (id === "gemini-2.5-flash-image-official") {
						await expect(level).toHaveCount(0);
						await expect(budget).toHaveCount(0);
					} else {
						await expect(level).toHaveValue("");
						await expect(budget).toHaveValue("");
						await expect(level.locator("option:checked")).toHaveText("Model default");
						const levels =
							id === model ? ["MINIMAL", "HIGH"] : ["MINIMAL", "LOW", "MEDIUM", "HIGH"];
						expect(
							await level
								.locator("option")
								.evaluateAll((options) => options.map((option) => option.getAttribute("value"))),
						).toEqual(["", ...levels]);
					}
					if (id === "gemini-nano-banana-2.1-official") {
						await expect(temperature).toHaveCount(0);
						await expect(topP).toHaveCount(0);
						continue;
					}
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
			const status = page.locator("[data-option-status]");
			await expect(review.getByRole("tab", { name: "Outgoing request" })).toHaveAttribute(
				"aria-selected",
				"false",
			);
			await expect(review).toContainText("No safety settings sent.");
			await safety.press("Enter");
			await safety.press("Tab");
			await expect(threshold).toBeFocused();
			await expect(method).toHaveCount(0);
			await threshold.selectOption("BLOCK_ONLY_HIGH");
			await method.selectOption("SEVERITY");
			await approve();
			await expect(review).toContainText("Hate speech — BLOCK_ONLY_HIGH, method SEVERITY.");
			await threshold.selectOption("");
			await expect(method).toHaveCount(0);
			await expect(status).toHaveText("Hate speech method cleared.");
			await expect(consent).toHaveCount(0);
			await expect(queue).toBeDisabled();
			await threshold.selectOption("BLOCK_LOW_AND_ABOVE");
			await expect(method).toHaveValue("");
			await method.selectOption("PROBABILITY");
			await safety.press("Space");
			await expect(method).toBeHidden();
			await expect(thinking).toBeVisible();
			await expect(thinking).toHaveText(defaultThinking);
			await level.selectOption("HIGH");
			await expect(thinking).toHaveText("Thinking level set to HIGH.");
			await approve();
			await budget.fill("0");
			await expect(level).toHaveValue("");
			await expect(status).toHaveText(
				"Thinking level cleared. Siluet sends only one thinking setting.",
			);
			await expect(consent).toHaveCount(0);
			await expect(queue).toBeDisabled();
			await expect(thinking).toHaveText("Legacy thinking budget set to 0 tokens.");
			await approve();
			await level.selectOption("HIGH");
			await expect(budget).toHaveValue("");
			await expect(status).toHaveText(
				"Thinking budget cleared. Siluet sends only one thinking setting.",
			);
			await expect(consent).toHaveCount(0);
			await expect(queue).toBeDisabled();
			await expect(thinking).toHaveText("Thinking level set to HIGH.");
			await approve();
			await level.selectOption("");
			await expect(consent).toHaveCount(0);
			await expect(queue).toBeDisabled();
			await expect(thinking).toHaveText(defaultThinking);
			for (const invalid of ["-1", "24577", "1.5", "1.00000000000000001"]) {
				await budget.fill(invalid);
				await expect(open).toBeDisabled();
			}
			await budget.fill("0");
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
			await approve();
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
			await expect(review.locator("[data-studio-contract]")).toContainText(
				/gemini-3.1-flash-image-official is verified.*number options.*recording-provider fixtures.*6de977f/,
			);
			await approve();
			await expect(expectedType).toContainText("PNG, requested as image/png");
			await format.selectOption("image/jpeg");
			await expect(consent).toHaveCount(0);
			await expect(queue).toBeDisabled();
			await expect(quality).toHaveValue("");
			await expect(quality).toHaveAccessibleDescription(
				/Siluet accepts whole numbers from 0 to 100.*ToAPIs documents no range or default/,
			);
			for (const invalid of ["-1", "101", "1.5", "1.00000000000000001"]) {
				await quality.fill(invalid);
				await expect(quality).toHaveAttribute("aria-invalid", "true");
				await expect(open).toBeDisabled();
			}
			await quality.fill("100");
			await expect(review).toContainText("JPEG quality set to 100.");
			await format.selectOption("image/webp");
			await expect(quality).toHaveCount(0);
			await expect(status).toHaveText("JPEG quality cleared.");
			await expect(expectedType).toContainText("WebP, requested as image/webp");
			await expect(review).not.toContainText(/JPEG quality (set to|left out)/);
			await format.selectOption("image/jpeg");
			await expect(quality).toHaveValue("");
			await approve();
			await expect(expectedType).toContainText("JPEG, requested as image/jpeg");
			await expect(review).toContainText("JPEG quality left out: model default undocumented.");
			await quality.fill("0");
			await expect(consent).toHaveCount(0);
			await expect(queue).toBeDisabled();
			await approve();
			await expect(expectedType).toContainText("JPEG, requested as image/jpeg");
			await expect(review).toContainText("JPEG quality set to 0.");
			await expect(review).toContainText("ToAPIs acceptance is unverified.");
			await expect(thinking).toBeVisible();
			await expect(thinking).toHaveText("Legacy thinking budget set to 0 tokens.");
			await expect(review).toContainText("Hate speech — BLOCK_LOW_AND_ABOVE, method PROBABILITY.");
			await expect(review).toContainText("Civic integrity — provider default.");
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
					metadata: {
						...samplingRequest(
							model,
							{ temperature: 0.12345, topP: 0.67891 },
							{ mimeType: "image/jpeg", compressionQuality: 0 },
						).wire.metadata,
						thinkingConfig: { thinkingBudget: 0 },
						safetySettings: [
							{
								category: "HARM_CATEGORY_HATE_SPEECH",
								threshold: "BLOCK_LOW_AND_ABOVE",
								method: "PROBABILITY",
							},
						],
					},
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
		[...geminiOutputModels, "gemini-3.1-flash-image-preview"],
		{ provider: { taskModel: model } },
	);
});

test("Run again restores Gemini thinking, sampling and JPEG quality, and respects Save prompts opt-out", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withEditStudio(
		page,
		"toapis",
		"rejected",
		async ({ origin, fixtures }) => {
			const {
				picker,
				safety,
				threshold,
				method,
				level,
				budget,
				thinking,
				temperature,
				topP,
				format,
				quality,
				approve,
				queue,
			} = controls(page);
			const submit = async () => {
				await approve();
				await queue.click();
				await viewQueuedJob(page);
			};
			await page.goto(`${origin}/image`);
			await picker.selectOption(`toapis:${model}`);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await temperature.fill("0");
			await topP.fill("0.9876");
			await format.selectOption("image/jpeg");
			await quality.fill("0");
			await budget.fill("0");
			await safety.click();
			await threshold.selectOption("BLOCK_ONLY_HIGH");
			await method.selectOption("SEVERITY");
			await submit();
			const again = page.getByRole("link", { name: "Run again", exact: true });
			await again.click();
			await safety.click();
			await expect(threshold).toHaveValue("BLOCK_ONLY_HIGH");
			await expect(method).toHaveValue("SEVERITY");
			await threshold.selectOption("");
			await expect(temperature).toHaveValue("0");
			await expect(topP).toHaveValue("0.9876");
			await expect(format).toHaveValue("image/jpeg");
			await expect(quality).toHaveValue("0");
			await expect(budget).toHaveValue("0");
			await expect(level).toHaveValue("");
			await budget.fill("");
			await expect(thinking).toHaveText(defaultThinking);
			await topP.fill("");
			await quality.fill("");
			await submit();
			await again.click();
			await expect(budget).toHaveValue("");
			await expect(level).toHaveValue("");
			await expect(thinking).toHaveText(defaultThinking);
			expect(fixtures.submissions[1]).not.toHaveProperty("metadata.thinkingConfig");
			expect(fixtures.submissions[1]).not.toHaveProperty("metadata.safetySettings");
			expect(fixtures.submissions[1]).toHaveProperty("metadata.imageOutputOptions", {
				mimeType: "image/jpeg",
			});
			await expect(temperature).toHaveValue("0");
			await expect(topP).toHaveValue("");
			await expect(format).toHaveValue("image/jpeg");
			await expect(quality).toHaveValue("");
			await page.goto(`${origin}/settings/privacy`);
			const save = page.getByRole("switch", { name: "Save prompts" });
			await save.click();
			await page.getByRole("button", { name: "Turn off and delete" }).click();
			await expect(save).not.toBeChecked();
			await page.goto(`${origin}/image`);
			await picker.selectOption(`toapis:${model}`);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await temperature.fill("0.42");
			await format.selectOption("image/jpeg");
			await quality.fill("85");
			await level.selectOption("HIGH");
			await submit();
			await expect(page.getByText("Prompt not saved.", { exact: true })).toBeVisible();
			await expect(again).toHaveCount(0);
			expect(fixtures.submissions).toHaveLength(3);
			expect(fixtures.submissions[2]).toHaveProperty("metadata.thinkingConfig", {
				thinkingLevel: "HIGH",
			});
		},
		undefined,
		[model],
		{ provider: { taskModel: model } },
	);
});
