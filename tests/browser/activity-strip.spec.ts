import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openInstallation } from "../../src/lib/server/db/installation";
import type { Activity, UploadActivity } from "../../src/lib/shared/activity/activity";
import { createSeedreamDraft } from "../../src/lib/shared/image-studio/seedream";
import { markedFile } from "../fixtures/local-image";
import { signedReference } from "../fixtures/reference-edit";
import { referencePng } from "../fixtures/reference-image";
import { prompt, withEditStudio } from "./edit-studio-fixture";
import { readProgress } from "./progress";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const uploading = {
	job: "019b1f4e-8c00-7ae4-8dc6-7dc63a249de1",
	provider: "poyo",
	kind: "image",
	name: "Seedream 5.5",
	phase: "uploading",
	since: 1,
	files: 1,
	position: 1,
	sent: 240,
	total: 400,
	confirming: false,
	attempt: 1,
	wait: null,
	waitUntil: null,
	ahead: null,
} satisfies UploadActivity;

// The endpoint's real grouping and privacy are checked in activity.test.ts. This journey holds
// each activity response long enough to inspect the built page at both widths and both themes.
test("Activity stays in the shell and shows upload progress, terminal announcements and narrow navigation", async ({
	page,
}) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		let polls = 0;
		let activity: Activity = { items: [uploading], recent: [], overflow: 2 };
		await page.route(`${origin}/activity`, async (route) => {
			expect(await route.request().headerValue("authorization")).toMatch(/^Bearer /);
			polls++;
			await route.fulfill({ json: activity });
		});
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
		await page.goto(`${origin}/image`);
		const strip = page.getByRole("region", { name: "Activity" });
		const bar = strip.getByRole("progressbar", { name: /Seedream 5.5 Uploading/ });
		const range = strip.getByRole("progressbar").locator("div");
		const live = strip.getByRole("log");
		await expect(bar).toHaveAttribute("aria-valuemin", "0");
		await expect(bar).toHaveAttribute("aria-valuemax", "100");
		await expect(bar).toHaveAttribute("aria-valuenow", "60");
		await expect(bar).toHaveAttribute("aria-valuetext", "About 240 of 400 bytes sent");
		await expect(strip.getByText("About 240 of 400 bytes sent", { exact: true })).toBeVisible();
		expect((await readProgress(bar)).fraction).toBeCloseTo(0.6);
		await page.emulateMedia({ forcedColors: "active" });
		expect(await range.evaluate((fill) => getComputedStyle(fill).backgroundColor)).not.toBe(
			await bar.evaluate((track) => getComputedStyle(track).backgroundColor),
		);
		await expect(bar).toHaveCSS("outline-style", "solid");
		await page.emulateMedia({ forcedColors: "none" });
		const light = await strip.evaluate((element) => getComputedStyle(element).backgroundColor);
		expect(light).toBe("rgb(255, 255, 255)");
		await expect(strip.getByRole("link", { name: /Seedream.*3a249de1/ })).toHaveAttribute(
			"href",
			`/jobs/${uploading.job}`,
		);
		await expect(strip.getByRole("link", { name: "and 2 more" })).toHaveAttribute("href", "/jobs");
		await expect(live).toHaveText(/job 3a249de1\. Uploading · file 1/);
		await page.setViewportSize({ width: 320, height: 800 });
		const disclosure = strip.getByRole("button", { name: /Activity/ });
		await expect(disclosure).toContainText("3a249de1 · Seedream 5.5");
		await page.setViewportSize({ width: 1440, height: 900 });
		const ended = { job: "quick", name: "Wan 2.7", phase: "saved", time: Date.now() } as const;
		const failed = {
			job: "019b1f4e-97b8-7123-8dc6-7dc6ca6b7542",
			name: "Wan 2.6",
			phase: "failed",
			time: ended.time + 1,
		} as const;
		const uncertain = {
			job: "uncertain",
			dispatch: "dispatch",
			position: 2,
			attempt: 1,
			name: "Seedream 5.5",
			phase: "uncertain",
			time: ended.time + 2,
		} as const;
		activity = {
			items: [{ ...uploading, sent: 400, confirming: true }],
			recent: [failed, ended],
			overflow: 0,
		};
		await expect(range).toHaveAttribute("data-state", "indeterminate");
		const confirming = strip.getByRole("progressbar", { name: /Confirming upload/ });
		await expect(confirming).toHaveAttribute("aria-valuemax", "100");
		await expect(confirming).not.toHaveAttribute("aria-valuenow");
		await expect(confirming).not.toHaveAttribute("aria-valuetext");
		expect((await readProgress(confirming)).fraction).toBeCloseTo(0.35);
		await expect(range).toHaveCSS("animation-name", "none");
		await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
		await expect(strip).toHaveCSS("background-color", "rgb(29, 41, 59)");
		await expect(range).toHaveCSS("animation-name", "activity-confirming");
		await expect(live).toHaveText(
			/Confirming upload · file 1.*Wan 2.7 job quick\. Saved to Gallery\./,
		);
		await expect(live).toHaveText(/Wan 2.6 job ca6b7542\. Failed\./);
		const failure = strip.getByRole("link", { name: /Failed.*Wan 2.6.*ca6b7542/ });
		await expect(failure).toBeVisible();
		await expect(
			strip.getByText("1 active · 1 failed", { exact: true }).filter({ visible: true }),
		).toBeVisible();
		await expect(failure).toHaveAttribute("href", `/jobs/${failed.job}`);
		await expect(live).not.toContainText("%");
		const spoken = await live.locator("span").elementHandle();
		const priorPolls = polls;
		await expect.poll(() => polls).toBeGreaterThan(priorPolls);
		expect(await spoken?.evaluate((element) => element.isConnected)).toBe(true);

		await page.setViewportSize({ width: 320, height: 800 });
		await expect(disclosure).toHaveAttribute("aria-expanded", "false");
		await expect(disclosure).toContainText("ca6b7542 · Failed · Wan 2.6");
		await expect(failure).toBeHidden();
		activity = { ...activity, recent: [uncertain, failed, ended] };
		await expect(disclosure).toContainText("1 failed · 1 uncertain");
		await expect(disclosure).toContainText("Outcome uncertain · Seedream 5.5");
		await expect(live).toHaveText(
			"Seedream 5.5 dispatch dispatch, request 2, attempt 1. Outcome uncertain.",
		);
		const uncertainLink = strip.getByRole("link", { name: /Outcome uncertain.*Seedream/ });
		await expect(uncertainLink).toBeHidden();
		await disclosure.press("Enter");
		await expect(disclosure).toHaveAttribute("aria-expanded", "true");
		await page.keyboard.press("Tab");
		await expect(uncertainLink).toBeFocused();
		await expect(uncertainLink).toHaveAttribute("href", "/jobs/uncertain");
		await expect(uncertainLink).toContainText("request 2, attempt 1");
		await page.keyboard.press("Tab");
		await expect(failure).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(strip.getByRole("link", { name: /Seedream 5.5 · Poyo/ })).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(strip.getByRole("link", { name: "All jobs →" })).toBeFocused();
		await expect(strip).toHaveCSS("background-color", "rgb(29, 41, 59)");
		await page.emulateMedia({ colorScheme: "light" });
		await expect(strip).toHaveCSS("background-color", light);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(`${origin}/jobs`);
		await expect(strip.getByRole("button", { name: /Activity/ })).toHaveAttribute(
			"aria-expanded",
			"true",
		);
	});
});

test("Activity reaches a mixed Seedream dispatch and its attempts beyond the first Jobs page", async ({
	page,
}) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin, restart }) => {
		await restart(async (directory) => {
			const db = await openInstallation(directory);
			const now = Date.now();
			const quote = '{"status":"unknown","reason":"missing-feed"}';
			try {
				await db.use(async (tx) => {
					await tx.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,model,operation,
						terms_digest,disclosure_version,accepted_unknown,request_count,retry_limit,created_at,deadline,closed_reason)
						VALUES('dispatch','{}','poyo',1,${quote},'seedream-5.5','generate','terms','v1',0,5,0,
						${now - 1000},${now + 119000},'finished')`);
					await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,
						phase_changed_at,submission_recorded_at,poll_deadline,task_id,next_read_at,batch_id,slot,attempt)
						VALUES('running','{}','poyo',1,${quote},'running','seedream-5.5',${now - 900},${now - 900},
							${now - 900},${now + 119100},'running-task',${now + 60000},'dispatch',1,1),
						('failed','{}','poyo',1,${quote},'failed','seedream-5.5',${now - 800},${now - 800},
							${now - 800},${now + 119200},'failed-task',NULL,'dispatch',2,1),
						('saved','{}','poyo',1,${quote},'completed','seedream-5.5',${now - 700},${now - 700},
							${now - 700},${now + 119300},'saved-task',NULL,'dispatch',3,1),
						('lost','{}','poyo',1,${quote},'unknown','seedream-5.5',${now - 600},${now - 600},
							${now - 600},${now + 119400},NULL,NULL,'dispatch',4,1),
						('refused','{}','poyo',1,${quote},'rejected','seedream-5.5',${now - 500},${now - 500},
						${now - 500},${now + 119500},NULL,NULL,'dispatch',5,1),
						('standalone','{}','poyo',1,${quote},'completed','seedream-5.5',${now - 200},${now - 200},
							${now - 200},${now + 119800},NULL,NULL,NULL,NULL,NULL)`);
					// Together with standalone, these fill the newest page.
					await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
						WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<19)
						SELECT 'newer-' || i,'{}','poyo',1,${quote},'completed','seedream-5.5',${now - 300} FROM n`);
					const digest = createHash("sha256").update(referencePng).digest("hex");
					await tx.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
						VALUES('saved','saved','image/png',1,1,${referencePng.length},${digest},${now - 200})`);
				});
				const file = `gallery-${createHash("sha256").update("saved").digest("hex")}`;
				await writeFile(join(directory, file), referencePng, { mode: 0o600 });
			} finally {
				await db.close();
			}
		});
		await page.goto(`${origin}/jobs`);
		const filters = page.getByRole("navigation", { name: "Filter jobs" });
		const rows = page.locator("main :is(section, article)[id^=job-]");
		await expect(rows.first()).toHaveAttribute("id", "job-standalone");
		const dispatch = page.getByRole("region", { name: "Image batch" });
		await expect(dispatch).toHaveCount(0);
		await filters.getByRole("link", { name: "Active" }).press("Enter");
		await expect(dispatch).toBeVisible();
		await expect(page.locator("#job-standalone")).toBeHidden();
		await filters.getByRole("link", { name: "Needs attention" }).press("Enter");
		await expect(dispatch).toBeVisible();
		await expect(page.locator("#job-standalone")).toBeHidden();
		await filters.getByRole("link", { name: "Saved" }).press("Enter");
		await expect(dispatch).toBeVisible();
		await expect(page.locator("#job-standalone")).toBeHidden();
		const failure = page
			.getByRole("region", { name: "Activity" })
			.getByRole("link", { name: /Failed.*Seedream.*request 2, attempt 1/ });
		await expect(failure).toBeVisible();
		await expect(
			page
				.getByRole("region", { name: "Activity" })
				.getByRole("link", { name: /Failed.*Seedream.*request 5, attempt 1/ }),
		).toHaveAttribute("href", "/jobs/refused");
		await failure.press("Enter");
		await expect(page).toHaveURL(/\/jobs\?started=\d+&at=dispatch#job-failed$/);
		await expect(
			dispatch
				.getByRole("region", { name: "Request 2" })
				.getByRole("article", { name: "Attempt 1" }),
		).toBeFocused();

		const activeDispatch = page
			.getByRole("region", { name: "Activity" })
			.getByRole("link", { name: /Seedream 5.5 dispatch/ });
		await expect(activeDispatch).toContainText("1 active · 5 requests");
		await expect(activeDispatch).toHaveAttribute("href", "/jobs/dispatch");
		await activeDispatch.press("Enter");
		await expect(page).toHaveURL(/\/jobs\?started=\d+&at=dispatch#job-dispatch$/);
		await expect(dispatch).toBeVisible();
		await expect(activeDispatch).toHaveAttribute("aria-current", "location");
		await page.setViewportSize({ width: 360, height: 800 });
		const strip = page.getByRole("region", { name: "Activity" });
		const disclosure = strip.getByRole("button", { name: /Activity/ });
		await expect(disclosure).toContainText("2 failed · 1 uncertain");
		await expect(disclosure).toContainText("Failed · Seedream 5.5");
		await disclosure.press("Enter");
		const lost = strip.getByRole("link", {
			name: /Outcome uncertain.*Seedream.*request 4, attempt 1/,
		});
		await expect(lost).toBeVisible();
		await lost.press("Enter");
		await expect(page).toHaveURL(/\/jobs\?started=\d+&at=dispatch#job-lost$/);
		await expect(
			dispatch
				.getByRole("region", { name: "Request 4" })
				.getByRole("article", { name: "Attempt 1" }),
		).toBeFocused();
	});
});

test("Jobs and the shell share visible 1 s and 15 s polling, and resume immediately after hiding", async ({
	page,
}) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await page.clock.install();
		let polls = 0;
		let activity: Activity = { items: [uploading], recent: [], overflow: 0 };
		await page.route(`${origin}/activity`, async (route) => {
			polls++;
			await route.fulfill({ json: activity });
		});
		await page.goto(`${origin}/jobs`);
		const strip = page.getByRole("region", { name: "Activity" });
		await expect(strip.getByRole("progressbar")).toBeVisible();
		expect(polls).toBe(1);
		activity = { items: [], recent: [], overflow: 0 };
		await page.clock.runFor(1000);
		await expect(strip).toContainText("Nothing in progress");
		expect(polls).toBe(2);
		await page.clock.runFor(13_000);
		expect(polls).toBe(2);
		await page.clock.runFor(2000);
		await expect.poll(() => polls).toBe(3);
		await page.evaluate(() => {
			Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await page.clock.runFor(30_000);
		expect(polls).toBe(3);
		await page.evaluate(() => {
			Reflect.deleteProperty(document, "visibilityState");
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await expect.poll(() => polls).toBe(4);
	});
});

test("queueing a reviewed local edit wakes the idle Activity poller in the same tab", async ({
	page,
}) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin, assertOneSubmission }) => {
		await page.goto(`${origin}/image`);
		const strip = page.getByRole("region", { name: "Activity" });
		await expect(strip).toContainText("Nothing in progress");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await page.getByLabel("Operation", { exact: true }).selectOption("edit");
		const file = page.getByLabel("Reference image 1", { exact: true });
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeEnabled();
		let polled = false;
		page.on("response", (response) => {
			if (response.url() === `${origin}/activity` && response.ok()) polled = true;
		});
		await queue.press("Enter");
		await expect.poll(() => polled).toBe(true);
		await viewQueuedJob(page);
		await expect(
			page.getByRole("article").getByRole("link", { name: "Open saved image" }),
		).toBeVisible({ timeout: 15_000 });
		assertOneSubmission();
	});
});

test("an idle Jobs tab refreshes a failed download saved by another tab", async ({
	page,
	context,
}) => {
	test.setTimeout(45_000);
	await withEditStudio(
		page,
		"poyo",
		"link-missing-once",
		async ({ origin, post, assertOneSubmission }) => {
			const request = {
				draft: {
					...createSeedreamDraft("poyo", "edit"),
					prompt,
					references: [{ kind: "url", url: signedReference }],
				},
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			};
			const review = await post("/image/review", request);
			expect(review.ok()).toBe(true);
			const { token } = (await review.json()) as { token: string };
			const queued = await post("/image/queue", { ...request, token });
			expect(queued.ok()).toBe(true);
			const { jobId } = (await queued.json()) as { jobId: string };

			const jobs = `${origin}/jobs`;
			const retryTab = await context.newPage();
			await retryTab.goto(jobs);
			const retryRow = retryTab.getByRole("article");
			await expect(retryRow.getByText("Download failed", { exact: true })).toBeVisible({
				timeout: 15_000,
			});
			await expect(retryRow.getByRole("button", { name: "Refresh status" })).toBeEnabled({
				timeout: 8_000,
			});

			await page.clock.install();
			await page.goto(jobs);
			const row = page.getByRole("article");
			const strip = page.getByRole("region", { name: "Activity" });
			await expect(row.getByText("Download failed", { exact: true })).toBeVisible();
			await strip.getByRole("link", { name: /Failed.*Seedream/ }).press("Enter");
			await expect(page).toHaveURL(`${jobs}/${jobId}`);
			await expect(row).toBeFocused();
			let reloads = 0;
			page.on("request", (request) => {
				if (new URL(request.url()).pathname === `/jobs/${jobId}/__data.json`) reloads++;
			});

			await retryRow.getByRole("button", { name: "Retry download" }).press("Enter");
			const saved = { name: "Open saved image" };
			await expect(retryRow.getByRole("link", saved)).toBeVisible({ timeout: 15_000 });
			// A history response can show the saved image alongside a provisional status-read hold.
			// Read again after Save so the cooldown comes from the completed status read.
			await retryTab.reload();
			await expect(retryRow.getByRole("button", { name: "Refresh status" })).toBeEnabled({
				timeout: 8_000,
			});
			await retryTab.close();
			await page.bringToFront();
			await page.clock.fastForward(15_000);
			await expect(strip.getByRole("log")).toContainText("Saved to Gallery.");
			await expect(row.getByRole("link", saved)).toBeVisible();
			await expect(row).toBeFocused();
			expect(reloads).toBe(1);

			async function advanceActivity(ms: number): Promise<Activity> {
				const poll = page.waitForResponse(`${origin}/activity`);
				await page.clock.fastForward(ms);
				const response = await poll;
				expect(response.ok()).toBe(true);
				return (await response.json()) as Activity;
			}
			await advanceActivity(16_000);
			const snapshot = await advanceActivity(16_000);
			expect(reloads).toBe(1);
			assertOneSubmission();

			// Activity can report work without a newer phase timestamp. Even if history
			// still disagrees after a reload, repeated polls of the same phase coalesce.
			const ending = snapshot.recent.find((ending) => ending.phase === "saved");
			if (!ending?.job) throw new Error("Missing the saved Activity transition.");
			expect(ending.setRevision).toBeUndefined();
			const saving: Activity = {
				items: [
					{
						job: ending.job,
						provider: "poyo",
						kind: "image",
						name: "Seedream 5.5",
						phase: "saving",
						since: ending.time,
					},
				],
				recent: [],
				overflow: 0,
			};
			await page.route(`${origin}/activity`, (route) => route.fulfill({ json: saving }));
			await advanceActivity(16_000);
			await expect(strip.getByRole("link", { name: /Seedream/ })).toContainText(
				"Saving to Gallery",
			);
			await expect.poll(() => reloads).toBe(2);
			await advanceActivity(1200);
			await advanceActivity(1200);
			expect(reloads).toBe(2);
			await expect(row).toBeFocused();
		},
	);
});

for (const stops of [false, true]) {
	test(`an idle Jobs tab opens a dispatch ${stops ? "stopped" : "waiting"} before its first send`, async ({
		page,
		context,
	}) => {
		await withEditStudio(page, "poyo", "completed", async ({ origin, restart, fixtures }) => {
			await restart(async (directory) => {
				const db = await openInstallation(directory);
				try {
					await db.use((tx) =>
						tx.run(
							sql`UPDATE provider_gate SET submit_after=${Date.now() + (stops ? 240_000 : 60_000)} WHERE provider='poyo'`,
						),
					);
				} finally {
					await db.close();
				}
			});
			const composer = await context.newPage();
			await composer.route("**/*", (route) =>
				new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
			);
			await composer.goto(`${origin}/image`);
			await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
			const review = composer.getByRole("region", { name: "Review request", exact: true });
			await review.getByRole("tab", { name: "Batch", exact: true }).press("Enter");
			await review.getByLabel("Batch count").selectOption("2");
			await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
			const queue = review.getByRole("button", { name: "Queue 2 requests" });
			await expect(queue).toBeEnabled();

			await page.setViewportSize({ width: 900, height: 360 });
			await page.goto(`${origin}/jobs`);
			const strip = page.getByRole("region", { name: "Activity" });
			await expect(strip).toContainText("Nothing in progress");
			await expect(page.getByRole("heading", { name: "No jobs yet" })).toBeVisible();
			const release = Promise.withResolvers<void>();
			await page.route("**/jobs/__data.json*", async (route) => {
				await release.promise;
				await route.continue();
			});
			try {
				await queue.press("Enter");
				await expect(composer).toHaveURL(/\/jobs#job-/);
				const history = page.waitForRequest(
					(request) => new URL(request.url()).pathname === "/jobs/__data.json",
				);
				await page.bringToFront();
				await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

				const link = strip.getByRole("link", {
					name: stops ? /Dispatch stopped.*Seedream 5.5/ : /Seedream 5.5 dispatch/,
				});
				await expect(link).toContainText(
					stops ? "Dispatch stopped" : "Awaiting dispatch · 2 requests",
				);
				if (stops)
					await expect(strip.getByRole("log")).toHaveText(
						/Seedream 5.5 dispatch .*\. Dispatch stopped\./,
					);
				await history;
				await link.press("Enter");
				await expect(page.getByRole("heading", { name: "No jobs yet" })).toBeVisible();
			} finally {
				release.resolve();
			}
			const target = new URL(composer.url()).hash;
			await expect(page).toHaveURL(
				(url) =>
					url.pathname === "/jobs" &&
					url.searchParams.get("at") === target.slice(5) &&
					url.hash === target,
			);
			const batch = page.getByRole("region", { name: "Image batch" });
			await expect(batch).toBeFocused();
			if (stops)
				await expect(batch).toContainText("The provider cooldown exceeded the dispatch window.");
			await expect(
				strip.getByRole("link", {
					name: stops ? /Dispatch stopped.*Seedream 5.5/ : /Seedream 5.5 dispatch/,
				}),
			).toHaveAttribute("aria-current", "location");
			await expect(batch.getByRole("heading", { name: /Seedream 5.5 batch/ })).toBeInViewport();
			await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
			expect(fixtures.submissions).toEqual([]);
		});
	});
}

test("Jobs shows the shared file bar and a wait before the first send", async ({ page }) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin, restart, fixtures }) => {
		await restart(async (directory) => {
			const db = await openInstallation(directory);
			try {
				await db.use((tx) =>
					tx.run(
						sql`UPDATE provider_gate SET upload_after=${Date.now() + 60_000} WHERE provider='poyo'`,
					),
				);
			} finally {
				await db.close();
			}
		});
		await page.goto(`${origin}/image`);
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await page.getByLabel("Operation", { exact: true }).selectOption("edit");
		const file = page.getByLabel("Reference image 1", { exact: true });
		await file.setInputFiles(await markedFile("png"));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready/);
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeEnabled();
		await queue.press("Enter");
		await viewQueuedJob(page);

		const strip = page.getByRole("region", { name: "Activity" });
		const slots = page.getByRole("list", { name: "File uploads" });
		await expect(strip.getByRole("link", { name: /Seedream/ })).toContainText(
			"Waiting for the provider · file 1",
		);
		await expect(slots.getByRole("listitem")).toContainText(
			/Waiting for the provider · about \d+ s · 0 of 6 attempts sent/,
		);
		await expect(slots.getByRole("progressbar")).toHaveCount(0);

		// Keep the real fixture held before the send while the browser sees backoff, transfer
		// and confirmation. A wait names the next attempt, not a second sent attempt.
		const batch = (await slots.getByRole("link").getAttribute("href"))
			?.split("?")[0]
			.split("/")
			.at(-1);
		expect(batch).toBeTruthy();
		const transfer = {
			...uploading,
			job: new URL(page.url()).pathname.slice("/jobs/".length),
			file: 1,
			copy: 1,
			batch,
			href: `/jobs/batch/${batch}`,
			counts: { queued: 0, uploading: 1, submitting: 0, tracking: 0, saving: 0 },
			members: [],
		};
		let item: UploadActivity | null = {
			...transfer,
			attempt: 2,
			wait: "backoff",
			waitUntil: Date.now() + 10_000,
			sent: 0,
		};
		await page.route(`${origin}/activity`, (route) =>
			route.fulfill({
				json: { items: [item ?? uploading], recent: [], overflow: item ? 0 : 1 } satisfies Activity,
			}),
		);
		await expect(slots.getByRole("listitem")).toHaveText(
			/^Reference 1 · Waiting to retry upload · about \d+ s · 1 of 6 attempts sent\s+Copy 1 · assigned · Shared attempts\s*$/,
		);
		item = { ...transfer, attempt: 2 };
		const bar = slots.getByRole("progressbar", { name: /Reference 1.*Uploading/ });
		await expect(bar).toHaveAttribute("aria-valuetext", "About 240 of 400 bytes sent");
		await expect(bar).toHaveAttribute("aria-valuenow", "60");
		await expect(slots.getByText("About 240 of 400 bytes sent", { exact: true })).toBeVisible();
		await page.emulateMedia({ reducedMotion: "reduce" });
		item = { ...item, confirming: true, sent: 400 };
		await expect(slots.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow", /./);
		const range = slots.getByRole("progressbar").locator("div");
		await expect(range).toHaveAttribute("data-state", "indeterminate");
		await expect(range).toHaveCSS("animation-name", "none");
		await expect(range).toHaveCSS("height", "5px");
		await expect(strip.getByRole("log")).not.toContainText("%");
		// When older activity fills the strip, Jobs can still read this upload's real hold.
		item = null;
		await expect(slots.getByRole("listitem")).toContainText(
			/Waiting for the provider · about \d+ s · 0 of 6 attempts sent/,
		);
		expect(fixtures.uploads).toEqual([]);
	});
});
