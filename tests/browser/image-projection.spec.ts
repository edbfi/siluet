import { expect } from "@playwright/test";
import { withEditStudio } from "./edit-studio-fixture";
import { test } from "./studio-test";

for (const failure of ["setup", "stream"] as const) {
	test(`Image Studio can recover after a catalog decoder ${failure} failure`, async ({ page }) => {
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await page.addInitScript((failure) => {
			window.DecompressionStream = new Proxy(DecompressionStream, {
				construct(target, args) {
					if (!sessionStorage.getItem("test-image-decoder-failure"))
						return Reflect.construct(target, args);
					if (failure === "setup") throw new Error("Cannot initialize the decoder");
					return new TransformStream({
						transform(_bytes, controller) {
							controller.error(new Error("Cannot decode the catalog"));
						},
					});
				},
			});
		}, failure);

		await withEditStudio(page, "poyo", "completed", async ({ origin, fixtures }) => {
			await page.goto(`${origin}/jobs`);
			const studio = page.getByRole("link", { name: "Image Studio", exact: true });
			await page.evaluate(() => sessionStorage.setItem("test-image-decoder-failure", "1"));
			await studio.click();
			await expect(page.getByRole("status").filter({ hasText: "Reload the page." })).toHaveText(
				"Image Studio couldn't load its model options. Reload the page.",
			);
			await page.getByRole("link", { name: "Jobs", exact: true }).click();
			await expect(page).toHaveURL(`${origin}/jobs`);
			await page.evaluate(() => sessionStorage.removeItem("test-image-decoder-failure"));
			await studio.click();
			await expect(page.getByLabel("Model", { exact: true })).toHaveValue("seedream-5.5");
			expect(errors).toEqual([]);
			expect(fixtures.submissions).toHaveLength(0);
		});
	});
}
