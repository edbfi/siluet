import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { d4Disclosure } from "../../src/lib/shared/media-catalog/filtering";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { editedImagePath, editedPng } from "../fixtures/reference-edit";
import { prompt, withEditStudio } from "./edit-studio-fixture";
import { installMuseTask } from "./muse-fixture";
import { ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const model = "muse-image";
const successor = "muse-image-2";
const models = [model, successor];

async function checkSavedImage(page: Page) {
	await expect(page.getByText("PNG · ")).toBeVisible();
	await expect(page.getByRole("img", { name: /Saved image from job/ })).toHaveAttribute(
		"src",
		/^blob:/,
	);
	const downloading = page.waitForEvent("download");
	await page.getByRole("link", { name: "Download image", exact: true }).click();
	expect(await readFile(await (await downloading).path())).toEqual(editedPng);
}

test("ToAPIs Muse Image 2 holds edits and saves one text request after unknown-cost consent", async ({
	page,
}) => {
	test.setTimeout(60_000);
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures, restart, assertPrivate, assertOneSubmission }) => {
			const before = fixtures.requests.length;
			await page.goto(`${origin}/image`);
			await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${successor}`);
			await expect(page.getByLabel("Operation", { exact: true })).toHaveCount(0);
			await expect(page.getByText("Create image", { exact: true })).toBeVisible();
			await expect(page.getByText(/Edit with references · Review only/)).toBeVisible();
			await expect(page.getByRole("group", { name: "Reference images" })).toHaveCount(0);
			await expect(page.getByLabel("Size", { exact: true })).toHaveValue("1:1");
			await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("2K");
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(`  ${prompt}  `);
			const review = page.getByRole("region", { name: "Review request" });
			await review.getByRole("button", { name: "Review request" }).click();
			await expect(review).toContainText(d4Disclosure("toapis"));
			await expect(review.locator("[data-studio-contract]")).toContainText(
				/2026-12-18 .*0367a53.*minimax-h3-image/,
			);
			const consent = review.getByLabel("I accept the unknown cost of this request.");
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await expect(consent).not.toBeChecked();
			await expect(queue).toBeDisabled();
			await consent.check();
			await expect(queue).toBeEnabled();
			expect(fixtures.requests).toHaveLength(before);
			await queue.click();
			await viewQueuedJob(page);
			const saved = page.getByRole("link", { name: "Open saved image" });
			await expect(saved).toBeVisible({ timeout: 20_000 });
			const gallery = await saved.getAttribute("href");
			expect(gallery).toMatch(/^\/gallery\//);
			assertOneSubmission();
			expect(fixtures.uploads).toEqual([]);
			expect(fixtures.submissions).toEqual([
				{ model: successor, prompt, resolution: "2K", size: "1:1", n: 1, disable_nsfw: false },
			]);
			expect(fixtures.mediaStatuses).toEqual([200]);
			await assertPrivate();
			await fixtures.stop();
			await restart();
			await page.goto(origin + gallery);
			await checkSavedImage(page);
			await assertPrivate();
		},
		undefined,
		models,
		{ provider: { taskModel: successor } },
	);
});

for (const operation of ["text-to-image", "reference-image-edit"] as const) {
	test(`ToAPIs holds Muse Image while an earlier ${operation} saves once`, async ({ page }) => {
		test.setTimeout(60_000);
		await withEditStudio(
			page,
			"toapis",
			"completed",
			async ({ origin, fixtures, restart, assertPrivate, post }) => {
				const before = fixtures.requests.length;
				await page.goto(`${origin}/image`);
				await page.getByLabel("Model", { exact: true }).selectOption(`toapis:${model}`);
				const panel = page.getByRole("region", { name: "Review request" });
				await expect(panel.getByRole("status")).toContainText("availability is unconfirmed");
				await expect(page.getByRole("button", { name: /^Queue/ })).toHaveCount(0);
				await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveCount(0);
				expect(fixtures.requests).toHaveLength(before);
				const task = "toapis-reference-edit-fixture-1";
				fixtures.statusPaths.push(`/toapis/status/${task}`);
				const prior = await restart((directory) => installMuseTask(directory, operation, task));
				if (!prior) throw Error("Missing historical Muse task");
				await page.goto(`${origin}/jobs/${prior.id}`);
				ownerRequest(page).reset();
				expect((await post("/image/review", prior.request)).status()).toBe(400);
				expect((await post("/image/queue", prior.unused)).status()).toBe(409);
				expect(
					(await post("/image/queue", { ...prior.click, acceptUnknown: false })).status(),
				).toBe(400);
				const gallery = `/gallery/${prior.id}`;
				await expect(page.getByRole("link", { name: "Open saved image" })).toHaveAttribute(
					"href",
					gallery,
					{ timeout: 20_000 },
				);
				expect(fixtures.uploads).toEqual([]);
				expect(fixtures.submissions).toEqual([]);
				expect(fixtures.requests.slice(before)).toEqual([
					{ path: fixtures.statusPaths[0], method: "GET", key: providerFixtureKeys.toapis },
					{ path: editedImagePath, method: "GET", key: null },
				]);
				await assertPrivate();
				await fixtures.stop();
				await restart();
				await page.goto(origin + gallery);
				ownerRequest(page).reset();
				const replay = await post("/image/queue", prior.click);
				expect(replay.status()).toBe(200);
				expect(await replay.json()).toEqual({ jobId: prior.id });
				await checkSavedImage(page);
				await assertPrivate();
			},
			undefined,
			models,
			{ provider: { taskModel: model } },
		);
	});
}
