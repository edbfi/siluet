import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { imageJobStore } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import { changeNanoHistory } from "../../src/lib/server/db/nano-continuation";
import { editedPng } from "../fixtures/reference-edit";
import { withEditStudio } from "./edit-studio-fixture";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const model = "gemini-nano-banana-2.1-official";

test("Continue saves a Nano follow-up once and reopens it offline without retaining the parent prompt", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures, restart, assertPrivate }) => {
			await page.goto(`${origin}/image`);
			const picker = page.getByLabel("Model", { exact: true });
			await picker.selectOption(`toapis:${model}`);
			const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
			const tier = page.getByLabel("Resolution", { exact: true });
			const size = page.getByLabel("Size", { exact: true });
			const review = page.getByRole("region", { name: "Review request" });
			const open = review.getByRole("button", { name: "Review request", exact: true });
			const consent = review.getByLabel("I accept the unknown cost of this request.");
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			const submit = async () => {
				await expect(consent).not.toBeChecked();
				await expect(queue).toBeDisabled();
				await consent.check();
				// The final parent check shares the status reader's minimum interval.
				const queued = page.waitForResponse(
					(response) =>
						response.url() === `${origin}/image/queue` && response.request().method() === "POST",
					{ timeout: 25_000 },
				);
				await queue.click();
				expect((await queued).ok()).toBe(true);
				await viewQueuedJob(page);
				const link = page.getByRole("link", { name: "Open saved image" });
				await expect(link).toBeVisible({ timeout: 25_000 });
				return link.getAttribute("href");
			};
			await prompt.fill("A paper kite");
			await tier.selectOption("2K");
			await size.selectOption("3:2");
			await open.click();
			await submit();
			const follow = page.getByRole("link", { name: "Continue", exact: true });
			const parent = new URL(page.url()).pathname.split("/").at(-1);
			await expect(follow).toHaveAttribute("href", `/image?continue=${parent}`);
			const statusReads = () =>
				fixtures.requests.filter(({ path }) => path === fixtures.statusPaths[0]).length;
			const before = statusReads();
			await follow.click();
			await expect(page.getByText(`Continuing job ${parent}`, { exact: true })).toBeVisible();
			await expect(page).toHaveURL(`${origin}/image`);
			await expect(prompt).toHaveValue("");
			await expect(size).toHaveValue("3:2");
			await expect(tier).toHaveValue("2K");
			const mode = page.getByLabel("Operation", { exact: true });
			await mode.selectOption("reference-image-edit");
			await expect(page.getByText(`Continuing job ${parent}`, { exact: true })).toBeVisible();
			await expect(page.locator("input[type=file]")).toHaveCount(0);
			await mode.selectOption("text-to-image");
			await prompt.fill("Turn the sky orange");
			await page.route(
				"**/image/review",
				(route) => route.fulfill({ status: 400, json: { error: "invalid" } }),
				{ times: 1 },
			);
			await open.click();
			await expect(review).toContainText(
				"This job is unavailable for a follow-up. Start fresh or check Jobs.",
			);
			await open.click();
			await expect(review).toContainText("How ToAPIs bills earlier turns is unknown.");
			await expect(review).not.toContainText("toapis-reference-edit-fixture-1");
			expect(statusReads()).toBe(before);
			const saved = await submit();
			if (!saved) throw Error("Missing child");
			expect(statusReads()).toBe(before + 1);
			expect(fixtures.submissions).toHaveLength(2);
			expect(fixtures.submissions[0]).not.toHaveProperty("previous_task_id");
			expect(fixtures.submissions[1]).toMatchObject({
				model,
				prompt: "Turn the sky orange",
				size: "3:2",
				previous_task_id: "toapis-reference-edit-fixture-1",
				metadata: { resolution: "2K" },
			});
			const child = page.url();
			await page.goto(`${origin}/settings/privacy`);
			const save = page.getByRole("switch", { name: "Save prompts" });
			await save.click();
			await page.getByRole("button", { name: "Turn off and delete" }).click();
			await expect(save).not.toBeChecked();
			await page.goto(child);
			await follow.click();
			await expect(page.getByText(/^Continuing job /)).toBeVisible();
			await expect(size).toHaveValue("");
			await expect(tier).toHaveValue("");
			const fresh = page.getByRole("button", { name: "Start fresh" });
			await fresh.press("Enter");
			await expect(page.getByText(/^Continuing job /)).toHaveCount(0);
			const notice = page.getByText(
				"Starting fresh. This request excludes the earlier conversation.",
			);
			await expect(notice).toBeFocused();
			await page.goBack();
			await follow.click();
			await expect(page.getByText(/^Continuing job /)).toBeVisible();
			await picker.selectOption("seedream-5.5");
			await expect(notice).toBeVisible();
			await expect(page.getByText(/^Continuing job /)).toHaveCount(0);
			await prompt.fill("My unsent draft");
			await page.goBack();
			await expect(page).toHaveURL(child);
			await page.route("**/jobs/prompts/state", (route) => route.fulfill({ status: 503 }), {
				times: 1,
			});
			await follow.click();
			await expect(
				page.getByText("Couldn’t open this follow-up. Try again from Jobs."),
			).toBeVisible();
			await fresh.press("Enter");
			await expect(notice).toBeFocused();
			await expect(prompt).toHaveValue("My unsent draft");
			await page.goto(`${origin}/image?continue=${parent}&slot=1`);
			await expect(page.getByText("This job is unavailable for a follow-up.")).toBeVisible();
			await expect(prompt).toHaveCount(0);
			await expect(page).toHaveURL(`${origin}/image`);
			await page.getByRole("link", { name: "Image Studio", exact: true }).click();
			await expect(prompt).toBeVisible();
			await expect(notice).toBeVisible();
			await fixtures.stop();
			// Simulate an interrupted parent check. Jobs must not offer a second check after restart.
			await restart(async (directory) => {
				const db = await openInstallation(directory);
				try {
					const job = await imageJobStore(db).get(new URL(child).pathname.slice("/jobs/".length));
					if (!job) throw Error("Missing completed follow-up");
					expect(
						await db.use((conn) =>
							conn.transaction((tx) =>
								changeNanoHistory(tx, job, null, { from: null, to: crypto.randomUUID() }),
							),
						),
					).toBe(true);
				} finally {
					await db.close();
				}
			});
			await page.goto(child);
			await expect(page.getByText(/A follow-up check is pending or was interrupted/)).toBeVisible();
			await expect(follow).toHaveCount(0);
			await page.goto(origin + saved);
			const download = page.waitForEvent("download");
			await page.getByRole("link", { name: "Download image", exact: true }).click();
			expect(await readFile(await (await download).path())).toEqual(editedPng);
			await assertPrivate();
		},
		undefined,
		[model],
		{ provider: { taskModel: model, continuationAvailable: true } },
	);
});
