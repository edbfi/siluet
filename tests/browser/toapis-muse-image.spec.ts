import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { editedImagePath, editedPng } from "../fixtures/reference-edit";
import { withEditStudio } from "./edit-studio-fixture";
import { installMuseTask } from "./muse-fixture";
import { ownerRequest } from "./owner-session";
import { test } from "./studio-test";

const model = "muse-image";
const models = [model, "muse-image-2"];

for (const operation of ["text-to-image", "reference-image-edit"] as const) {
	test(`ToAPIs holds Muse Image and its replacement while an earlier ${operation} saves once`, async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await withEditStudio(
			page,
			"toapis",
			"completed",
			async ({ origin, fixtures, restart, assertPrivate, post }) => {
				const before = fixtures.requests.length;
				await page.goto(`${origin}/image`);
				const picker = page.getByLabel("Model", { exact: true });
				for (const id of models) {
					await picker.selectOption(`toapis:${id}`);
					const panel = page.getByRole("region", { name: "Review request" });
					await expect(panel.getByRole("status")).toContainText(
						id === model ? "availability is unconfirmed" : "request contract",
					);
					await expect(page.getByRole("button", { name: /^Queue/ })).toHaveCount(0);
					await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveCount(0);
				}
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
				await expect(page.getByText("PNG · ")).toBeVisible();
				const downloading = page.waitForEvent("download");
				await page.getByRole("link", { name: "Download image", exact: true }).click();
				expect(await readFile(await (await downloading).path())).toEqual(editedPng);
				await assertPrivate();
			},
			undefined,
			models,
			{ provider: { taskModel: model } },
		);
	});
}
