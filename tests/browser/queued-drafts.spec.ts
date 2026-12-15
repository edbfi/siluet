import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { markedFile } from "../fixtures/local-image";
import { providerFixtureKeys } from "../fixtures/provider-connections";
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

test("Jobs keeps a shared upload failure separate from its replacement report", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const held = Promise.withResolvers<void>();
	await withEditStudio(
		page,
		"toapis",
		"completed",
		async ({ origin, fixtures, restart, assertPrivate, assertRedacted }) => {
			await page.goto(`${origin}/image`);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await page.getByLabel("Operation", { exact: true }).selectOption("edit");
			const file = page.getByLabel("Reference image 1", { exact: true });
			await file.setInputFiles(await markedFile("png"));
			await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
			const panel = page.getByRole("region", { name: "Review request", exact: true });
			const queue = async (plan: string, transfer: boolean): Promise<string> => {
				await panel.getByRole("button", { name: "Review request", exact: true }).click();
				await expect(panel).toContainText(plan);
				await panel.getByRole("checkbox", { name: /unknown cost .*fallback/ }).check();
				if (transfer) await uploadConsent(page).check();
				else await expect(uploadConsent(page)).toHaveCount(0);
				const submitted = page.waitForResponse(`${origin}/image/file-queue`);
				await panel.getByRole("button", { name: "Queue 1 request" }).click();
				const response = await submitted;
				expect(response.ok()).toBe(true);
				const { jobId } = await response.json();
				await expect(panel.getByRole("link", { name: "View job" })).toHaveAttribute(
					"href",
					`/jobs/${jobId}`,
				);
				return jobId;
			};
			let first: string;
			let waiter: string;
			try {
				first = await queue("Copy 1 · First upload", true);
				await expect.poll(() => fixtures.uploads.length).toBe(1);
				waiter = await queue("Copy 1 · Sharing the upload in progress", false);
			} finally {
				held.resolve();
			}
			await expect(panel).toContainText("Replaces copy 1", { timeout: 10_000 });
			const replacement = await queue("Copy 2 · Replaces copy 1", true);
			const preview = page.getByRole("textbox", { name: "Report preview" });
			const log = page.getByRole("list", { name: "Diagnostic log" });
			for (const id of [first, replacement, waiter]) {
				await page.goto(`${origin}/jobs/${id}`);
				const link = page.getByRole("link", { name: "Report problem" });
				await expect(link).toHaveAttribute("href", `/settings/diagnostics?job=${id}&report=latest`);
				await link.press("Enter");
				await expect(preview).toHaveValue(/upload\.waiting.*upload\.started.*upload\.failed/su);
				const text = await preview.inputValue();
				expect(text).toContain("Last HTTP status: 403");
				expect(text).toContain(
					`${fixtures.uploads[0].file.size.toLocaleString("en-US")} read by the transfer`,
				);
				assertRedacted(text);
				if (id === replacement) {
					expect(text).toContain("Slot 1 · Copy 2 · Replacement reason: failed");
					expect(text).toContain("Provider request ID (x-request-id): replacement-request");
					expect(text).not.toMatch(/copy 1/i);
				} else {
					expect(text).toContain("Slot 1 · Copy 1");
					expect(text).toContain("Provider text withheld.");
					expect(text).not.toMatch(/copy 2|replacement-request/i);
				}
				await page.keyboard.press("Escape");
				await expect(log.getByRole("listitem")).toHaveCount(3);
				await expect(
					log.getByRole("link", { name: `View job ${id === waiter ? first : id} in Jobs` }),
				).toHaveCount(3);
				await assertPrivate();
			}
			// A saved event link must still resolve through the waiter's assignment after restart.
			await log.getByRole("button", { name: /copy 1.*upload stopped/ }).press("Enter");
			const waiterReport = await log
				.getByRole("link", { name: "Report problem" })
				.getAttribute("href");
			if (!waiterReport) throw new Error("Missing shared event report");
			const params = new URL(waiterReport, origin).searchParams;
			expect(params.get("job")).toBe(waiter);
			expect(params.get("report")).toMatch(/^[a-f0-9-]+\.\d+$/u);
			const sent = Buffer.from(await fixtures.uploads[0].file.arrayBuffer());
			await restart(async (directory) => {
				const folder = join(directory, "diagnostics");
				const files = await readdir(folder);
				expect(files).toContain("diagnostics.db");
				for (const file of files) {
					const bytes = await readFile(join(folder, file));
					expect(bytes.includes(sent)).toBe(false);
					expect(bytes.includes(sent.toString("base64"))).toBe(false);
					assertRedacted(bytes.toString("latin1"));
				}
			});
			await page.goto(origin + waiterReport);
			await expect(preview).toHaveValue(/Slot 1 · Copy 1.*Provider text withheld\./su);
			const download = page.waitForEvent("download");
			await page.getByRole("button", { name: "Download", exact: true }).click();
			const exported = await readFile(await (await download).path(), "utf8");
			expect(exported).toBe(await preview.inputValue());
			assertRedacted(exported);
			expect(fixtures.uploads).toHaveLength(2);
			expect(fixtures.submissions).toEqual([]);
		},
		undefined,
		undefined,
		{
			privateMarkers: ["private-caption", "private-header"],
			provider: {
				beforeUploadReceipt: (n) => (n === 1 ? held.promise : Promise.resolve()),
				uploadResponse(n) {
					const message = n === 1 ? prompt : `Denied ${providerFixtureKeys.toapis}`;
					return Response.json(
						{ error: { code: "access_denied", message }, caption: "private-caption" },
						{
							status: 403,
							headers: { "x-request-id": n === 1 ? "private-header" : "replacement-request" },
						},
					);
				},
			},
		},
	);
});
