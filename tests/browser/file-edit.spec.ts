import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { openInstallation } from "../../src/lib/server/db/installation";
import { localImageMarker, markedFile, rotatedJpeg } from "../fixtures/local-image";
import { editedPng } from "../fixtures/reference-edit";
import {
	acceptSeedreamCosts,
	prompt,
	providerPayload,
	withEditStudio,
} from "./edit-studio-fixture";
import { ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

test("Jobs lets one upload leave while the next waiter reaches Gallery", async ({ page }) => {
	test.setTimeout(60_000);
	const held = Promise.withResolvers<void>();
	await withEditStudio(
		page,
		"poyo",
		"completed",
		async ({ origin, fixtures, assertPrivate }) => {
			try {
				const queue = async (label: string) => {
					await page.goto(`${origin}/image`);
					await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(label);
					await page.getByLabel("Operation", { exact: true }).selectOption("edit");
					const file = page.getByLabel("Reference image 1", { exact: true });
					await file.setInputFiles(await markedFile("png"));
					await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
					const review = page.getByRole("region", { name: "Review request", exact: true });
					await review.getByRole("button", { name: "Review request", exact: true }).click();
					await review.getByRole("button", { name: "Queue 1 request" }).click();
					await viewQueuedJob(page);
					return new URL(page.url()).pathname.slice("/jobs/".length);
				};
				const leave = async (id: string) => {
					const response = await ownerRequest(page).post(`${origin}/jobs?/leave`, {
						headers: { origin, accept: "application/json", "x-sveltekit-action": "true" },
						form: { id },
					});
					return response.json();
				};
				const firstId = await queue("First upload");
				await expect.poll(() => fixtures.uploads.length).toBe(1);
				const queueUrl = `${origin}/image/file-queue`;
				await page.route(queueUrl, (route) => route.continue(), { times: 1 });
				const queuing = page.waitForResponse(
					(response) => response.url() === queueUrl && response.request().method() === "POST",
				);
				const id = await queue("Leave this upload");
				const receipt = (await queuing).request().postDataBuffer();
				if (!receipt) throw new Error("Missing file Queue request body.");
				const waiting = page.getByRole("article").filter({
					has: page.getByRole("button", { name: "Leave the line", exact: true }),
				});
				await expect(waiting).toContainText("Waiting for the upload slot · 1 upload entry ahead");
				await expect(waiting).toHaveAttribute("id", `job-${id}`);
				const denied = await page.request.post(`${origin}/jobs?/leave`, {
					headers: { origin, accept: "text/html" },
					form: { id },
				});
				expect(denied.status()).toBe(401);
				expect(await leave(firstId)).toMatchObject({
					type: "failure",
					status: 409,
					data: expect.stringContaining("The upload already started."),
				});
				const pending = Promise.withResolvers<void>();
				await page.route(
					`${origin}/jobs/${id}?/leave`,
					async (route) => {
						await pending.promise;
						await route.continue();
					},
					{ times: 1 },
				);
				const leaveButton = waiting.getByRole("button", { name: "Leave the line", exact: true });
				try {
					await leaveButton.press("Enter");
					await expect(leaveButton).toBeDisabled();
				} finally {
					pending.resolve();
				}
				await expect(page.getByText("Left the upload line. Nothing was sent.")).toBeVisible();
				await expect(page.getByRole("button", { name: "Leave the line" })).toHaveCount(0);
				expect(await leave(id)).toMatchObject({
					type: "failure",
					status: 409,
					data: expect.stringContaining("This job is no longer waiting."),
				});
				const replay = await ownerRequest(page).post(queueUrl, {
					headers: { origin, "content-type": "application/json" },
					data: receipt,
				});
				expect(replay.ok()).toBe(true);
				expect(await replay.json()).toEqual({ jobId: id });
				await expect(waiting).toHaveCount(0);
				const nextId = await queue("Next upload");
				await expect(waiting).toHaveAttribute("id", `job-${nextId}`);
				await expect(waiting).toContainText("Waiting for the upload slot · 1 upload entry ahead");
				expect(fixtures.uploads).toHaveLength(1);
				expect(fixtures.submissions).toHaveLength(0);

				held.resolve();
				await page.goto(`${origin}/jobs`);
				for (const savedId of [firstId, nextId]) {
					const job = page.locator(`[id="job-${savedId}"]`);
					const saved = job.getByRole("link", { name: "Open saved image" });
					await expect(saved).toBeVisible({ timeout: 30_000 });
					const gallery = await saved.getAttribute("href");
					const response = await ownerRequest(page).get(`${origin}${gallery}/media`);
					expect(await response.body()).toEqual(editedPng);
				}
				await expect(page.locator(`[id="job-${id}"]`)).toContainText(
					"Left the upload line. Nothing was sent.",
				);
				expect(fixtures.uploads).toHaveLength(2);
				expect(fixtures.submissions).toMatchObject([
					{ input: { prompt: "First upload" } },
					{ input: { prompt: "Next upload" } },
				]);
				expect(fixtures.mediaStatuses).toEqual([200, 200]);
				await expect(
					page.locator(`[id="job-${id}"]`).getByRole("link", { name: "Report problem" }),
				).toHaveCount(0);
				await page.goto(`${origin}/settings/diagnostics?job=${id}&report=latest`);
				await expect(page.getByText("No provider problem to report for this job.")).toBeVisible();
				const log = page.getByRole("list", { name: "Diagnostic log" });
				await expect(log.getByRole("listitem")).toHaveCount(2);
				for (const name of [/copy 1.*waiting in line/, /copy 1.*cancelled before upload/])
					await log.getByRole("button", { name }).press("Enter");
				await expect(log.getByRole("button", { name: "Copy error" })).toHaveCount(2);
				await expect(log.getByRole("link", { name: "Report problem" })).toHaveCount(0);
				await assertPrivate();
			} finally {
				held.resolve();
			}
		},
		undefined,
		undefined,
		{
			privateMarkers: ["Leave this upload"],
			provider: {
				beforeUploadReceipt: (upload) => (upload === 1 ? held.promise : Promise.resolve()),
			},
		},
	);
});

for (const provider of ["poyo", "toapis"] as const) {
	for (const [format, cleaning] of [
		["jpeg", true],
		["png", true],
		["jpeg", false],
		["png", false],
	] as const) {
		const mode = cleaning ? "cleaned" : "unchanged";
		test(`${provider} queues a local ${format} sent ${mode} and saves the edit automatically`, async ({
			page,
		}) => {
			test.setTimeout(120_000);
			await withEditStudio(
				page,
				provider,
				"completed",
				async ({ origin, fixtures, restart, assertPrivate, assertOneSubmission }) => {
					if (!cleaning) {
						const off = await ownerRequest(page).post(`${origin}/settings/privacy?/cleaning`, {
							headers: { origin, accept: "text/html" },
							form: { expectedRevision: "0" },
						});
						expect(off.ok()).toBe(true);
					}
					const attached = await markedFile(format);
					const before = fixtures.requests.length;
					await page.goto(`${origin}/image`);
					await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
					await page.getByLabel("Operation", { exact: true }).selectOption("edit");
					const standard = provider === "toapis" && format === "png" && cleaning;
					if (standard) {
						await page.getByText("Advanced options", { exact: true }).click();
						await page
							.getByLabel("Prompt optimization (optional)", { exact: true })
							.selectOption("standard");
					}
					const firstFile = page.getByLabel("Reference image 1", { exact: true });
					await firstFile.setInputFiles(attached);
					await expect(firstFile).toHaveAccessibleDescription(
						cleaning ? /Cleaned copy ready\./ : /File checked · Not cleaned\./,
					);
					const review = page.getByRole("region", { name: "Review request", exact: true });
					const localCopy = review.getByRole("region", { name: "Local copy", exact: true });
					await expect(
						localCopy.getByRole("img", { name: cleaning ? "Cleaned local copy" : "Attached file" }),
					).toBeVisible();
					await expect(localCopy.getByText("What survives cleanup")).toHaveCount(cleaning ? 1 : 0);
					if (!cleaning)
						await expect(
							localCopy.getByRole("link", { name: "Change metadata removal" }),
						).toHaveAttribute("href", "/settings/privacy");
					await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
					const disclosure = review.getByRole("list", { name: "Provider disclosure" });
					await expect(disclosure).toContainText(
						"uploads only the new or replacement files you approve",
					);
					await expect(review.getByText("Slot 1 · Copy 1 · First upload")).toBeVisible();
					await expect(disclosure).not.toContainText(/anyone with|retention/i);
					await expect(disclosure.getByText(/^Not cleaned\./)).toHaveCount(cleaning ? 0 : 1);
					await review.getByRole("tab", { name: "Outgoing request" }).press("Enter");
					await expect(review.getByText(/Multipart file/)).toContainText(
						format === "png" ? "reference.png" : "reference.jpg",
					);
					await expect(review.getByText(/\[hosted upload URL\]/)).toBeVisible();
					await review.getByRole("tab", { name: "Review", exact: true }).press("Enter");
					const consent = review.getByRole("checkbox", { name: /unknown cost/ });
					const queue = review.getByRole("button", { name: "Queue 1 request" });
					if (provider === "toapis") {
						await expect(queue).toBeDisabled();
						await acceptSeedreamCosts(page);
					} else {
						await expect(consent).toHaveCount(0);
						await expect(review).not.toContainText(/upload cost unknown|upload settlement/i);
						await expect(queue).toHaveAccessibleDescription(
							/1 upload, then one potentially billable edit/,
						);
					}
					await expect(queue).toBeEnabled();
					// Preparation and Review make no provider calls.
					expect(fixtures.requests.length).toBe(before);
					await queue.press("Enter");
					await viewQueuedJob(page);
					const job = page.getByRole("article");
					await expect(job.getByRole("link", { name: "Open saved image" })).toBeVisible({
						timeout: 30_000,
					});
					await expect(job.getByText(/Upload cost unknown/)).toHaveCount(
						provider === "toapis" ? 1 : 0,
					);

					expect(fixtures.uploads).toHaveLength(1);
					const [upload] = fixtures.uploads;
					expect(upload.parts).toEqual(["file"]);
					expect(upload.file.name).toBe(format === "png" ? "reference.png" : "reference.jpg");
					expect(upload.file.type).toBe(attached.mimeType);
					const sent = Buffer.from(await upload.file.arrayBuffer());
					if (cleaning) expect(sent.includes(Buffer.from(localImageMarker))).toBe(false);
					else expect(sent.equals(attached.buffer)).toBe(true);
					expect(fixtures.submissions).toEqual([
						{
							...providerPayload(provider, [fixtures.hosted], prompt, "4:3"),
							...(standard && { optimize_prompt_options: { mode: "standard" } }),
						},
					]);
					assertOneSubmission();
					await assertPrivate();

					const gallery = await job
						.getByRole("link", { name: "Open saved image" })
						.getAttribute("href");
					if (!gallery) throw new Error("Missing Gallery entry");
					// The rows keep only digest, size, type and mode: no names, metadata or links.
					await restart(async (directory) => {
						const db = await openInstallation(directory);
						try {
							const rows = JSON.stringify(
								await db.use((tx) => tx.all(sql`SELECT * FROM image_job`)),
							);
							expect(rows).not.toContain(localImageMarker);
							expect(rows).not.toContain("private-local-filename");
							expect(rows).not.toContain("fixture-upload-link");
						} finally {
							await db.close();
						}
					});
					const removed = await ownerRequest(page).post(
						`${origin}/settings/providers/${provider}?/remove`,
						{
							headers: { origin, accept: "text/html" },
							form: { provider },
						},
					);
					expect(removed.ok()).toBe(true);
					const after = fixtures.requests.length;
					expect(await (await ownerRequest(page).get(`${origin + gallery}/media`)).body()).toEqual(
						editedPng,
					);
					await page.goto(origin + gallery);
					await assertPrivate();
					expect(fixtures.requests.length).toBe(after);
				},
			);
		});
	}
}

for (const provider of ["poyo", "toapis"] as const) {
	test(`${provider} uploads exactly the previewed copy of a rotated JPEG and discloses its re-encode`, async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await withEditStudio(page, provider, "completed", async ({ origin, fixtures }) => {
			await page.goto(`${origin}/image`);
			await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			await page.getByLabel("Operation", { exact: true }).selectOption("edit");
			const file = page.getByLabel("Reference image 1", { exact: true });
			await file.setInputFiles({
				name: "sideways.jpg",
				mimeType: "image/jpeg",
				buffer: await rotatedJpeg(),
			});
			await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
			const review = page.getByRole("region", { name: "Review request", exact: true });
			const localCopy = review.getByRole("region", { name: "Local copy", exact: true });
			await expect(localCopy).toContainText("Re-encoded to apply rotation.");
			const src = await localCopy
				.getByRole("img", { name: "Cleaned local copy" })
				.getAttribute("data-source");
			if (!src) throw new Error("Missing preview");
			const previewed = await (await ownerRequest(page).get(origin + src)).body();
			const { width, height } = await sharp(previewed).metadata();
			expect([width, height]).toEqual([32, 48]);
			await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
			if (provider === "toapis") await acceptSeedreamCosts(page);
			const queue = review.getByRole("button", { name: "Queue 1 request" });
			await expect(queue).toBeEnabled();
			await queue.press("Enter");
			await viewQueuedJob(page);
			await expect.poll(() => fixtures.uploads.length, { timeout: 20_000 }).toBe(1);
			const sent = Buffer.from(await fixtures.uploads[0].file.arrayBuffer());
			expect(sent.equals(previewed)).toBe(true);
			expect(sent.includes(Buffer.from(localImageMarker))).toBe(false);
		});
	});
}

test("Jobs reports each file slot, its stop and the cost of a new request", async ({ page }) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin, restart, fixtures }) => {
		// Single-slot rows as the R2 migration leaves R1b jobs, then a three-file job.
		const rows = [
			["unsent", "rejected", "unsent", "No upload or edit sent"],
			["upload-rejected", "rejected", "rejected", "Upload rejected · edit not sent"],
			["upload-unknown", "unknown", "unknown", "Upload outcome unknown · edit not sent"],
			["stored", "rejected", "stored", "File uploaded · edit not sent"],
			["edit-unknown", "unknown", "stored", "May have been submitted"],
			["edit-recorded", "rejected", "stored", "Submission rejected"],
		] as const;
		const requests = fixtures.requests.length;
		await restart(async (directory) => {
			const db = await openInstallation(directory);
			try {
				for (const [phase, state] of rows)
					await db.use((tx) =>
						tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,submission_recorded_at,file_references)
							VALUES(${phase},${phase},'poyo',1,'{"status":"unknown","reason":"missing-feed"}',${state},'seedream-5.5',0,120000,'prior',${phase},1,1)`),
					);
				for (const [phase, , outcome] of rows)
					await db.use((tx) =>
						tx.run(
							sql`INSERT INTO file_slot(job_id,position,outcome) VALUES(${phase},1,${outcome})`,
						),
					);
				await db.use((tx) =>
					tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,submission_recorded_at,file_references,file_stop,file_stop_slot,file_other_slot,retry_at)
						VALUES('ordered','ordered','poyo',1,'{"status":"unknown","reason":"missing-feed"}','rejected','seedream-5.5',0,120000,'prior','stored',1,4,'duplicate',3,2,NULL),
						('cooldown','cooldown','poyo',1,'{"status":"unknown","reason":"missing-feed"}','rejected','seedream-5.5',0,120000,'prior','unsent',1,1,'cooldown',1,NULL,${Date.parse("2026-11-24T10:00:00Z")})`),
				);
				await db.use((tx) =>
					tx.run(
						sql`INSERT INTO file_slot(job_id,position,outcome,attempts,uncertain) VALUES('ordered',1,'stored',3,2),('ordered',3,'stored',1,0),('ordered',4,'unsent',0,0),('cooldown',1,'unsent',0,0)`,
					),
				);
				// An acknowledged edit whose task later failed.
				await db.use((tx) =>
					tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,submission_recorded_at,file_references,task_id)
						VALUES('acknowledged','acknowledged','poyo',1,'{"status":"unknown","reason":"missing-feed"}','failed','seedream-5.5',0,120001,'prior','edit-recorded',1,2,'task-acknowledged')`),
				);
				await db.use((tx) =>
					tx.run(
						sql`INSERT INTO file_slot(job_id,position,outcome) VALUES('acknowledged',1,'stored'),('acknowledged',2,'stored')`,
					),
				);
			} finally {
				await db.close();
			}
		});
		await page.goto(`${origin}/jobs`);
		for (const [phase, , , label] of rows) {
			const row = page.locator(`#job-${phase}`);
			await expect(row.getByText(label, { exact: true })).toBeVisible();
			await expect(row).toContainText(
				"To try again, attach the file and review a new request. Queue will upload it and can incur edit charges.",
			);
		}
		await expect(page.getByText(/An uploaded file may remain accessible/)).toHaveCount(0);
		await expect(page.getByText(/Upload cost unknown/)).toHaveCount(0);
		await expect(page.locator("#job-upload-unknown")).not.toContainText(
			"This attempt may still cost credits.",
		);
		await expect(page.locator("#job-edit-unknown")).toContainText(
			"Check provider history before authorizing another request.",
		);
		const ordered = page.locator("#job-ordered");
		await expect(ordered.getByText("4 references · 3 files")).toBeVisible();
		await expect(
			ordered.getByRole("list", { name: "File uploads" }).getByRole("listitem"),
		).toHaveText([
			"Reference 1 · File uploaded · Attempt 3 of 6. 2 uncertain attempts may have left copies on Poyo.ai. Poyo.ai deletes uploads after 72 hours.",
			"Reference 3 · File uploaded · Attempt 1 of 6",
			"Reference 4 · Not sent",
		]);
		await expect(
			ordered.getByText(
				"The upload for reference 3 returned the same link as reference 2, so the edit was not sent.",
			),
		).toBeVisible();
		await expect(ordered).toContainText(
			"To try again, attach the files and review a new request. Queue will upload them and can incur edit charges.",
		);
		const cooldown = page.locator("#job-cooldown");
		await expect(
			cooldown.getByText(
				"Provider cooldown until 2026-11-24T10:00:00.000Z. Review again before queuing.",
			),
		).toBeVisible();
		const acknowledged = page.locator("#job-acknowledged");
		await expect(acknowledged.getByText(/Task task-acknowledged/)).toBeVisible();
		expect(fixtures.requests.length).toBe(requests);
	});
});
