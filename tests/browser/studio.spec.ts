import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { TOTP } from "otpauth";
import type { SendRequest } from "../../src/lib/core/contract";
import { fixtureHost, fixtureKeys } from "../fixtures/driver";
import type { BuiltStudio } from "./built-studio";
import { openFile, password, reopen, test, tileName } from "./studio-test";

async function connect(page: Page, studio: BuiltStudio) {
	await page.goto(`${studio.origin}/settings/providers`);
	await page.getByLabel("API key").fill(fixtureKeys.valid);
	await page.getByRole("button", { name: "Connect" }).click();
	await expect(page.getByText("Connected", { exact: true })).toBeVisible();
}
async function enterTextConnection(page: Page) {
	await page.getByLabel("API base URL", { exact: true }).fill(`https://${fixtureHost}/v1`);
	await page.getByLabel("Model ID", { exact: true }).fill("fixture-text");
	await page.getByLabel("API key", { exact: true }).fill("fixture-text-key");
}
async function enableSuggestions(page: Page, studio: BuiltStudio) {
	await page.goto(`${studio.origin}/settings/privacy`);
	const creative = page.getByRole("switch", { name: "Creative suggestions" });
	await creative.click();
	await expect(creative).toBeChecked();
	await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
}
async function choose(page: Page, search: string, name: string) {
	await page.getByRole("combobox", { name: "Model" }).fill(search);
	await page.getByRole("option", { name }).click();
}
async function visit(page: Page, name: string) {
	const navigation = page.getByRole("navigation", { name: "Studio navigation" });
	await navigation.getByRole("link", { name }).click();
	await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}
const prompt = (page: Page) => page.getByLabel("Prompt", { exact: true });
const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true });
const recent = (page: Page) =>
	page.getByRole("region", { name: "Recent jobs" }).getByRole("listitem");
const picture = (folder: string) => join(folder, "tide.webp");
/** The bodies of the page's own sends, and the methods of its uploads. The studio answers them. */
async function watch(page: Page) {
	const seen = { sends: [] as SendRequest[], uploads: [] as string[] };
	page.on("request", (request) => {
		const { pathname } = new URL(request.url());
		if (pathname.startsWith("/attachments/")) seen.uploads.push(request.method());
		if (pathname === "/send") seen.sends.push(request.postDataJSON());
	});
	// Chromium tells the body of a request only if it has a route.
	await page.route("**/send", (route) => route.fallback());
	return seen;
}
/** The provider takes no more requests for now, so whatever is sent next has to wait. */
const holdOff = { outcome: "refused", message: "Slow down.", retryAfterMs: 60_000 } as const;

test("the open model list starts with recent models, and a search in it stays @routes", async ({
	page,
	studio,
}) => {
	const answer = Promise.withResolvers<void>();
	await page.route("**/jobs/recent*", async (route) => {
		await answer.promise;
		await route.continue();
	});
	await page.goto(`${studio.origin}/image`);
	const field = page.getByRole("combobox", { name: "Model" });
	const list = page.getByRole("listbox", { name: "Model" });
	const used = page.getByRole("group", { name: "Recently used" });
	await field.click();
	await expect(list.getByRole("option")).toHaveAccessibleName("Sketch 1 · Takes images");
	await expect(list.getByText("Key needed")).toBeVisible();
	await list.getByRole("option").click();

	// The recent jobs arrive during a search.
	await field.fill("sket");
	const arrived = page.waitForResponse("**/jobs/recent*");
	answer.resolve();
	await arrived;
	await expect(recent(page)).not.toHaveCount(0);
	await expect(field).toHaveValue("sket");
	await page.keyboard.press("Escape");
	await expect(field).toHaveValue("Sketch 1");

	// The model is in the list twice, and only its place at the top is marked.
	await field.click();
	const marked = list.getByRole("option", { selected: true });
	await expect(marked).toHaveCount(1);
	await expect(used.getByRole("option", { selected: true })).toBeVisible();
	await field.fill("sketch");
	await expect(list.getByRole("option")).toHaveCount(1);
	await expect(marked).toHaveCount(1);
	await expect(field).toHaveValue("sketch");
});

test("the enhancer formats a draft before taking instructions and never sends it @routes", async ({
	page,
	studio,
	outside,
}) => {
	const draft = "Harbor, dawn";
	const formatted = "A harbor at dawn.";
	const edited = "A fishing harbor at dawn.";
	const instruction = "Make it misty.";
	const refined = "A misty fishing harbor at dawn.";
	outside.replies.push(formatted, refined);
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("Harbor");
	await page.getByRole("button", { name: "Prompt enhancer" }).click();
	await page.getByRole("link", { name: "Set up in Settings" }).click();
	await enterTextConnection(page);
	await page.getByRole("button", { name: "Save and return" }).click();

	await expect(prompt(page)).toHaveValue("Harbor");
	const instructions = page.getByRole("button", { name: "Add instructions" });
	await expect(instructions).toHaveCount(0);
	const settings = await page.context().newPage();
	await settings.goto(`${studio.origin}/settings/enhancer`);
	await settings.getByLabel("API base URL", { exact: true }).fill(`https://${fixtureHost}/v1/`);
	await settings.getByLabel("Model ID", { exact: true }).fill("other-editor");
	await settings.getByRole("button", { name: "Save", exact: true }).click();
	await expect(settings.getByText("Saved.", { exact: true })).toBeVisible();
	await settings.close();
	await page.getByRole("button", { name: "Format prompt" }).click();
	await expect(page.getByRole("link", { name: /Text via other-editor/ })).toBeVisible();
	await expect(prompt(page)).toHaveValue("Harbor");
	await prompt(page).fill(draft);
	expect(outside.completions).toHaveLength(0);
	await page.route(
		"**/enhance",
		async (route) => {
			await prompt(page).fill("Newer draft");
			await route.continue();
		},
		{ times: 1 },
	);
	await page.getByRole("button", { name: "Format prompt" }).click();
	const suggestion = page.getByRole("textbox", { name: "Formatted prompt" });
	await expect(suggestion).toHaveValue(formatted);
	await expect(prompt(page)).toHaveValue("Newer draft");
	await expect(page.getByRole("button", { name: "Use this prompt" })).toHaveCount(0);
	await prompt(page).fill(draft);
	expect(outside.completions).toHaveLength(1);
	expect(outside.completions[0]).toContain(draft);
	await suggestion.fill(edited);
	await instructions.click();
	await page.getByRole("textbox", { name: "Instructions" }).fill(instruction);
	await page.getByRole("link", { name: /Text via other-editor/ }).click();
	await page.getByRole("link", { name: "Back to draft" }).click();
	await expect(suggestion).toHaveValue(edited);
	expect(outside.completions).toHaveLength(1);
	const jobs = page.getByLabel("Jobs per Send");
	await page.getByRole("button", { name: "More jobs" }).click();
	await expect(jobs).toHaveValue("2");
	await page.getByRole("button", { name: "Fewer jobs" }).click();
	await expect(jobs).toHaveValue("1");
	await page.route(
		"**/enhance",
		async (route) => {
			await jobs.focus();
			await route.continue();
		},
		{ times: 1 },
	);
	await page.getByRole("button", { name: "Refine prompt" }).click();
	await expect(suggestion).toHaveValue(refined);
	await expect(jobs).toBeFocused();
	expect(outside.completions[1]).toContain(edited);
	expect(outside.completions[1]).toContain(instruction);
	await expect(prompt(page)).toHaveValue(draft);
	await page.getByRole("button", { name: "Use this prompt" }).click();
	await expect(prompt(page)).toHaveValue(refined);
	await page.getByRole("button", { name: "Undo" }).click();
	await expect(prompt(page)).toHaveValue(draft);
	expect(outside.completions).toHaveLength(2);
	expect(outside.submissions).toHaveLength(0);
	await send(page).click();
	await expect.poll(() => outside.submissions.map(({ input }) => input.prompt)).toEqual([draft]);
});

test("five quick sends each take the draft as it is, share one upload and show up at once", async ({
	page,
	studio,
	folder,
	outside,
}) => {
	const seen = await watch(page);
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

	// They reach the provider at its own pace, each with the same link.
	await expect.poll(() => outside.submissions.length).toBe(5);
	expect(outside.submissions.map(({ input }) => input.prompt).sort()).toEqual([
		"A harbor at dawn",
		"A harbor at dawn",
		"A harbor at dawn",
		"A harbor at dusk",
		"A harbor at dusk",
	]);
	for (const { input } of outside.submissions)
		expect(input.image_urls).toEqual(["https://files.example.com/upload-1"]);
	expect(outside.uploads).toHaveLength(1);
	expect(seen.uploads).toEqual(["POST"]);
	expect(new Set(seen.sends.map(({ sendId }) => sendId)).size).toBe(5);
	await expect(recent(page).getByText("Running")).toHaveCount(5);

	// The draft is still there after a look at the results.
	outside.answers.push(holdOff);
	await send(page).click();
	await visit(page, "Jobs");
	await expect(page.getByRole("heading", { name: "A harbor at dawn" })).toHaveCount(3);
	await expect(page.getByRole("heading", { name: "A harbor at dusk" })).toHaveCount(3);
	await expect(page.getByRole("heading", { name: "Tide over black sand" })).toBeVisible();
	await page.getByRole("button", { name: "Cancel: A harbor at dusk" }).click();
	await expect(page.getByRole("main").getByText("Not sent", { exact: true })).toBeVisible();
	await visit(page, "Image Studio");
	await expect(prompt(page)).toHaveValue("A harbor at dusk");
	await expect(page.getByRole("button", { name: "Preview Images 1" })).toBeVisible();
	expect(seen.uploads).toEqual(["POST"]);
});

// In WebKit, routes no longer apply once the worker controls the page.
test.describe("without a service worker", () => {
	test.use({ serviceWorkers: "block" });

	test("a send whose answer is lost is repeated as the same send, and a refused one waits", async ({
		page,
		studio,
		outside,
	}) => {
		const seen = await watch(page);
		await connect(page, studio);
		await visit(page, "Image Studio");
		await choose(page, "sketch", "Sketch 1");
		await prompt(page).fill("A harbor");

		// The studio takes the first two tries, but the page never hears of it.
		await page.route(
			"**/send",
			async (route) => {
				await route.fetch();
				await route.abort("connectionreset");
			},
			{ times: 2 },
		);
		await send(page).click();
		await expect(page.getByText("Siluet does not answer. Trying again…")).toBeVisible();
		await expect.poll(() => seen.sends.length).toBe(3);
		expect(new Set(seen.sends.map(({ sendId }) => sendId)).size).toBe(1);
		await expect(recent(page).getByText("Running")).toHaveCount(1);
		expect(outside.submissions).toHaveLength(1);

		await page.route(
			"**/send",
			(route) => route.fulfill({ status: 409, json: { message: "The disk is full." } }),
			{ times: 1 },
		);
		await send(page).click();
		const alert = page.getByRole("alert").filter({ hasText: "Not sent." });
		await expect(alert).toContainText("The disk is full.");
		// A later edit does not change what is tried again.
		await prompt(page).fill("Something else");
		await page.getByRole("button", { name: "Try again" }).click();
		await expect(alert).toHaveCount(0);
		expect(seen.sends[4]).toEqual(seen.sends[3]);
		await expect.poll(() => outside.submissions.length).toBe(2);
		expect(outside.submissions[1]?.input).toMatchObject({ prompt: "A harbor" });
	});

	test("a slow older reply neither replaces the newer list of jobs nor hides that reading it failed", async ({
		page,
		studio,
	}) => {
		await connect(page, studio);
		await visit(page, "Image Studio");
		await choose(page, "sketch", "Sketch 1");
		await prompt(page).fill("A harbor");
		// The two files of the finished job.
		await expect(recent(page)).toHaveCount(2);
		// A poll would read the jobs again and hide the mistake.
		await page.route("**/activity", (route) => route.abort());

		/** Press Send and keep the reply with its jobs back until the returned function is called. */
		async function sendAndHold() {
			const held = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			await page.route(
				"**/jobs/recent",
				async (route) => {
					const response = await route.fetch();
					held.resolve();
					await release.promise;
					await route.fulfill({ response });
				},
				{ times: 1 },
			);
			await send(page).click();
			await held.promise;
			return async () => {
				const reply = page.waitForEvent("requestfinished", (request) =>
					request.url().endsWith("/jobs/recent"),
				);
				release.resolve();
				await reply;
				// The page takes in the answer just after it arrives.
				await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
			};
		}
		const answerOlder = await sendAndHold();
		await send(page).click();
		await expect(recent(page)).toHaveCount(4);
		await answerOlder();
		await expect(recent(page)).toHaveCount(4);

		const answerLate = await sendAndHold();
		await page.route("**/jobs/recent", (route) => route.fulfill({ status: 503 }), { times: 1 });
		await send(page).click();
		const problem = page.getByText("Recent jobs could not be read.");
		await expect(problem).toBeVisible();
		await answerLate();
		await expect(problem).toBeVisible();
		// Its list is older than the failed one, but newer than the one on screen.
		await expect(recent(page)).toHaveCount(5);
	});

	test("a failed upload can be repeated, and an uncleaned image needs a decision", async ({
		page,
		studio,
		folder,
	}) => {
		const seen = await watch(page);
		const stored = () => readdir(join(folder, "data", "attachments"));
		await connect(page, studio);
		await visit(page, "Image Studio");
		await choose(page, "sketch", "Sketch 1");
		await prompt(page).fill("A harbor");
		const damaged = join(folder, "beschädigt.webp");
		await writeFile(damaged, (await readFile(picture(folder))).subarray(0, 2000));
		await page.route("**/attachments/*", (route) => route.abort("connectionreset"), { times: 1 });
		await page.getByLabel("Add image for Images").setInputFiles(damaged);
		await expect(page.getByText("Upload failed. Siluet did not answer.")).toBeVisible();
		await expect(page.getByText("Jobs that use it wait until you retry.")).toBeVisible();

		await page.getByRole("button", { name: "Retry: beschädigt.webp" }).click();
		await expect(
			page.getByText("Siluet could not remove the metadata from beschädigt.webp."),
		).toBeVisible();
		expect(await stored()).toEqual([]);
		await page.getByRole("button", { name: "Send unchanged: beschädigt.webp" }).click();
		await expect(page.getByText("Sent unchanged", { exact: true })).toBeVisible();
		await expect(page.getByRole("button", { name: "Send unchanged: beschädigt.webp" })).toHaveCount(
			0,
		);
		await expect.poll(stored).toHaveLength(1);
		await page.getByRole("button", { name: "Remove Images 1" }).click();
		await expect.poll(() => seen.uploads).toEqual(["POST", "POST", "POST", "DELETE"]);
	});

	test("a draft and its upload outlive a new authenticator, and only closing the tab warns", async ({
		page,
		studio: _,
		folder,
	}) => {
		const seen = await watch(page);
		const dialogs: string[] = [];
		page.on("dialog", (dialog) => {
			dialogs.push(dialog.type());
			return dialog.accept();
		});
		await visit(page, "Image Studio");
		await choose(page, "sketch", "Sketch 1");
		await prompt(page).fill("A harbor");
		// The answer to this upload comes only after the session has changed.
		const held = Promise.withResolvers<void>();
		const changed = Promise.withResolvers<void>();
		await page.route(
			"**/attachments/*",
			async (route) => {
				held.resolve();
				await changed.promise;
				await route.continue();
			},
			{ times: 1 },
		);
		await page.getByLabel("Add image for Images").setInputFiles(picture(folder));
		await held.promise;

		await visit(page, "Settings");
		await page.getByRole("link", { name: "Security" }).click();
		await page.getByLabel("Current password").fill(password);
		await page.getByRole("button", { name: "Set up authenticator" }).click();
		const secret = await page.locator("code").innerText();
		await page.getByLabel("New authenticator code").fill(new TOTP({ secret }).generate());
		await page.getByRole("button", { name: "Confirm authenticator" }).click();
		await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
		changed.resolve();

		await visit(page, "Image Studio");
		await expect(prompt(page)).toHaveValue("A harbor");
		await expect(page.getByRole("button", { name: "Preview Images 1" })).toBeVisible();
		await expect.poll(() => readdir(join(folder, "data", "attachments"))).toHaveLength(1);
		await expect(page.getByText("Upload failed.")).toHaveCount(0);
		expect(new Set(seen.uploads)).toEqual(new Set(["POST"]));

		// A download leaves the page open, so it asks nothing.
		await visit(page, "Gallery");
		await page.getByRole("button", { name: tileName("Tide loop.webm") }).click();
		const [download] = await Promise.all([
			page.waitForEvent("download"),
			page.getByRole("button", { name: "Download Tide loop.webm" }).click(),
		]);
		expect(await download.failure()).toBeNull();
		expect(dialogs).toEqual([]);
		await page.reload();
		await expect(page.getByRole("heading", { level: 1, name: "Gallery" })).toBeVisible();
		expect(dialogs).toEqual(["beforeunload"]);
		await page.reload();
		await expect(page.getByRole("heading", { level: 1, name: "Gallery" })).toBeVisible();
		expect(dialogs).toHaveLength(1);
	});
});

test("an open studio drops a price that was wrong twice, and keeps the draft with unfinished JSON", async ({
	page,
	studio,
	outside,
}) => {
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("A harbor");
	await expect(
		page.getByRole("button", { name: "Estimate and Request details" }),
	).toHaveAccessibleDescription("4 credits");
	for (const task of ["task-1", "task-2"]) outside.finish(task, ["a file"], 9);
	await send(page).click();
	await send(page).click();
	await page.getByRole("button", { name: "Request details" }).click();
	const json = page.getByLabel("Request as JSON");
	await json.fill('{"prompt": "A harbor at');
	await expect(page.getByText("Price unknown", { exact: true })).toBeVisible();
	await expect(page.getByText("The last charges did not match this price")).toBeVisible();
	await expect(json).toBeFocused();
	await expect(json).toHaveValue('{"prompt": "A harbor at');

	await visit(page, "Jobs");
	await visit(page, "Image Studio");
	await expect(page.getByText("The edited JSON has an error.")).toBeVisible();
	await expect(prompt(page)).toHaveValue("A harbor");
	await page.getByRole("button", { name: "Request details" }).click();
	await expect(json).toHaveValue('{"prompt": "A harbor at');
});

test("without a key the studio links to Settings and sends nothing", async ({
	page,
	studio,
	folder,
}) => {
	const sends: string[] = [];
	page.on("request", (request) => {
		if (request.url().endsWith("/send")) sends.push(request.url());
	});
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
	expect(sends).toEqual([]);
});

test("edit draft, continue with and continue fill a studio and send nothing by themselves", async ({
	page,
	studio,
	outside,
}) => {
	const seen = await watch(page);
	await connect(page, studio);
	// A clip that stops to ask for more.
	outside.tasks.set("task-1", {
		state: "needs-input",
		label: "Needs a mask",
		operation: "extend",
		input: { parent_task_id: "task-1" },
	});
	await visit(page, "Video Studio");
	await choose(page, "reel", "Reel 2 (Generate)");
	await prompt(page).fill("Waves");
	await send(page).click();
	await expect(recent(page).getByText("Needs input")).toBeVisible();

	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("My own draft");

	await visit(page, "Jobs");
	await page.getByRole("link", { name: "Open job, Tide over black sand" }).click();
	await expect(page.getByText("Charged: 3.5 credits")).toBeVisible();
	await page.getByRole("button", { name: "Edit draft" }).click();
	await expect(page).toHaveURL(`${studio.origin}/image`);
	await expect(prompt(page)).toHaveValue("Tide over black sand");
	await expect(page.getByLabel("Count per job", { exact: true })).toHaveValue("2");
	await page.getByRole("button", { name: "Go back to my draft" }).click();
	await expect(prompt(page)).toHaveValue("My own draft");

	await visit(page, "Jobs");
	await page.getByRole("link", { name: "Open job, Waves" }).click();
	await expect(page.getByText("Needs a mask")).toBeVisible();
	await page.getByRole("button", { name: "Continue" }).click();
	await expect(page.getByText("This continues your Reel 2 (Generate) job.")).toBeVisible();
	await expect(page.getByPlaceholder("Task ID")).toHaveValue("task-1");
	await expect(page.getByLabel("Jobs per Send")).toHaveCount(0);
	expect(seen.sends).toHaveLength(1);
	outside.finish("task-1", ["a finished clip"]);
	outside.answers.push({ outcome: "accepted", task: "task-1" });
	await send(page).click();
	await expect(recent(page).getByText("Continued")).toBeVisible();
	await expect(recent(page).getByText("Done", { exact: true })).toHaveCount(1);
	expect(outside.submissions[1]).toMatchObject({
		operation: "extend",
		input: { parent_task_id: "task-1" },
	});

	const finished = recent(page).filter({ hasText: "Done" });
	await finished.getByRole("link").click();
	await page.getByLabel("Continue with…").selectOption({ label: "Reel 2 (Extend)" });
	await page.getByRole("button", { name: "Open", exact: true }).click();
	await expect(page).toHaveURL(`${studio.origin}/video`);
	await expect(page.getByPlaceholder("Task ID")).toHaveValue("task-1");
	// It is a request of its own, not the continued one from before.
	await expect(page.getByLabel("Jobs per Send")).toBeVisible();
	expect(seen.sends).toHaveLength(2);
});

test("options come back without a saved prompt", async ({ page, studio, outside }) => {
	await connect(page, studio);
	await page.goto(`${studio.origin}/settings/privacy`);
	await page.getByRole("switch", { name: "Save prompts" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Delete saved prompts" }).click();
	await expect(page.getByText("Saved prompts were deleted.")).toBeVisible();
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("A private harbor");
	await page.getByLabel("Count per job", { exact: true }).fill("3");
	await send(page).click();
	await expect.poll(() => outside.submissions[0]?.input.n).toBe(3);
	await page.reload();
	await visit(page, "Jobs");
	// Without prompts, jobs go by their model.
	await expect(page.getByRole("heading", { name: "Sketch 1" })).toHaveCount(2);
	await page.getByRole("link", { name: "Open job, Sketch 1" }).first().click();
	await expect(page.getByText("A private harbor")).toHaveCount(0);
	await expect(page.getByRole("link", { name: "Save prompts" })).toHaveAttribute(
		"href",
		"/settings/privacy",
	);
	await page.getByRole("button", { name: "Edit draft" }).click();
	await expect(page.getByLabel("Count per job", { exact: true })).toHaveValue("3");
	await expect(prompt(page)).toHaveValue("");
	await expect(page.getByText(/The job has no saved prompt/)).toBeVisible();
});

test("saved prompts name jobs and files everywhere, until they are deleted in another tab", async ({
	page,
	context,
	studio,
	folder,
	outside,
}) => {
	// The other tabs ask only every 15 seconds.
	test.slow();
	outside.tasks.set("task-1", { state: "running", progress: 42 });
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("\nA harbor at dawn\nwith gulls");
	await send(page).click();
	const working = recent(page).first();
	await expect(working.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
	await expect(page.getByRole("tooltip")).toHaveCount(0);
	await working.getByRole("link", { name: /^Running 42%, / }).hover();
	await expect(page.getByRole("tooltip")).toContainText("A harbor at dawn");
	outside.finish("task-1", [await readFile(picture(folder))]);
	const preview = page.getByRole("region", { name: "Preview", exact: true });
	await expect(preview.getByRole("heading", { name: "A harbor at dawn" })).toBeVisible();
	await expect(preview.getByRole("button", { name: /^Show A harbor at dawn, / })).toBeVisible();

	const [again, jobs, job, gallery] = [
		await context.newPage(),
		await context.newPage(),
		await context.newPage(),
		await context.newPage(),
	];
	await again.goto(`${studio.origin}/image`);
	await again.getByRole("button", { name: "Edit draft" }).click();
	await expect(prompt(again)).toHaveValue(/harbor at dawn/);
	await jobs.goto(`${studio.origin}/jobs`);
	await expect(jobs.getByRole("heading", { name: "A harbor at dawn" })).toBeVisible();
	await expect(jobs.getByText("with gulls")).toHaveCount(0);
	await job.goto(`${studio.origin}/jobs/tide`);
	await expect(job.getByRole("heading", { level: 1, name: "Tide over black sand" })).toBeVisible();
	await expect(job).toHaveTitle("Sketch 1 · Jobs · Siluet");
	await gallery.goto(`${studio.origin}/gallery`);
	await gallery.getByRole("button", { name: /^Open A harbor at dawn, / }).click();
	await expect(gallery.getByRole("dialog", { name: "A harbor at dawn" })).toBeVisible();

	await page.goto(`${studio.origin}/settings/privacy`);
	const saving = page.getByRole("switch", { name: "Save prompts" });
	await expect(saving).toBeChecked();
	await saving.click();
	const dialog = page.getByRole("alertdialog", { name: "Delete saved prompts?" });
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect(saving).toBeChecked();
	await saving.click();
	await dialog.getByRole("button", { name: "Delete saved prompts" }).click();
	await expect(page.getByText("Saved prompts were deleted.")).toBeVisible();
	await expect(saving).not.toBeChecked();
	expect(await readdir(join(folder, "data", "requests"))).toEqual([]);
	await again.getByRole("button", { name: "Edit draft" }).click();
	await expect(again.getByText(/The job has no saved prompt/)).toBeVisible();
	await expect(prompt(again)).toHaveValue("");
	await again
		.getByRole("link", { name: /open job for/ })
		.first()
		.click();
	await expect(again.getByText("This job has no saved prompt.")).toBeVisible();
	for (const open of [jobs, job, gallery]) {
		await expect(open.getByRole("heading", { name: "Sketch 1" }).first()).toBeVisible({
			timeout: 20_000,
		});
		await expect(open.getByText(/harbor at dawn|Tide over/)).toHaveCount(0);
	}
	await expect(
		gallery.getByRole("button", { name: /harbor at dawn/, includeHidden: true }),
	).toHaveCount(0);
});

test("the jobs page follows a job until its files are there", async ({
	page,
	studio,
	folder,
	outside,
}) => {
	outside.tasks.set("task-1", { state: "running", progress: 10 });
	outside.answers.push({ outcome: "accepted", task: "task-1" }, "lost");
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("A harbor");
	await send(page).click();
	await visit(page, "Jobs");
	const jobs = page.getByRole("main");
	await expect(jobs.getByText("Running 10%")).toBeVisible();
	outside.tasks.set("task-1", { state: "running", progress: 55 });
	await expect(jobs.getByText("Running 55%")).toBeVisible();
	outside.finish("task-1", [await readFile(picture(folder))]);
	await expect(jobs.getByText("Done", { exact: true })).toHaveCount(2);
	await expect(jobs.getByRole("progressbar")).toHaveCount(0);
	await expect(jobs.locator("img").first()).toHaveAttribute("src", /^\/media\/.+\.preview$/);
	await expect
		.poll(() =>
			jobs
				.locator("img")
				.first()
				.evaluate((image: HTMLImageElement) => image.naturalWidth),
		)
		.toBeGreaterThan(0);

	await visit(page, "Image Studio");
	await send(page).click();
	await visit(page, "Jobs");
	await expect(jobs.getByText("Siluet will not send it again.")).toBeVisible();
	await jobs.getByRole("button", { name: "Remove job: A harbor" }).first().click();
	const dialog = page.getByRole("alertdialog");
	await expect(dialog).toContainText("may have been charged");
	await dialog.getByRole("button", { name: "Remove" }).click();
	await expect(jobs.getByText("Siluet will not send it again.")).toHaveCount(0);
	for (const name of ["A harbor", "Tide over black sand"]) {
		await jobs.getByRole("button", { name: `Remove job: ${name}` }).click();
		await expect(dialog).toContainText("stay in Gallery");
		await dialog.getByRole("button", { name: "Remove" }).click();
		await expect(jobs.getByRole("heading", { name })).toHaveCount(0);
	}
	await expect(jobs.getByText("Every job you send appears here")).toBeVisible();
	expect(outside.submissions).toHaveLength(2);
});

test("an open job shows why saving fails now, and each file as it is saved", async ({
	page,
	studio,
	folder,
	outside,
}) => {
	// Siluet waits longer after each failure.
	test.slow();
	const soon = { timeout: 30_000 };
	const gallery = join(folder, "data", "gallery");
	const file = await readFile(picture(folder));
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("A harbor");
	await send(page).click();
	await expect(recent(page).getByText("Running")).toBeVisible();
	await rename(gallery, `${gallery}-away`);
	outside.finish("task-1", [file, file]);
	await recent(page)
		.getByRole("link", { name: /^Not saved/ })
		.click();
	const job = page.getByRole("main");
	await expect(job.getByText("A file could not be written.")).toBeVisible();

	// The second file is not at the provider any more.
	outside.finish("task-1", [file, ""]);
	await rename(`${gallery}-away`, gallery);
	await expect(job.getByText("A file could not be downloaded.")).toBeVisible(soon);
	await expect(job.getByText("A file could not be written.")).toHaveCount(0);
	await expect(job.getByRole("region", { name: "Files" }).locator("img")).toBeVisible(soon);
	await expect(job.getByText("Not saved", { exact: true })).toBeVisible();
});

test("a job that waits after a key change says so and goes on when asked", async ({
	page,
	studio,
	outside,
}) => {
	outside.answers.push({ ...holdOff, retryAfterMs: 4000 });
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("A harbor");
	await send(page).click();
	await expect(recent(page).getByText("Waiting to send")).toBeVisible();
	await page.goto(`${studio.origin}/settings/providers`);
	await page.getByLabel("API key").fill(fixtureKeys.valid);
	await page.getByRole("button", { name: "Replace key" }).click();
	await expect(page.getByText("Key accepted and saved.")).toBeVisible();
	await visit(page, "Jobs");
	const jobs = page.getByRole("main");
	await expect(jobs.getByText("Paused", { exact: true })).toBeVisible();
	await expect(jobs.getByText("key changed after you sent this")).toBeVisible();
	expect(outside.submissions).toHaveLength(1);
	await jobs.getByRole("button", { name: "Resume: A harbor" }).click();
	await expect(jobs.getByText("Running")).toBeVisible();
	expect(outside.submissions).toHaveLength(2);
});

test("an open file stays open while a job changes in the background", async ({
	page,
	studio,
	outside,
}) => {
	outside.tasks.set("task-1", { state: "running", progress: 10 });
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("A harbor");
	await send(page).click();
	await expect(recent(page).getByRole("link", { name: /^Running 10%, / })).toBeVisible();
	await openFile(page, studio, "Tide study.webp");
	outside.finish("task-1", ["a new file"]);
	await expect(
		page.getByRole("button", { name: /^Open A harbor, /, includeHidden: true }),
	).toHaveCount(1);
	await expect(page.getByRole("dialog")).toBeVisible();
	await expect(page.getByRole("dialog").getByAltText("Tide study.webp")).toBeVisible();
});

test("the mobile enhancer reviews video text and only uses selected suggestions", async ({
	page,
	studio,
	outside,
}) => {
	const formatted = "[Core Task]\nA view of the ocean.\n\n[Plot Outline]\n1. Waves roll in.";
	const critique = {
		critique: "The ending feels abrupt.",
		ideas: ["Warm the light.", "Change the shore.", "Hold for a beat."],
	};
	outside.replies.push(formatted, JSON.stringify(critique), `${formatted} Hold for a beat.`);
	await connect(page, studio);
	await enableSuggestions(page, studio);
	await visit(page, "Video Studio");
	await choose(page, "reel", "Reel 2 (Generate)");
	await page.setViewportSize({ width: 375, height: 720 });
	await expect(send(page)).toBeInViewport({ ratio: 1 });
	await prompt(page).fill("Waves");
	await page.getByRole("button", { name: "Prompt enhancer" }).click();
	const dialog = page.getByRole("dialog", { name: "Prompt enhancer" });
	await dialog.getByRole("link", { name: "Set up in Settings" }).click();
	const help = page.getByRole("button", { name: "Help with text model" });
	await help.press("Enter");
	await expect(page.getByRole("link", { name: "Explore NanoGPT" })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(help).toHaveAttribute("aria-expanded", "false");
	await expect(help).toBeFocused();
	await enterTextConnection(page);
	await page.getByRole("switch", { name: "Show instructions before formatting" }).click();
	await page.getByRole("button", { name: "Save and return" }).click();
	const instructions = dialog.getByRole("textbox", { name: "Instructions" });
	await instructions.fill("Keep the motion slow.");
	await instructions.press("ControlOrMeta+Enter");
	await expect(dialog).toBeVisible();
	expect(outside.completions).toHaveLength(0);
	await dialog.getByRole("button", { name: "Format with instructions" }).click();
	const result = dialog.getByRole("textbox", { name: "Formatted prompt" });
	await expect(result).toHaveValue(formatted);
	await expect(dialog.getByRole("button", { name: "Formatted" })).toBeFocused();
	expect(outside.completions[0]).toContain("Keep the motion slow.");
	await dialog.getByRole("button", { name: "Suggest edits" }).click();
	await dialog.getByRole("checkbox", { name: /Hold for a beat/ }).check();
	await dialog.getByRole("button", { name: "Refine with selection" }).click();
	await expect(result).toHaveValue(`${formatted} Hold for a beat.`);
	expect(outside.completions[2]).not.toContain("Warm the light.");
	expect(outside.completions[2]).toContain("Hold for a beat.");
	await page.keyboard.press("Escape");
	await expect(dialog).not.toBeVisible();
	await prompt(page).fill("Different scene");
	await page.getByRole("button", { name: "Prompt enhancer" }).click();
	await expect(dialog.getByRole("button", { name: "Use this prompt" })).toHaveCount(0);
	await dialog.getByRole("button", { name: "Review again" }).click();
	await expect(dialog.getByText("Different scene")).toBeVisible();
	expect(outside.completions).toHaveLength(3);
	expect(outside.submissions).toHaveLength(0);
});

test("a phone shows what is needed, leads to it, and leads back to the job after a send", async ({
	page,
	studio,
}) => {
	await connect(page, studio);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${studio.origin}/image`);
	await choose(page, "sketch", "Sketch 1");
	const progress = page.getByRole("button", { name: "View progress" });
	await expect(page.getByText("May be refused without Prompt")).toBeVisible();
	await page.getByRole("button", { name: "Go to Prompt" }).click();
	await expect(prompt(page)).toBeFocused();
	await expect(prompt(page)).toBeInViewport({ ratio: 1 });
	await page.keyboard.type("Waves");
	await expect(page.getByText("May be refused")).toHaveCount(0);
	await send(page).click();

	await page
		.getByText("More options")
		.or(page.getByText("Model list from"))
		.first()
		.scrollIntoViewIfNeeded();
	await progress.click();
	const jobs = page.getByRole("region", { name: "Recent jobs" });
	await expect(jobs).toBeFocused();
	await expect(jobs).toBeInViewport({ ratio: 1 });
	await expect(recent(page).filter({ hasText: "Running" })).toBeInViewport();
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(page.getByText("1 job requested from this page")).toBeVisible();
	await expect(progress).toBeHidden();
});

test("a reload asks first once a model is chosen, and not in a fresh studio", async ({
	page,
	studio,
}) => {
	const dialogs: string[] = [];
	page.on("dialog", (dialog) => {
		dialogs.push(dialog.type());
		return dialog.accept();
	});
	await page.goto(`${studio.origin}/image`);
	// Browsers ask only after a real click or key press on the page.
	await page.getByRole("combobox", { name: "Model" }).click();
	await page.keyboard.press("Escape");
	await page.reload();
	expect(dialogs).toEqual([]);
	await choose(page, "sketch", "Sketch 1");
	await page.reload();
	expect(dialogs).toEqual(["beforeunload"]);
});

test("a reply arriving on Jobs stays with the draft during a job follow-up @routes", async ({
	page,
	studio,
	outside,
}) => {
	await connect(page, studio);
	await enableSuggestions(page, studio);
	await page.goto(`${studio.origin}/settings/enhancer`);
	await enterTextConnection(page);
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("Harbor");
	await page.getByRole("button", { name: "Prompt enhancer" }).click();
	outside.replies.push("A quiet harbor.");
	await page.route(
		"**/enhance",
		async (route) => {
			await visit(page, "Jobs");
			await route.continue();
		},
		{ times: 1 },
	);
	const reply = page.waitForResponse("**/enhance");
	await page.getByRole("button", { name: "Format prompt" }).click();
	await (await reply).finished();

	await page.getByRole("link", { name: "Open job, Tide over black sand" }).click();
	await page.getByRole("button", { name: "Refine from result" }).click();
	await expect(page.getByText(/The text model can’t see your result/)).toBeVisible();
	await expect(prompt(page)).toHaveValue("Tide over black sand");
	await expect(page.getByRole("button", { name: "Format prompt" })).toBeEnabled();
	await page.getByRole("button", { name: "Go back to my draft" }).click();
	await expect(prompt(page)).toHaveValue("Harbor");
	await page.getByRole("button", { name: /Prompt enhancer/ }).click();
	await expect(page.getByRole("textbox", { name: "Formatted prompt" })).toHaveValue(
		"A quiet harbor.",
	);
	expect(outside.completions).toHaveLength(1);
	expect(outside.submissions).toHaveLength(0);
});

test("the studio compares saved images and reuses a result without sending", async ({
	page,
	studio,
	folder,
	outside,
}) => {
	outside.finish("task-1", [await readFile(picture(folder))]);
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("Bright water");
	await send(page).click();

	const preview = page.getByRole("region", { name: "Preview", exact: true });
	const button = (name: string) => preview.getByRole("button", { name, exact: true });
	await button("Compare").click();
	const slider = preview.getByRole("slider", { name: "Compare results" });
	await slider.press("ArrowRight");
	await expect(slider).toHaveValue("51");
	await button("Side by side").click();
	await page.setViewportSize({ width: 320, height: 740 });
	await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
	await expect(button("Stack images")).toHaveAttribute("aria-pressed", "true");
	await expect(slider).toHaveCount(0);
	await button("Full-size preview").click();
	const dialog = page.getByRole("dialog", { name: "Full-size preview" });
	await expect(dialog.getByRole("img")).toHaveCount(2);
	await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await button("Compare").click();

	const tide = button("Show Tide over black sand, Tide study.webp");
	await tide.click();
	await expect(tide).toHaveAttribute("aria-pressed", "true");
	await button("Next result").click();
	await expect(button("Show Tide over black sand, Tide loop.webm")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	const [download] = await Promise.all([page.waitForEvent("download"), button("Download").click()]);
	expect(download.suggestedFilename()).toBe("Tide loop.webm");
	await button("Previous result").click();
	await expect(tide).toHaveAttribute("aria-pressed", "true");
	await button("Edit draft").click();
	await expect(prompt(page)).toHaveValue("Tide over black sand");
	await page.getByRole("button", { name: "Go back to my draft" }).click();
	await expect(prompt(page)).toHaveValue("Bright water");
	expect(outside.submissions).toHaveLength(1);
});

test("a result goes into the other studio, waits there for a model and is sent with it", async ({
	page,
	studio,
	outside,
}) => {
	const seen = await watch(page);
	await connect(page, studio);
	await visit(page, "Video Studio");
	await choose(page, "reel", "Reel 2 (Extend)");
	await prompt(page).fill("Slow waves");
	await visit(page, "Image Studio");
	const preview = page.getByRole("region", { name: "Preview", exact: true });
	const waiting = page.getByRole("region", { name: "Files without a place" });
	const tide = page.getByRole("region", { name: "Request" }).getByRole("group", {
		name: "Tide study.webp",
	});
	const useAs = async (name: RegExp) => {
		await preview.getByRole("button", { name: "Use as input" }).click();
		await page.getByRole("menuitem", { name }).click();
	};

	// Without a model it waits in view.
	await useAs(/^Use in an image/);
	await expect(waiting.getByText("Choose a model that takes this image.")).toBeVisible();
	await expect(tide).toBeFocused();
	await useAs(/^Use in an image/);
	await expect(tide).toHaveCount(1);
	await choose(page, "sketch", "Sketch 1");
	await expect(waiting).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Preview Images 1" })).toBeVisible();

	// The other studio keeps its model and prompt.
	await useAs(/^Make into a video/);
	await expect(page).toHaveURL(`${studio.origin}/video`);
	await expect(prompt(page)).toHaveValue("Slow waves");
	await expect(page.getByRole("combobox", { name: "Model" })).toHaveValue("Reel 2 (Extend)");
	await expect(page.getByRole("button", { name: "Preview Start image" })).toBeVisible();
	await expect(tide).toBeInViewport({ ratio: 1 });
	expect(seen.sends).toEqual([]);
	await send(page).click();
	await expect.poll(() => outside.submissions.length).toBe(1);
	expect(outside.submissions[0]).toMatchObject({
		operation: "extend",
		input: { prompt: "Slow waves", start_image_url: "https://files.example.com/upload-1" },
	});
	expect(outside.uploads).toHaveLength(1);
});

test("on a phone a clip from Gallery loads in view of the draft, and a missing file says so", async ({
	page,
	studio,
	folder,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await openFile(page, studio, "Tide loop.webm");
	const use = page.getByRole("button", { name: "Use in a video" });
	await expect(page.getByRole("button", { name: "Use in an image" })).toHaveCount(0);
	await use.click();
	await expect(page).toHaveURL(`${studio.origin}/video`);
	const clip = page.getByRole("group", { name: "Tide loop.webm" });
	await expect(clip).toBeInViewport({ ratio: 1 });
	await expect(clip.getByRole("button", { name: "Preview Tide loop.webm" })).toContainText("0:04");
	await choose(page, "reel", "Reel 2 (Extend)");
	await expect(page.getByRole("button", { name: "Preview Video" })).toBeVisible();
	// The only place in this model is under More options, which starts folded.
	await choose(page, "reel", "Reel 2 (Generate)");
	await expect(clip).toBeVisible();
	await page.getByText("More options").click();
	await prompt(page).fill("Waves");
	await expect(clip).toBeHidden();
	await expect.poll(() => readdir(join(folder, "data", "attachments"))).toHaveLength(1);

	await page.goBack();
	await rename(join(folder, "data", "gallery"), join(folder, "data", "away"));
	await use.click();
	await expect(page.getByText("This file is no longer in Gallery.")).toBeVisible();
	await expect(page).toHaveURL(`${studio.origin}/gallery`);
});

test("while the studio is slow to answer for a result, typing, a download and another choice go on @routes", async ({
	page,
	studio,
	browserName,
}) => {
	await page.goto(`${studio.origin}/image`);
	await choose(page, "sketch", "Sketch 1");
	const preview = page.getByRole("region", { name: "Preview", exact: true });
	const button = (name: string) => preview.getByRole("button", { name, exact: true });
	const tile = page.getByRole("group", { name: "Tide study.webp" });
	/** Choose an action. The studio answers once the returned function is called. */
	async function useSlowly(name: RegExp) {
		const answer = Promise.withResolvers<void>();
		await page.route(
			"**/media/tide.webp",
			async (route) => {
				await answer.promise;
				await route.continue().catch(() => {});
			},
			{ times: 1 },
		);
		await button("Use as input").click();
		const asked = page.waitForRequest((request) => request.method() === "HEAD");
		await page.getByRole("menuitem", { name }).click();
		await asked;
		return answer.resolve;
	}

	await button("Show Tide over black sand, Tide study.webp").click();
	const answerTyping = await useSlowly(/^Use in an image/);
	await prompt(page).fill("Black");
	answerTyping();
	await expect(tile).toBeVisible();
	await expect(prompt(page)).toBeFocused();

	const answerLeft = await useSlowly(/^Make into a video/);
	await button("Show Tide over black sand, Tide loop.webm").click();
	answerLeft();
	await expect(button("Use in a video")).toHaveAttribute("aria-disabled", "false");
	await expect(page).toHaveURL(`${studio.origin}/image`);

	await button("Show Tide over black sand, Tide study.webp").click();
	const answerDownload = await useSlowly(/^Make into a video/);
	// The Firefox of these tests never ends the download of a WebP picture, whoever serves it.
	if (browserName === "firefox")
		await page.route("**/download", async (route) => {
			const response = await route.fetch();
			const headers = { ...response.headers(), "content-type": "image/png" };
			await route.fulfill({ response, headers });
		});
	await Promise.all([page.waitForEvent("download"), button("Download").click()]);
	answerDownload();
	await expect(page).toHaveURL(`${studio.origin}/video`);
	await expect(tile).toHaveCount(1);
});

test("the job page takes a file into a studio @routes", async ({ page, studio }) => {
	await page.goto(`${studio.origin}/jobs/tide`);
	// By keyboard, since the video above moves the buttons when it has loaded.
	await page.getByRole("button", { name: "Show Tide study.webp" }).press("Enter");
	const use = page.getByRole("button", { name: "Make into a video" });

	// Someone who leaves before the studio answers is not called back.
	const answer = Promise.withResolvers<void>();
	const load = Promise.withResolvers<void>();
	await page.route("**/media/tide.webp", async (route) => {
		if (route.request().method() !== "HEAD") return route.fallback();
		await answer.promise;
		await route.continue().catch(() => {});
	});
	await page.route("**/jobs/__data.json*", async (route) => {
		await load.promise;
		await route.continue();
	});
	const asked = page.waitForRequest((request) => request.method() === "HEAD");
	await use.click();
	await asked;
	const leaving = page.waitForRequest("**/jobs/__data.json*");
	await page.getByRole("link", { name: "All jobs" }).click();
	await leaving;
	answer.resolve();
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
	load.resolve();
	await expect(page).toHaveURL(`${studio.origin}/jobs`);
	await visit(page, "Video Studio");
	await expect(page.getByRole("group", { name: "Tide study.webp" })).toHaveCount(0);

	await page.goto(`${studio.origin}/jobs/tide`);
	// A press before the page is ready does nothing.
	await expect(async () => {
		await page.getByRole("button", { name: "Show Tide study.webp" }).click();
		await expect(use).toBeVisible({ timeout: 500 });
	}).toPass();
	await use.click();
	await expect(page).toHaveURL(`${studio.origin}/video`);
	await expect(page.getByRole("button", { name: "Preview Tide study.webp" })).toBeVisible();
	await expect(page.getByRole("progressbar")).toHaveCount(0);
	await page.getByRole("button", { name: "Remove Tide study.webp" }).click();
	await expect(page.getByRole("region", { name: "Files without a place" })).toHaveCount(0);
});

test("a key the browser cannot read for a while costs no draft, and Sign out says that it failed", async ({
	page,
	start,
	studio,
}) => {
	const unreadable = "This browser could not read its sign-in key.";
	const setReadable = (readable: boolean) =>
		page.evaluate((readable) => {
			const { prototype } = IDBFactory as unknown as {
				prototype: { open: unknown; working?: unknown };
			};
			prototype.working ??= prototype.open;
			prototype.open = readable
				? prototype.working
				: () => {
						throw new DOMException("Storage failed.", "UnknownError");
					};
		}, readable);
	await connect(page, studio);
	await visit(page, "Image Studio");
	await choose(page, "sketch", "Sketch 1");
	await prompt(page).fill("A tide pool at dusk");

	// A restart locks the studio. The dialog cannot sign without the key, and says so.
	await studio.stop();
	await start({ port: new URL(studio.origin).port });
	const dialog = page.getByRole("dialog", { name: "Siluet is locked" });
	await expect(dialog).toContainText("Your draft is still here.", { timeout: 20_000 });
	await setReadable(false);
	await dialog.getByLabel("Password").fill(password);
	await dialog.getByRole("button", { name: "Sign in" }).click();
	await expect(dialog.getByRole("alert")).toContainText(unreadable);
	await setReadable(true);
	await reopen(page);
	await expect(prompt(page)).toHaveValue("A tide pool at dusk");

	await page.getByRole("link", { name: "Studio home" }).click();
	await setReadable(false);
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page.getByRole("alert")).toContainText(`You are still signed in. ${unreadable}`);
	await expect(page).toHaveURL(`${studio.origin}/`);
	await setReadable(true);
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(`${studio.origin}/sign-in`);
});
