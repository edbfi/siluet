import { expect, type Page } from "@playwright/test";
import { markedFile } from "../fixtures/local-image";
import { prompt, providerPayload, uploadConsent, withEditStudio } from "./edit-studio-fixture";
import { test } from "./studio-test";

async function pendingEdit(page: Page, origin: string, chooseRatio: boolean) {
	await page.goto(`${origin}/image`);
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
	await page.getByLabel("Operation", { exact: true }).selectOption("edit");
	if (chooseRatio)
		await page.getByRole("combobox", { name: "Aspect ratio", exact: true }).selectOption("16:9");
	const stage = Promise.withResolvers<void>();
	await page.route("**/image/files/*", async (route) => {
		if (route.request().method() === "POST") await stage.promise;
		await route.fallback();
	});
	const file = page.getByLabel("Reference image 1", { exact: true });
	await file.setInputFiles(await markedFile("png"));
	await expect(file).toHaveAccessibleDescription(/Sending to Siluet/);
	const panel = page.getByRole("region", { name: "Review request", exact: true });
	const inspect = panel.getByRole("button", { name: "Review request", exact: true });
	await expect(panel).toContainText("Slot 1 · First upload");
	await expect(uploadConsent(page)).toHaveCount(0);
	await inspect.click();
	return { panel, inspect, stage, file };
}

test("Queue when ready renews Review, then an unchanged edit reuses its upload with separate consent", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures, assertPrivate }) => {
		const requests: string[] = [];
		page.on("request", (request) => {
			const path = new URL(request.url()).pathname;
			if (path === "/image/file-review") requests.push("review");
			if (path === "/image/file-queue")
				requests.push(request.postDataJSON().whenReady ? "automatic" : "manual");
		});
		const { panel, inspect, stage } = await pendingEdit(page, origin, true);
		const intent = panel.getByRole("button", { name: "Queue when ready" });
		const edit = panel.getByRole("checkbox", { name: /unknown cost .*fallback/ });
		const upload = uploadConsent(page);
		const activity = page.getByRole("region", { name: "Activity" });
		try {
			await edit.check();
			await expect(intent).toBeDisabled();
			await upload.check();
			await intent.click();
			await expect(activity).toContainText("Preparing files · will queue when ready");
			await activity.getByRole("button", { name: "Cancel" }).click();
			await expect(panel).toContainText("Queue cancelled.");
			expect(requests).toEqual(["review"]);
			await intent.click();
			await expect(panel).toContainText("Preparing files · will queue when ready");
			expect(fixtures.uploads).toHaveLength(0);
		} finally {
			stage.resolve();
		}
		const receipt = panel.getByRole("link", { name: "View job" });
		await expect(receipt).toBeVisible();
		const first = await receipt.getAttribute("href");
		await expect.poll(() => fixtures.submissions.length).toBe(1);
		const field = page.getByRole("textbox", { name: "Prompt", exact: true });
		await expect(panel).toContainText("Reusing this upload · No expiry supplied by ToAPIs");
		await field.fill(`${prompt} edited`);
		await expect(panel).toContainText("Starts a new batch.");
		await expect(panel).toContainText("Slot 1 · First upload");
		await field.fill(prompt);
		await expect(panel).toContainText("Adds job 2 to this batch.");
		await expect(panel).toContainText("Reusing this upload · No expiry supplied by ToAPIs");
		await expect(upload).toHaveCount(0);
		await expect(edit).toHaveCount(0);
		expect(requests).toEqual(["review", "review", "automatic"]);
		await inspect.click();
		await expect(panel).toContainText("Adds job 2 to this batch.");
		await expect(panel).toContainText("Reusing this upload · No expiry supplied by ToAPIs");
		await expect(upload).toHaveCount(0);
		await expect(edit).not.toBeChecked();
		await expect(panel.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
		await edit.check();
		await panel.getByRole("button", { name: "Queue 1 request" }).click();
		await expect(receipt).not.toHaveAttribute("href", first ?? "");
		const payload = providerPayload("toapis", [fixtures.hosted], prompt, "16:9");
		await expect.poll(() => fixtures.submissions).toEqual([payload, payload]);
		expect(requests).toEqual(["review", "review", "automatic", "review", "manual"]);
		expect(fixtures.uploads).toHaveLength(1);
		await receipt.click();
		await expect(page.getByRole("link", { name: "Previous job" })).toHaveAttribute(
			"href",
			first ?? "",
		);
		await expect(page.getByRole("heading", { name: "Job 2 of 2" })).toBeVisible();
		await page.getByRole("link", { name: /Copy 1 · used · Shared attempts/ }).click();
		await expect(page.getByRole("heading", { name: "Batch · 2 jobs" })).toBeVisible();
		await expect(page.getByText(/Assigned to 2, used by 2/)).toContainText("1 of 6 attempts sent");
		await expect(page.getByRole("link", { name: "Job 1 · used" })).toHaveAttribute(
			"href",
			first ?? "",
		);
		await assertPrivate(false);
	});
});

test("automatic framing needs a final click when the pending reference determines the ratio", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		const { panel, stage, file } = await pendingEdit(page, origin, false);
		try {
			await expect(panel).toContainText("Waiting for aspect ratio");
			await panel.getByRole("button", { name: "Review when ready" }).click();
			await expect(panel).toContainText("Preparing files · will open Review when ready");
		} finally {
			stage.resolve();
		}
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
		await expect(uploadConsent(page)).not.toBeChecked();
		await expect(panel.getByRole("button", { name: "Queue 1 request" })).toBeDisabled();
		expect(fixtures.uploads).toHaveLength(0);
		expect(fixtures.submissions).toHaveLength(0);
		const ratio = page.getByRole("combobox", { name: "Aspect ratio", exact: true });
		await expect(ratio).toHaveValue("4:3");
		await panel.getByRole("checkbox", { name: /unknown cost .*fallback/ }).check();
		await uploadConsent(page).check();
		await panel.getByRole("button", { name: "Queue 1 request" }).click();
		await expect(panel).toContainText("Adds job 2 to this batch.");
		await ratio.selectOption("16:9");
		await expect(panel).toContainText("Starts a new batch.");
		await ratio.selectOption("4:3");
		await expect(panel).toContainText("Adds job 2 to this batch.");
	});
});
