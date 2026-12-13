import { expect, type Page } from "@playwright/test";

export const c2Prompt = "A painted rectangle moves across blue paper.";

export function c2Composer(page: Page) {
	const resolution = page.getByRole("combobox", { name: "Resolution" });
	const tier = resolution.locator('option[value="1080p"]');
	const ratio = (name: string) => page.getByRole("radio", { name, exact: true });
	const duration = page.getByRole("combobox", { name: "Duration (seconds)" });
	const audio = page.getByRole("checkbox", { name: "Generate audio" });
	const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
	const review = page.getByRole("region", { name: "Review", exact: true });

	async function settings(size: string, aspect = "16:9", seconds = "4", sound = false) {
		await expect(resolution).toHaveValue(size);
		await expect(ratio(aspect)).toBeChecked();
		await expect(duration).toHaveValue(seconds);
		await expect(audio).toBeChecked({ checked: sound });
		await expect(resolution.locator('option[value="4k"]')).toBeDisabled();
	}

	async function blocked(aspect = "16:9", seconds = "4", sound = false) {
		await settings("720p", aspect, seconds, sound);
		await expect(tier).toBeDisabled();
		// Even a forced change event must leave both the selected option and the draft intact.
		await resolution.evaluate((select: HTMLSelectElement) => {
			select.value = "1080p";
			select.dispatchEvent(new Event("change", { bubbles: true }));
		});
		await settings("720p", aspect, seconds, sound);
	}

	async function restore() {
		await settings("720p");
		await expect(tier).toBeEnabled();
		await resolution.selectOption("1080p");
		await settings("1080p");
	}

	return {
		prompt,
		review,
		blocked,
		settings,
		tier,
		duration,
		audio,
		ratio,
		async requestReview() {
			const reviewed = page.waitForResponse("**/video/review");
			await page.getByRole("button", { name: "Review request" }).press("Enter");
			return reviewed;
		},
		async queue() {
			const button = review.getByRole("button", { name: "Queue 1 request" });
			await expect(button).toBeDisabled();
			await review
				.getByRole("checkbox", { name: "I accept the estimate and Gallery Save limitations." })
				.check();
			await expect(button).toBeDisabled();
			await review.getByRole("checkbox", { name: /no enable_safety_checker field/ }).check();
			const queued = page.waitForResponse("**/video/queue");
			await button.press("Enter");
			return queued;
		},
		async switchOptions() {
			await settings("1080p");
			await ratio("21:9").check();
			await blocked("21:9");
			await ratio("16:9").check();
			await restore();
			await duration.selectOption("5");
			await blocked("16:9", "5");
			await duration.selectOption("4");
			await restore();
			await audio.check();
			await blocked("16:9", "4", true);
			await audio.uncheck();
			await restore();
		},
	};
}
