import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openInstallation } from "../../src/lib/server/db/installation";
import type { Activity, UploadActivity } from "../../src/lib/shared/activity/activity";
import { markedFile } from "../fixtures/local-image";
import { referencePng } from "../fixtures/reference-image";
import { prompt, withEditStudio } from "./edit-studio-fixture";
import { test } from "./studio-test";

const uploading = {
	job: "upload-job",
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
test("Activity stays in the shell and shows Ark progress, terminal announcements and narrow navigation", async ({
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
		const range = strip.locator('[data-scope="progress"][data-part="range"]');
		const live = strip.getByRole("log");
		await expect(bar).toHaveAttribute("aria-valuenow", "60");
		await expect(range).toHaveAttribute("data-state", "loading");
		await expect(range).toHaveAttribute("style", /width:\s*60%/);
		const light = await strip.evaluate((element) => getComputedStyle(element).backgroundColor);
		expect(light).toBe("rgb(255, 255, 255)");
		await expect(strip.getByRole("link", { name: /Seedream/ })).toHaveAttribute(
			"href",
			"/jobs#job-upload-job",
		);
		await expect(strip.getByRole("link", { name: "and 2 more" })).toHaveAttribute("href", "/jobs");
		await expect(live).toHaveText(/Uploading · file 1/);
		const ended = { job: "quick", name: "Wan 2.7", phase: "saved", time: Date.now() } as const;
		activity = {
			items: [{ ...uploading, sent: 400, confirming: true }],
			recent: [ended],
			overflow: 0,
		};
		await expect(range).toHaveAttribute("data-state", "indeterminate");
		await expect(range).toHaveCSS("animation-name", "none");
		await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
		await expect(strip).toHaveCSS("background-color", "rgb(29, 41, 59)");
		await expect(range).toHaveCSS("animation-name", "activity-confirming");
		await expect(live).toHaveText(
			/Confirming upload · file 1.*Wan 2.7 job quick\. Saved to Gallery\./,
		);
		await expect(live).not.toContainText("%");
		const spoken = await live.locator("span").elementHandle();
		const priorPolls = polls;
		await expect.poll(() => polls).toBeGreaterThan(priorPolls);
		expect(await spoken?.evaluate((element) => element.isConnected)).toBe(true);

		await page.setViewportSize({ width: 320, height: 800 });
		const disclosure = strip.getByRole("button", { name: /Activity/ });
		await expect(disclosure).toHaveAttribute("aria-expanded", "false");
		await expect(strip.getByRole("link", { name: /Seedream/ })).toBeHidden();
		await disclosure.press("Enter");
		await expect(disclosure).toHaveAttribute("aria-expanded", "true");
		await page.keyboard.press("Tab");
		await expect(strip.getByRole("link", { name: /Seedream/ })).toBeFocused();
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

test("Jobs filters a mixed Seedream dispatch by its requests and preserves existing activity anchors", async ({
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
						VALUES('dispatch','{}','poyo',1,${quote},'seedream-5.5','generate','terms','v1',0,3,0,
						${now - 1000},${now + 119000},'finished')`);
					await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,
						phase_changed_at,submission_recorded_at,poll_deadline,task_id,next_read_at,batch_id,slot,attempt)
						VALUES('running','{}','poyo',1,${quote},'running','seedream-5.5',${now - 900},${now - 900},
							${now - 900},${now + 119100},'running-task',${now + 60000},'dispatch',1,1),
						('failed','{}','poyo',1,${quote},'failed','seedream-5.5',${now - 800},${now - 800},
							${now - 800},${now + 119200},'failed-task',NULL,'dispatch',2,1),
						('saved','{}','poyo',1,${quote},'completed','seedream-5.5',${now - 700},${now - 700},
							${now - 700},${now + 119300},'saved-task',NULL,'dispatch',3,1),
						('standalone','{}','poyo',1,${quote},'completed','seedream-5.5',${now - 200},${now - 200},
							${now - 200},${now + 119800},NULL,NULL,NULL,NULL,NULL)`);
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
		await filters.getByRole("link", { name: "Active" }).press("Enter");
		await expect(dispatch).toBeVisible();
		await expect(page.locator("#job-standalone")).toBeHidden();
		await filters.getByRole("link", { name: "Needs attention" }).press("Enter");
		await expect(dispatch).toBeVisible();
		await expect(page.locator("#job-standalone")).toBeHidden();
		await filters.getByRole("link", { name: "Saved" }).press("Enter");
		await expect(dispatch).toBeVisible();
		await expect(page.locator("#job-standalone")).toBeHidden();
		const activeDispatch = page
			.getByRole("region", { name: "Activity" })
			.getByRole("link", { name: /Seedream 5.5 dispatch/ });
		await expect(activeDispatch).toContainText("1 active · 3 requests");
		await activeDispatch.press("Enter");
		await expect(page).toHaveURL(`${origin}/jobs#job-dispatch`);
		await expect(dispatch).toBeVisible();
		await expect(activeDispatch).toHaveAttribute("aria-current", "location");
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
		await expect(page).toHaveURL(/\/jobs#job-/);
		await expect(
			page.getByRole("article").getByRole("link", { name: "Open saved image" }),
		).toBeVisible();
		assertOneSubmission();
	});
});
