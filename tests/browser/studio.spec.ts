import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { fixtureKeys } from "../fixtures/driver";
import type { BuiltStudio } from "./built-studio";
import { answerJobs, changeStudio, fixtureJob } from "./fixture-studio";
import { openFile, test } from "./studio-test";

async function connect(page: Page, studio: BuiltStudio) {
	await page.goto(`${studio.origin}/settings/providers`);
	await page.getByLabel("API key").fill(fixtureKeys.valid);
	await page.getByRole("button", { name: "Connect" }).click();
	await expect(page.getByText("Connected", { exact: true })).toBeVisible();
}
async function choose(page: Page, search: string, name: string) {
	await page.getByRole("combobox", { name: "Model" }).fill(search);
	await page.getByRole("option", { name }).click();
}
const visit = (page: Page, name: string) =>
	page.getByRole("navigation", { name: "Studio navigation" }).getByRole("link", { name }).click();
const prompt = (page: Page) => page.getByLabel("Prompt", { exact: true });
const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true });
const recent = (page: Page) =>
	page.getByRole("region", { name: "Recent jobs" }).getByRole("listitem");
const picture = (folder: string) => join(folder, "tide.webp");

test("five quick sends each take the draft as it is, share one upload and show up at once", async ({
	page,
	studio,
	folder,
}) => {
	const seen = await answerJobs(page, folder);
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("A harbor at dawn");
	await page.getByLabel("Add image for Images").setInputFiles(picture(folder));
	await expect(page.getByRole("button", { name: "Preview Images 1" })).toBeVisible();

	for (let press = 0; press < 3; press++) await send(page).click();
	await prompt(page).fill("A harbor at dusk");
	await prompt(page).press("ControlOrMeta+Enter");
	await prompt(page).press("ControlOrMeta+Enter");
	// The cursor stays where the user was typing.
	await expect(prompt(page)).toBeFocused();

	await expect.poll(() => seen.sends.length).toBe(5);
	expect(seen.sends.map(({ input }) => input.prompt).sort()).toEqual([
		"A harbor at dawn",
		"A harbor at dawn",
		"A harbor at dawn",
		"A harbor at dusk",
		"A harbor at dusk",
	]);
	expect(new Set(seen.sends.map(({ sendId }) => sendId)).size).toBe(5);
	expect(new Set(seen.sends.flatMap(({ attachments }) => attachments)).size).toBe(1);
	expect(seen.uploads).toEqual(["POST tide.webp"]);
	await expect(recent(page).getByText("Waiting to send")).toHaveCount(5);

	// The draft is still there after a look at the results.
	await visit(page, "Jobs");
	await expect(page.getByRole("heading", { name: "Sketch 1" })).toHaveCount(6);
	await page.getByRole("button", { name: "Cancel: Sketch 1" }).first().click();
	await expect(page.getByText("Not sent", { exact: true })).toBeVisible();
	await visit(page, "Image Studio");
	await expect(prompt(page)).toHaveValue("A harbor at dusk");
	await expect(page.getByRole("button", { name: "Preview Images 1" })).toBeVisible();
	expect(seen.uploads).toEqual(["POST tide.webp"]);
});

test("a send whose answer is lost is repeated as the same send, and a refused one waits", async ({
	page,
	studio,
	folder,
}) => {
	const seen = await answerJobs(page, folder);
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("A harbor");

	const ids: string[] = [];
	await page.route(
		"**/send",
		(route) => {
			ids.push(route.request().postDataJSON().sendId);
			return route.abort("connectionreset");
		},
		{ times: 2 },
	);
	await send(page).click();
	await expect(page.getByText("Siluet does not answer. Trying again…")).toBeVisible();
	await expect.poll(() => seen.sends.length).toBe(1);
	expect(ids).toEqual([seen.sends[0]?.sendId, seen.sends[0]?.sendId]);
	await expect(recent(page).getByText("Waiting to send")).toHaveCount(1);

	await page.route(
		"**/send",
		(route) => {
			ids.push(route.request().postDataJSON().sendId);
			return route.fulfill({ status: 409, json: { message: "The disk is full." } });
		},
		{ times: 1 },
	);
	await send(page).click();
	const alert = page.getByRole("alert").filter({ hasText: "Not sent." });
	await expect(alert).toContainText("The disk is full.");
	// A later edit does not change what is tried again.
	await prompt(page).fill("Something else");
	await page.getByRole("button", { name: "Try again" }).click();
	await expect(alert).toHaveCount(0);
	expect(seen.sends[1]).toMatchObject({ sendId: ids[2], input: { prompt: "A harbor" } });
});

test("a failed upload can be repeated, and an uncleaned image needs a decision", async ({
	page,
	studio,
	folder,
}) => {
	const seen = await answerJobs(page, folder);
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("A harbor");
	await page.route("**/attachments/*", (route) => route.abort("connectionreset"), { times: 1 });
	await page.getByLabel("Add image for Images").setInputFiles(picture(folder));
	await expect(page.getByText("Upload failed. Siluet did not answer.")).toBeVisible();
	await expect(page.getByText("Jobs that use it wait until you retry.")).toBeVisible();

	await page.route(
		"**/attachments/*",
		(route) => {
			expect(route.request().headers()["x-send-unchanged"]).toBeUndefined();
			return route.fulfill({
				status: 422,
				json: { message: "Its metadata could not be removed.", uncleaned: true },
			});
		},
		{ times: 1 },
	);
	await page.getByRole("button", { name: "Retry: tide.webp" }).click();
	await expect(page.getByText("Its metadata could not be removed.")).toBeVisible();
	const unchanged = page.waitForRequest(
		(request) => request.headers()["x-send-unchanged"] === "true",
	);
	await page.getByRole("button", { name: "Send unchanged: tide.webp" }).click();
	await unchanged;
	await expect(page.getByRole("button", { name: "Send unchanged: tide.webp" })).toHaveCount(0);
	expect(seen.uploads).toEqual(["POST tide.webp"]);
	await page.getByRole("button", { name: "Remove Images 1" }).click();
	await expect.poll(() => seen.uploads.at(-1)).toBe("DELETE");
});

test("without a key the studio links to Settings and sends nothing", async ({
	page,
	studio,
	folder,
}) => {
	const seen = await answerJobs(page, folder);
	await page.goto(`${studio.origin}/video`);
	await choose(page, "reel", "Reel 2 (Extend)");
	await expect(page.getByText(/^Model list from 2 days ago$/)).toBeVisible();
	await expect(send(page)).toHaveCount(0);
	await prompt(page).fill("Waves");
	await prompt(page).press("ControlOrMeta+Enter");
	// A clip is previewed and measured in the page, under its content policy.
	await page.getByLabel("Add video for Video").setInputFiles(join(folder, "tide.webm"));
	await expect(page.getByRole("button", { name: "Preview Video" })).toContainText("0:04");
	await expect(page.getByText("Sent as it is", { exact: true })).toBeVisible();
	await page.getByRole("link", { name: "Add a Fixture Provider key" }).click();
	await expect(page).toHaveURL(`${studio.origin}/settings/providers`);
	expect(seen.sends).toEqual([]);
});

test("run again, use in and continue fill a studio and send nothing by themselves", async ({
	page,
	studio,
	folder,
}) => {
	const seen = await answerJobs(page, folder);
	await changeStudio(folder, ({ jobs }) => ({
		jobs: [
			...jobs,
			fixtureJob("mask", {
				title: "Reel 2",
				state: "needs-input",
				message: "Needs a mask",
				output: "video",
				model: { provider: "fixture", operation: "generate", id: "reel-2" },
				task: "task-mask",
				next: { operation: "extend", input: { parent_task_id: "task-mask" } },
				actions: ["check"],
			}),
		],
	}));
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("My own draft");

	await visit(page, "Jobs");
	await page.getByRole("link", { name: "Open job, Sketch 1" }).click();
	await expect(page.getByText("Charged: 3.5 credits")).toBeVisible();
	await page.getByRole("button", { name: "Run again" }).click();
	await expect(page).toHaveURL(`${studio.origin}/image`);
	await expect(prompt(page)).toHaveValue("Tide over black sand");
	await expect(page.getByLabel("Count", { exact: true })).toHaveValue("2");
	await page.getByRole("button", { name: "Go back to my draft" }).click();
	await expect(prompt(page)).toHaveValue("My own draft");

	await visit(page, "Jobs");
	await page.getByRole("link", { name: "Open job, Sketch 1" }).click();
	await page.getByLabel("Use in…").selectOption({ label: "Reel 2 (Extend)" });
	await page.getByRole("button", { name: "Open", exact: true }).click();
	await expect(page).toHaveURL(`${studio.origin}/video`);
	await expect(page.getByPlaceholder("Task ID")).toHaveValue("task-tide");

	await visit(page, "Jobs");
	await page.getByRole("link", { name: "Open job, Reel 2" }).click();
	await page.getByRole("button", { name: "Continue" }).click();
	await expect(page.getByText("This continues your Reel 2 job.")).toBeVisible();
	await expect(page.getByPlaceholder("Task ID")).toHaveValue("task-mask");
	await expect(page.getByLabel("Jobs per Send")).toHaveCount(0);
	expect(seen.sends).toEqual([]);
	await send(page).click();
	await expect.poll(() => seen.sends.length).toBe(1);
	expect(seen.sends[0]).toMatchObject({
		continues: "mask",
		jobs: 1,
		model: { operation: "extend" },
		input: { parent_task_id: "task-mask" },
	});
});

test("the jobs page follows a job until its files are there", async ({ page, studio, folder }) => {
	const job = fixtureJob("live", { state: "running", progress: 10, actions: ["check"] });
	await changeStudio(folder, () => ({ jobs: [job] }));
	await answerJobs(page, folder);
	await page.goto(`${studio.origin}/jobs`);
	const jobs = page.getByRole("main");
	await expect(jobs.getByText("Running 10%")).toBeVisible();
	await changeStudio(folder, () => ({ jobs: [{ ...job, progress: 55 }] }));
	await expect(jobs.getByText("Running 55%")).toBeVisible();
	const files = [{ id: "tide.webp", name: "Tide study.webp", type: "image/webp" }];
	await changeStudio(folder, () => ({ jobs: [{ ...job, state: "done", files, actions: [] }] }));
	await expect(jobs.getByText("Done", { exact: true })).toBeVisible();
	await expect(jobs.locator("img")).toHaveAttribute("src", "/media/tide.webp");
	await expect(jobs.getByRole("progressbar")).toHaveCount(0);

	await changeStudio(folder, () => ({
		jobs: [{ ...job, state: "uncertain", actions: ["check", "remove"] }],
	}));
	await page.reload();
	await expect(jobs.getByText("Siluet will not send it again.")).toBeVisible();
	await jobs.getByRole("button", { name: "Remove" }).click();
	const dialog = page.getByRole("alertdialog");
	await dialog.getByRole("button", { name: "Remove" }).click();
	await expect(jobs.getByText("Every job you send appears here")).toBeVisible();
});

test("an open file stays open while a job changes in the background", async ({
	page,
	studio,
	folder,
}) => {
	const job = fixtureJob("live", { state: "running", progress: 10 });
	await changeStudio(folder, () => ({ jobs: [job] }));
	await answerJobs(page, folder);
	await openFile(page, studio, "Tide study.webp");
	const refreshed = page.waitForResponse((response) => response.url().includes("/gallery/__data"));
	await changeStudio(folder, () => ({ jobs: [{ ...job, state: "failed" }] }));
	await refreshed;
	// The page takes in the answer just after it arrives.
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
	await expect(page.getByRole("dialog")).toBeVisible();
});
