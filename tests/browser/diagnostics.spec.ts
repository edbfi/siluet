import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openInstallation } from "../../src/lib/server/db/installation";
import { openPromptFile } from "../../src/lib/server/db/prompt-store";
import { createDiagnostics } from "../../src/lib/server/services/diagnostics/recorder";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startStudio } from "./built-studio";
import { claimOwner, signInOwner } from "./owner-session";
import { test as studioTest } from "./studio-test";

const path = "/settings/diagnostics";
const job = "e9224436-13ac-400f-a805-2a7c33beaffa";
const noEventsJob = "0048e96b-25ab-4b54-b023-b88f4fc7f58d";
const requestId = "fixture-upload-refusal";
const key = "sk-private-sentinel-for-diagnostics";
const prompt = "Blue feather under a small bridge";
const filename = "Owners private reference";
const absolutePath = "/tmp/private/file-to-hide";

const test = studioTest.extend<{ directory: string }>({
	// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixture arguments.
	directory: async ({}, use) => {
		const directory = await createOwnerDirectory();
		try {
			const installation = await openInstallation(directory);
			try {
				await installation.use((db) =>
					db.run(sql`INSERT INTO image_job
					(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline)
					VALUES
					(${job},${job},'toapis',1,'{"status":"unknown","reason":"missing-feed"}','rejected','doubao-seedream-5-5','edit',0,120000),
					(${noEventsJob},${noEventsJob},'toapis',1,'{"status":"unknown","reason":"missing-feed"}','rejected','doubao-seedream-5-5','edit',0,120000)`),
				);
			} finally {
				await installation.close();
			}
			const recorder = await createDiagnostics(directory, { interval: null });
			try {
				for (let i = 1; i <= 105; i++) {
					recorder.record({
						type: i === 105 ? "upload.attempt.failed" : "upload.failed",
						provider: "poyo",
						detail: { position: i },
					});
					if (i % 16 === 0) await recorder.flush();
				}
				recorder.record({
					type: "upload.failed",
					provider: "toapis",
					model: "doubao-seedream-5-5",
					ids: { job },
					attempt: { n: 2, of: 6 },
					http: {
						method: "POST",
						endpoint: "https://api.toapis.com/v1/uploads/images",
						status: 429,
						ms: 125,
					},
					sensitive: { credential: key, texts: [prompt], filenames: [filename] },
					response: {
						headers: { "x-request-id": requestId },
						body: JSON.stringify({
							error: {
								code: "rate_limited",
								message: `Refused ${key}, ${prompt}, ${filename}, ${absolutePath}`,
							},
						}),
					},
				});
			} finally {
				await recorder.close();
			}
			await use(directory);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
});

test("the built log pages older and newer, keeps filters in history and opens safe event details", async ({
	browserName,
	page,
	directory,
}) => {
	const studio = await startStudio(directory);
	try {
		await claimOwner(page, studio, crypto.randomUUID());
		await page.addInitScript(() => {
			Object.defineProperty(navigator.clipboard, "writeText", {
				configurable: true,
				value: () => Promise.reject(new Error("Fixture clipboard denial")),
			});
		});
		await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
		await page.setViewportSize({ width: 320, height: 720 });
		await page.goto(`${studio.origin.origin}${path}?category=upload`);

		const results = page.getByRole("heading", { name: "Diagnostic log" });
		const rows = page.getByRole("list", { name: "Diagnostic log" }).getByRole("listitem");
		await expect(rows).toHaveCount(50);
		await expect(rows.first()).toHaveCSS("content-visibility", "auto");
		await expect(page.locator("html")).toHaveCSS("background-color", "rgb(21, 30, 46)");
		const warning = rows.getByText("Warning", { exact: true });
		await expect(warning).toHaveCSS("color", "rgb(244, 205, 121)");
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

		const older = page.getByRole("link", { name: "Older" });
		const newer = page.getByRole("link", { name: "Newer" });
		const oldCursor = await older.getAttribute("href");
		if (!oldCursor) throw new Error("Missing Older link");
		await older.press("Enter");
		await expect(results).toBeFocused();
		await expect(rows).toHaveCount(50);
		// The pager follows the filters in tab order, ahead of the 50 disclosure buttons.
		await page.getByRole("button", { name: "Apply filters" }).focus();
		await page.keyboard.press("Tab");
		await expect(newer).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(older).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(rows).toHaveCount(6);
		await expect(page.getByText("Showing 6 events")).toBeVisible();
		await newer.press("Enter");
		await expect(rows).toHaveCount(50);
		await newer.press("Enter");
		await expect(newer).toHaveCount(0);

		await page.getByLabel("Provider", { exact: true }).selectOption("toapis");
		await page.getByRole("button", { name: "Apply filters" }).press("Enter");
		await expect(page).toHaveURL(/[?&]provider=toapis(?:&|$)/);
		await expect(results).toBeFocused();
		await expect(rows).toHaveCount(1);

		const trigger = rows.getByRole("button", { name: /upload stopped/i });
		await expect(trigger).toHaveAttribute("aria-expanded", "false");
		await expect(trigger).toHaveAttribute("aria-controls", /.+/);
		expect((await trigger.boundingBox())?.height).toBeGreaterThanOrEqual(44);
		await expect(rows.getByRole("heading", { name: "Provider text" })).toHaveCount(0);
		await trigger.press("Enter");
		const details = page.locator(`[id="${await trigger.getAttribute("aria-controls")}"]`);
		await expect(trigger).toHaveAttribute("data-state", "open");
		await expect(details).toHaveCSS("border-top-width", "1px");
		await expect(details).toContainText(requestId);
		await expect(details).toContainText("[token hidden]");
		await expect(details).toContainText("rate_limited");
		await details.getByRole("button", { name: "Copy error" }).press("Enter");
		const copy = details.getByRole("textbox", { name: "Error text" });
		await expect(copy).toBeFocused();
		await expect(copy).toHaveValue(/upload stopped.*rate_limited.*\[token hidden\]/is);
		await expect(rows.getByRole("link", { name: /View job/ })).toHaveAttribute(
			"href",
			`/jobs/${job}`,
		);
		const html = await page.content();
		for (const secret of [key, prompt, filename, absolutePath]) {
			expect(html).not.toContain(secret);
			expect(await copy.inputValue()).not.toContain(secret);
		}
		if (browserName === "chromium") {
			const expected = await copy.inputValue();
			await page
				.context()
				.grantPermissions(["clipboard-read", "clipboard-write"], { origin: studio.origin.origin });
			await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, "writeText"));
			await details.getByRole("button", { name: "Copy error" }).press("Enter");
			await expect(details.getByText("Copied", { exact: true })).toBeVisible();
			expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
		}
		await trigger.press("Enter");
		await expect(details).toHaveCount(0);
		await expect(trigger).toHaveAttribute("aria-expanded", "false");
		await expect(trigger).toHaveAttribute("data-state", "closed");
		await expect(trigger).toBeFocused();

		await page.emulateMedia({ colorScheme: "light" });
		await page.reload();
		await expect(page.getByLabel("Provider", { exact: true })).toHaveValue("toapis");
		await expect(rows).toHaveCount(1);
		await expect(page.locator("html")).toHaveCSS("background-color", "rgb(242, 245, 250)");
		await page.goBack();
		await expect(rows).toHaveCount(50);
		await expect(warning).toHaveCSS("color", "rgb(119, 83, 16)");

		await page.getByLabel("Category", { exact: true }).selectOption("app");
		await page.getByLabel("Provider", { exact: true }).selectOption("toapis");
		await page.getByRole("button", { name: "Apply filters" }).press("Enter");
		await expect(page.getByText("No events match these filters.")).toBeVisible();
		await expect(page.getByText("Showing 0 events")).toBeVisible();
		await page.goto(`${studio.origin.origin}${path}?from=2026-12-10T12:00:00%2B01:00`);
		await expect(page.getByLabel("From (UTC)")).toHaveAccessibleDescription(
			"Enter a valid date and time in UTC.",
		);
		await expect(rows).toHaveCount(0);

		await page.getByRole("button", { name: "Clear diagnostics" }).press("Enter");
		const clear = page.getByRole("alertdialog", { name: "Clear diagnostics?" });
		await expect(clear.getByRole("button", { name: "Cancel" })).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(clear.getByRole("button", { name: "Clear diagnostics" })).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page.getByText("Diagnostics cleared.", { exact: true })).toBeVisible();
		await page.goto(studio.origin.origin + oldCursor);
		await expect(page.getByText("Diagnostics were cleared.", { exact: true })).toBeVisible();
		await page.getByRole("link", { name: "Show newest" }).press("Enter");
		await expect(page).not.toHaveURL(/[?&]before=/);
		await expect(results).toBeFocused();
	} finally {
		await studio.stop();
	}
});

test("diagnostic data needs a current bearer and a same-origin read", async ({
	page,
	directory,
}) => {
	const studio = await startStudio(directory);
	try {
		const password = crypto.randomUUID();
		const old = await claimOwner(page, studio, password);
		const current = await signInOwner(page, studio.origin.origin, password);
		if (!("bearer" in current)) throw new Error("Missing test bearer");
		const url = studio.origin.origin + path;
		const data = `${url}/__data.json?job=${job}&report=latest`;
		const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
		const allowed = await page.request.get(data, { headers: bearer(current.bearer) });
		expect(allowed.status()).toBe(200);
		expect(allowed.headers()["cache-control"]).toBe("no-store");
		const payload = await allowed.text();
		expect(payload).toContain(requestId);
		expect(payload).toContain("Siluet provider support report");
		for (const secret of [key, prompt, filename, absolutePath])
			expect(payload).not.toContain(secret);

		const shell = await page.request.get(`${url}?job=${job}&report=latest`, {
			headers: bearer(current.bearer),
		});
		expect(shell.status()).toBe(200);
		expect(await shell.text()).not.toContain(requestId);
		for (const [status, headers] of [
			[401, {}],
			[401, bearer(old.bearer)],
			[403, { ...bearer(current.bearer), origin: "https://foreign.example" }],
			[403, { ...bearer(current.bearer), "sec-fetch-site": "cross-site" }],
		] as const) {
			const response = await page.request.get(data, { headers, maxRedirects: 0 });
			expect(response.status()).toBe(status);
			expect(response.headers()["cache-control"]).toBe("no-store");
			const body = await response.text();
			expect(body).not.toContain(requestId);
			expect(body).not.toContain("Siluet provider support report");
		}
	} finally {
		await studio.stop();
	}
});

test("the built report exports the same redacted text in both themes and keeps pasted prompts in the dialog", async ({
	browserName,
	page,
	context,
	directory,
}) => {
	const savedPrompt = `Owner-only prompt ${"x".repeat(155)} private-saved-tail`;
	const savedMarker = /Owner-only prompt|private-saved-tail|private-draft-marker/;
	const prompts = await openPromptFile(join(directory, "prompts"), 0, { create: true });
	if (!prompts) throw new Error("Missing test prompt store.");
	try {
		await prompts.insert({
			claimId: job,
			studio: "image",
			prompt: savedPrompt,
			draft: '{"negative_prompt":"private-draft-marker"}',
			savedAt: Date.now(),
		});
	} finally {
		await prompts.close();
	}
	const studio = await startStudio(directory);
	try {
		const password = crypto.randomUUID();
		const origin = studio.origin.origin;
		await claimOwner(page, studio, password);
		await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
		await page.setViewportSize({ width: 320, height: 720 });
		await page.goto(`${origin}/jobs`);
		const card = page.locator(`#job-${job}`);
		await expect(card).toContainText("Owner-only prompt");
		await expect(card).not.toContainText("private-saved-tail");
		const fullPrompt = page.waitForResponse(
			(response) => response.url() === `${origin}/jobs/${job}/prompt` && response.ok(),
		);
		await card.locator("summary").press("Enter");
		expect(await (await fullPrompt).json()).toEqual({ prompt: savedPrompt, revision: 0 });
		await expect(card.getByText(savedPrompt, { exact: true })).toBeVisible();

		const promptReads: string[] = [];
		page.on("request", (request) => {
			if (new URL(request.url()).pathname === `/jobs/${job}/prompt`)
				promptReads.push(request.url());
		});
		const reportResponse = () =>
			page.waitForResponse(
				(response) =>
					response.url().includes(`${path}/__data.json?`) &&
					new URL(response.url()).searchParams.has("report") &&
					response.ok(),
			);
		const jobsReport = card.getByRole("link", { name: "Report problem" });
		await expect(card.getByRole("link", { name: "Run again" })).toHaveAttribute(
			"href",
			`/image?from=${job}`,
		);
		await expect(
			page.locator(`#job-${noEventsJob}`).getByRole("link", { name: "Report problem" }),
		).toHaveCount(0);
		const latest = reportResponse();
		await jobsReport.press("Enter");
		expect(await (await latest).text()).not.toMatch(savedMarker);

		const dialog = page.getByRole("dialog", { name: "Provider support report" });
		const preview = dialog.getByRole("textbox", { name: "Report preview" });
		const close = dialog.getByRole("button", { name: "Close", exact: true });
		const copy = dialog.getByRole("button", { name: "Copy", exact: true });
		const download = dialog.getByRole("button", { name: "Download", exact: true });
		const add = dialog.getByRole("button", { name: "Add prompt" });
		const input = dialog.getByRole("textbox", { name: "Paste a prompt" });
		await expect(close).toBeFocused();
		await expect(add).toHaveAttribute("aria-expanded", "false");
		await expect(preview).toHaveValue(
			/Provider request ID \(x-request-id\): fixture-upload-refusal/,
		);
		await expect(preview).toHaveValue(/Prompt \(included by you\)\n {2}not included/);
		await expect(preview).not.toHaveValue(savedMarker);
		await expect(dialog).toHaveCSS("background-color", "rgb(29, 41, 59)");
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
		const bounds = await dialog.boundingBox();
		expect(bounds?.x).toBeGreaterThanOrEqual(0);
		expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(320);

		const requests: string[] = [];
		page.on("request", (request) => requests.push(`${request.url()} ${request.postData() ?? ""}`));
		const manual = "BROWSER_ONLY_PROMPT walks at dusk";
		const pastedKey = "sk-private-BROWSERKEYMARKER-diagnostics";
		const pastedLink = "https://private.example/download?token=BROWSERLINKMARKER";
		const pastedPath = "/home/private/BROWSERPATHMARKER";
		const pastedEmail = "BROWSEREMAILMARKER@private.example";
		await add.press("Enter");
		await expect(
			dialog.getByText(/Do not send API Keys, signed URLs, full prompts, or private media/),
		).toBeVisible();
		await input.fill(
			`${manual} ${pastedKey} ${pastedLink} ${pastedPath} ${pastedEmail}\n${"界".repeat(6000)}`,
		);
		await expect(preview).toHaveValue(
			/BROWSER_ONLY_PROMPT walks at dusk \[token hidden\] \[URL hidden\] \[path hidden\] \[email hidden\]/,
		);
		const expected = await preview.inputValue();
		const promptText = expected
			.split("Prompt (included by you)\n")[1]
			.split("\n\nSiluet withheld")[0];
		expect(Buffer.byteLength(promptText)).toBeLessThanOrEqual(16 * 1024);
		expect(Buffer.byteLength(promptText)).toBeGreaterThan(16 * 1024 - 3);

		await page.evaluate(() => {
			Object.defineProperty(navigator.clipboard, "writeText", {
				configurable: true,
				value: () => Promise.reject(new Error("Fixture clipboard denial")),
			});
		});
		await copy.press("Enter");
		await expect(dialog.getByRole("alert")).toHaveText("Copy failed. Select the text and copy it.");
		await expect(preview).toBeFocused();
		expect(
			await preview.evaluate((element) => {
				const area = element as HTMLTextAreaElement;
				return [area.selectionStart, area.selectionEnd];
			}),
		).toEqual([0, expected.length]);
		expect(await preview.inputValue()).toBe(expected);

		const [file] = await Promise.all([page.waitForEvent("download"), download.press("Enter")]);
		expect(file.suggestedFilename()).toMatch(/^siluet-report-toapis-\d{8}T\d{6}Z\.txt$/u);
		const exported = await readFile(await file.path(), "utf8");
		expect(exported).toBe(expected);
		expect(exported).not.toMatch(savedMarker);
		for (const marker of [
			key,
			prompt,
			filename,
			absolutePath,
			"BROWSERKEYMARKER",
			"BROWSERLINKMARKER",
			"BROWSERPATHMARKER",
			"BROWSEREMAILMARKER",
		]) {
			expect(exported).not.toContain(marker);
			expect(await preview.inputValue()).not.toContain(marker);
		}
		await page.evaluate(() => {
			Object.defineProperty(navigator.clipboard, "writeText", {
				configurable: true,
				value: () =>
					new Promise<void>((resolve) => {
						document.addEventListener("fixture-clipboard-release", () => resolve(), { once: true });
					}),
			});
		});
		await copy.press("Enter");
		await expect(dialog.getByRole("status")).toHaveCount(0);
		await page.evaluate(() => document.dispatchEvent(new Event("fixture-clipboard-release")));
		await expect(dialog.getByRole("status")).toHaveText("Copied");
		if (browserName === "chromium") {
			await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
			await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, "writeText"));
			await copy.press("Enter");
			await expect(dialog.getByRole("status")).toHaveText("Copied");
			expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
		}
		const stored = await context.storageState({ indexedDB: true });
		const sessionStorage = await page.evaluate(() => ({ ...window.sessionStorage }));
		for (const value of [manual, pastedKey, pastedLink, pastedPath, pastedEmail, requestId]) {
			expect(JSON.stringify([stored, sessionStorage, requests, page.url()])).not.toContain(value);
		}

		await input.fill("");
		await expect(preview).toHaveValue(/not included/);
		await input.fill(manual);
		await add.press("Enter");
		await expect(preview).not.toHaveValue(/BROWSER_ONLY_PROMPT/);
		await add.press("Enter");
		await expect(input).toHaveValue("");
		await input.fill(manual);
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(page.getByRole("heading", { name: "Diagnostic log" })).toBeFocused();
		await expect(page).not.toHaveURL(/[?&]report=/);

		await page.emulateMedia({ colorScheme: "light" });
		const row = page.getByRole("list", { name: "Diagnostic log" }).getByRole("listitem").first();
		await row.getByRole("button", { name: /upload stopped/ }).press("Enter");
		const eventReport = row.getByRole("link", { name: "Report problem" });
		const selector = await eventReport.getAttribute("href");
		if (!selector) throw new Error("Missing report link");
		const selectedEvent = reportResponse();
		await eventReport.press("Enter");
		expect(await (await selectedEvent).text()).not.toMatch(savedMarker);
		await expect(preview).not.toHaveValue(savedMarker);
		expect(promptReads).toEqual([]);
		await expect(dialog).toHaveCSS("background-color", "rgb(255, 255, 255)");
		await expect(preview).not.toHaveValue(/BROWSER_ONLY_PROMPT/);
		await close.press("Enter");
		await expect(eventReport).toBeFocused();
		await expect(page).not.toHaveURL(/[?&]report=/);
		await expect(dialog).toHaveCount(0);

		// Focus Add prompt while the report mounts, before Ark's queued initial focus.
		await eventReport.evaluate((link) => {
			if (!(link instanceof HTMLAnchorElement)) throw new Error("Missing report link");
			return new Promise<void>((resolve) => {
				const observer = new MutationObserver(() => {
					const button = document.querySelector<HTMLButtonElement>(
						'[role="dialog"][data-state="open"] button[aria-controls$="-prompt"]',
					);
					if (!button) return;
					observer.disconnect();
					button.focus();
					requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
				});
				observer.observe(document.body, { childList: true, subtree: true });
				link.click();
			});
		});
		await expect(add).toBeFocused();
		await page.keyboard.press("Enter");
		await input.fill(manual);
		// Browser navigation between selectors remounts the report without restoring the prompt.
		const reportData = (report: boolean) =>
			page.waitForResponse((response) => {
				const url = new URL(response.url());
				return url.pathname === `${path}/__data.json` && url.searchParams.has("report") === report;
			});
		const [back] = await Promise.all([reportData(false), page.goBack()]);
		expect(back.status()).toBe(200);
		await expect(dialog).toHaveCount(0);
		await expect(row.getByRole("button", { name: /upload stopped/ })).toBeVisible();
		const [forward] = await Promise.all([reportData(true), page.goForward()]);
		expect(forward.status()).toBe(200);
		await expect(close).toBeFocused();
		await expect(preview).toHaveValue(/Prompt \(included by you\)\n {2}not included/);
		await expect(preview).not.toHaveValue(/BROWSER_ONLY_PROMPT/);

		await add.press("Enter");
		await input.fill(manual);
		const alternate = new URL(selector, origin);
		const selected = alternate.searchParams.get("report");
		alternate.searchParams.delete("job");
		alternate.searchParams.set("report", `${selected?.split(".")[0]}.105`);
		await page.goto(alternate.href);
		await expect(preview).toHaveValue(/Provider: Poyo\.ai/);
		await expect(preview).not.toHaveValue(/BROWSER_ONLY_PROMPT/);
		await expect(close).toBeFocused();

		await add.press("Enter");
		await input.fill(manual);
		const other = await context.newPage();
		try {
			await other.goto(`${origin}/`);
			await other.getByRole("button", { name: "Sign out" }).press("Enter");
			await expect(page).toHaveURL(`${origin}/sign-in`);
			await expect(dialog).toHaveCount(0);
			await signInOwner(page, origin, password);
			await page.goto(`${origin}${selector}`);
			await expect(preview).toHaveValue(/Prompt \(included by you\)\n {2}not included/);
		} finally {
			await other.close();
		}
	} finally {
		await studio.stop();
	}
});

test("the built Jobs and log expose provider reports by job membership", async ({
	page,
	directory,
}) => {
	const batch = crypto.randomUUID();
	const installation = await openInstallation(directory);
	try {
		await installation.use((db) =>
			db.run(sql`INSERT INTO image_batch
				(id,binding,provider,revision,model,operation,terms_digest,disclosure_version,quote,
					accepted_unknown,request_count,retry_limit,created_at,deadline,closed_reason,closed_at)
				VALUES (${batch},${batch},'toapis',1,'doubao-seedream-5-5','edit','fixture',
					'fixture','{"status":"unknown","reason":"missing-feed"}',1,1,0,0,120000,'interrupted',1)`),
		);
	} finally {
		await installation.close();
	}
	const diagnostics = await createDiagnostics(directory, { interval: null });
	const { generation } = diagnostics;
	let unreportable: number[];
	try {
		diagnostics.record({
			type: "app.batch.interrupted",
			provider: "toapis",
			ids: { job: batch },
		});
		diagnostics.record({
			type: "upload.waiting",
			provider: "toapis",
			ids: { job: noEventsJob },
			detail: { position: 1, copy: 1, wait: "line" },
		});
		diagnostics.record({ type: "app.scratch.unremoved", ids: { job: noEventsJob } });
		await diagnostics.flush();
		unreportable =
			(await diagnostics.logPage({ job: noEventsJob }))?.events.map(({ id }) => id) ?? [];
		expect(unreportable).toHaveLength(2);
	} finally {
		await diagnostics.close();
	}
	const studio = await startStudio(directory);
	try {
		const origin = studio.origin.origin;
		await claimOwner(page, studio, crypto.randomUUID());
		await page.goto(`${origin}/jobs`);
		await expect(
			page.locator(`#job-${noEventsJob}`).getByRole("link", { name: "Report problem" }),
		).toHaveCount(0);
		await page
			.locator(`#job-${batch}`)
			.getByRole("link", { name: "Report problem" })
			.press("Enter");
		const dialog = page.getByRole("dialog", { name: "Provider support report" });
		const preview = dialog.getByRole("textbox", { name: "Report preview" });
		await expect(preview).toHaveValue(
			/An image batch's dispatch was interrupted.*Provider: ToAPIs/su,
		);
		await dialog.getByRole("button", { name: "Close", exact: true }).press("Enter");
		await expect(page).not.toHaveURL(/[?&]report=/u);
		await expect(page.getByRole("heading", { name: "Diagnostic log" })).toBeFocused();
		await page.getByRole("button", { name: /dispatch was interrupted/ }).press("Enter");
		await page.getByRole("link", { name: "Report problem" }).press("Enter");
		await expect(preview).toHaveValue(
			/An image batch's dispatch was interrupted.*Provider: ToAPIs/su,
		);

		const copyLog = `${origin}${path}?job=${noEventsJob}`;
		await page.goto(`${copyLog}&report=latest`);
		await expect(page.getByText("No provider problem to report for this job.")).toBeVisible();
		for (const name of [/scratch file/, /waiting in line/])
			await page.getByRole("button", { name }).press("Enter");
		await expect(page.getByRole("link", { name: "Report problem" })).toHaveCount(0);
		for (const id of unreportable) {
			await page.goto(`${copyLog}&report=${generation}.${id}`);
			await expect(page.getByText("This event's report is no longer available.")).toBeVisible();
		}
	} finally {
		await studio.stop();
	}
});
