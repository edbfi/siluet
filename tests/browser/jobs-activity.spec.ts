import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { openInstallation } from "../../src/lib/server/db/installation";
import { saveIntentStore } from "../../src/lib/server/db/save-intent";
import { galleryStorage } from "../../src/lib/server/services/gallery/storage";
import { imageJobContract } from "../../src/lib/server/services/queue/contract";
import type { Activity } from "../../src/lib/shared/activity/activity";
import { orderedSetSave } from "../../src/lib/shared/gallery/image-set";
import { klingSeriesSave, klingSetKey } from "../../src/lib/shared/gallery/kling-image-set";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { editedPng } from "../fixtures/reference-edit";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { test } from "./studio-test";

const isHistory = (url: string) => new URL(url).pathname === "/jobs/__data.json";
const row = (page: Page) => page.locator("#job-retry");
const openSaved = (page: Page) => row(page).getByRole("link", { name: "Open saved image" });
type OfflineSetup = (directory: string, time: number) => Promise<void>;

async function setVisibility(page: Page, state: "hidden" | "visible") {
	await page.evaluate((value) => {
		Object.defineProperty(document, "visibilityState", { configurable: true, value });
		document.dispatchEvent(new Event("visibilitychange"));
	}, state);
}

async function pollActivity(page: Page, origin: string, trigger: () => Promise<void>) {
	const pending = page.waitForResponse(
		(response) => response.url() === `${origin}/activity` && response.ok(),
	);
	await trigger();
	const response = await pending;
	return (await response.json()) as Activity;
}

async function withRetry(
	page: Page,
	options: {
		fail?: boolean;
		skew?: number;
		prepare?: OfflineSetup;
		activityLabel?: string;
		kling?: boolean;
	},
	run: (fixture: {
		origin: string;
		now: number;
		restart: (now: number, prepare?: OfflineSetup) => Promise<void>;
		statusStarted: Promise<void>;
		releaseStatus: () => void;
		reloads: () => number;
	}) => Promise<void>,
) {
	const directory = await createOwnerDirectory();
	const statusStarted = Promise.withResolvers<void>();
	const statusRelease = Promise.withResolvers<void>();
	if (!options.fail) statusRelease.resolve();
	const png = { file_type: "image", file_url: "https://93.184.216.34/result/reference-edit.png" };
	const jpegPath = "/result/kling-series/retry.jpeg";
	const fixtures = startProviderFixtures(async (_request, path) => {
		if (path === "/media/reference-edit.png")
			return new Response(editedPng, { headers: { "content-type": "image/png" } });
		if (options.kling && path === jpegPath)
			return new Response(await sharp(editedPng).jpeg().toBuffer(), {
				headers: { "content-type": "image/jpeg" },
			});
		if (path !== "/poyo/status/retry") return null;
		statusStarted.resolve();
		await statusRelease.promise;
		return Response.json({
			code: 200,
			data: {
				task_id: "retry",
				status: "finished",
				files: options.fail
					? []
					: options.kling
						? [png, { file_type: "image", file_url: `https://93.184.216.34${jpegPath}` }]
						: [png],
			},
		});
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory, "0", false, fixtures.env);
		const { origin, port } = studio.origin;
		await page
			.context()
			.route("**/*", (route) =>
				new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
			);
		await expect.poll(studio.token).not.toBe("");
		await claimOwner(page, studio, crypto.randomUUID());
		const connected = await ownerRequest(page).post(`${origin}/settings/providers/poyo?/connect`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo", key: providerFixtureKeys.poyo },
		});
		expect(connected.ok()).toBe(true);
		await studio.stop();
		studio = undefined;

		const now = Date.now();
		const db = await openInstallation(directory);
		try {
			const quote = '{"status":"unknown","reason":"missing-feed","maxAttempts":1}';
			const model = options.kling ? klingSetKey.model : "seedream-5.5";
			const operation = options.kling ? klingSetKey.operation : "text-to-image";
			const contract = options.kling
				? imageJobContract(klingSetKey, null, undefined, undefined, 2)
				: null;
			await db.use((tx) =>
				tx.run(sql`INSERT INTO image_job
					(id,binding,provider,revision,quote,state,model,operation,created_at,
					 dispatch_started_at,submission_recorded_at,task_id,phase_changed_at,save_hold,contract)
					VALUES ('retry','{}','poyo',1,${quote},'completed',${model},${operation},
					 ${now - 10000},${now - 10000},${now - 5000},'retry',
					 ${now + (options.skew ?? 0)},${options.fail ? "removed" : "failed"},${contract})`),
			);
		} finally {
			await db.close();
		}
		const restart = async (time: number, prepare?: OfflineSetup) => {
			await studio?.stop();
			studio = undefined;
			await prepare?.(directory, time);
			studio = await startStudio(directory, port, false, {
				...fixtures.env,
				SILUET_TEST_PROVIDER_FIXED_TIME: String(time),
			});
		};
		await restart(now, options.prepare);
		await page.addInitScript(() => {
			Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
		});
		// Keep the fixed-time publication inside the tab's announcement window through setup.
		await page.clock.install({ time: now - 60_000 });
		await page.goto(`${origin}/jobs`);
		const idleLabel = options.fail || options.prepare ? "Nothing in progress" : "1 failed";
		await expect(page.getByRole("region", { name: "Activity" })).toContainText(
			options.activityLabel ?? idleLabel,
		);
		await row(page).focus();
		let reloads = 0;
		page.on("request", (request) => {
			if (isHistory(request.url())) reloads++;
		});
		await run({
			origin,
			now,
			restart,
			statusStarted: statusStarted.promise,
			releaseStatus: () => statusRelease.resolve(),
			reloads: () => reloads,
		});
		expect(fixtures.requests.some(({ path }) => path.endsWith("/submit"))).toBe(false);
		expect(fixtures.requests.some(({ path }) => path === "/unexpected")).toBe(false);
	} finally {
		statusRelease.resolve();
		await studio?.stop();
		await fixtures.stop();
		await rm(directory, { recursive: true, force: true });
	}
}

test("Jobs announces an expired download when Activity only says Completed", async ({ page }) => {
	const delay = 10_000;
	await withRetry(
		page,
		{
			activityLabel: "1 active",
			prepare: async (directory, time) => {
				const db = await openInstallation(directory);
				try {
					await db.use((tx) =>
						tx.run(sql`UPDATE image_job SET save_hold=NULL, save_due=${time + delay},
							expires_at=${time + delay} WHERE id='retry'`),
					);
				} finally {
					await db.close();
				}
			},
		},
		async ({ origin, now, restart }) => {
			const stripLog = page.getByRole("log", { name: "Activity updates" });
			const jobsLog = page.getByRole("log", { name: "Job updates" });
			const waiting = row(page).getByText("Waiting to download", { exact: true });
			await expect(waiting).toBeVisible();
			await expect(stripLog).toHaveText("Seedream 5.5 job retry. Saving to Gallery.");
			await expect(jobsLog).toBeEmpty();
			const region = await jobsLog.elementHandle();

			await restart(now + delay);
			await page.clock.fastForward(2500);
			const expired = "Not saved · the provider link has expired";
			await expect(row(page).getByText(expired, { exact: true })).toBeVisible();
			await expect(stripLog).toHaveText("Seedream 5.5 job retry. Completed.");
			await expect(jobsLog).toHaveText(`Seedream 5.5 job retry. ${expired}.`);
			await expect(jobsLog).toHaveAttribute("aria-live", "polite");
			await expect(jobsLog).toHaveAttribute("aria-relevant", "additions");
			await expect(jobsLog).toHaveCSS("position", "absolute");
			expect(await jobsLog.ariaSnapshot()).toContain(expired);
			expect(await region?.evaluate((element) => element.isConnected)).toBe(true);
			await expect(row(page)).toBeFocused();
			await page.keyboard.press("Tab");
			await expect(row(page).getByRole("button", { name: "Refresh status" })).toBeFocused();

			const spoken = await jobsLog.locator("span").elementHandle();
			await setVisibility(page, "hidden");
			await Promise.all([
				page.waitForResponse((response) => isHistory(response.url())),
				pollActivity(page, origin, () => setVisibility(page, "visible")),
			]);
			await pollActivity(page, origin, () => page.clock.fastForward(16_000));
			expect(await spoken?.evaluate((element) => element.isConnected)).toBe(true);
		},
	);
});

test("Jobs announces a save waiting for its original key even with no active Activity", async ({
	page,
}) => {
	await withRetry(page, { fail: true }, async ({ origin, now, restart }) => {
		const jobsLog = page.getByRole("log", { name: "Job updates" });
		await expect(jobsLog).toBeEmpty();
		await setVisibility(page, "hidden");
		await restart(now, async (directory) => {
			const db = await openInstallation(directory);
			try {
				await db.use((tx) =>
					tx.run(sql`UPDATE image_job SET save_hold=NULL, save_due=${now}, revision=2
						WHERE id='retry'`),
				);
			} finally {
				await db.close();
			}
		});
		const activity = await pollActivity(page, origin, () => setVisibility(page, "visible"));
		expect(activity).toEqual({ items: [], recent: [], overflow: 0 });
		const status = "Download waits for the original API key";
		await expect(row(page).getByText(status, { exact: true })).toBeVisible();
		await expect(jobsLog).toHaveText(`Seedream 5.5 job retry. ${status}.`);
		await expect(page.getByRole("log", { name: "Activity updates" })).toBeEmpty();
	});
});

function publishSet(
	count: 2 | 3,
	revision: string,
	previous?: string,
	contract = orderedSetSave(count, ["image/png"], "standard"),
): OfflineSetup {
	return async (directory, time) => {
		const db = await openInstallation(directory);
		const realNow = Date.now;
		try {
			Date.now = () => time;
			const saves = saveIntentStore(db);
			const gallery = galleryStorage(db);
			const info = { mime: "image/png", width: 8, height: 8 };
			if (!previous)
				await db.use((tx) =>
					tx.run(sql`UPDATE image_job SET save_hold=NULL, save_due=${time} WHERE id='retry'`),
				);
			const claim = previous
				? await saves.claimMissing("retry", revision, time)
				: await saves.claim("retry", revision, time);
			expect(claim).toBeTruthy();
			const attempt = previous
				? gallery.missingAttempt("retry", revision, contract, previous)
				: gallery.imageSetAttempt("retry", revision, contract);
			try {
				if (previous) {
					for (const member of await gallery.setMembers("retry", previous))
						if (member.state === "saved") attempt.carry(member);
				}
				const position = previous ? 2 : 1;
				await attempt.stage(position, editedPng, info);
				for (const missing of [2, 3])
					if (missing <= count && missing !== position)
						attempt.settle({ position: missing, state: "unavailable", reason: "transfer" });
				expect(await attempt.publish(count)).toBe("saved");
			} finally {
				await attempt.cleanup();
			}
		} finally {
			Date.now = realNow;
			await db.close();
		}
	};
}

for (const count of [2, 3] as const) {
	test(`visible Jobs refreshes once when an equal-time publication saves a second image of ${count}`, async ({
		page,
	}) => {
		const first = crypto.randomUUID();
		const second = crypto.randomUUID();
		await withRetry(
			page,
			{ prepare: publishSet(count, first) },
			async ({ origin, now, restart, reloads }) => {
				const stripLog = page.getByRole("log", { name: "Activity updates" });
				const jobsLog = page.getByRole("log", { name: "Job updates" });
				await expect(row(page).getByText(`Saved 1 of ${count}`, { exact: true })).toBeVisible();
				await expect(jobsLog).toBeEmpty();
				await expect(stripLog).toHaveText("Seedream 5.5 job retry. Saved to Gallery.");
				const firstAnnouncement = await stripLog.locator("span").elementHandle();
				const before = await pollActivity(page, origin, () => page.clock.fastForward(16_000));
				expect(reloads()).toBe(0);
				expect(await firstAnnouncement?.evaluate((element) => element.isConnected)).toBe(true);

				await restart(now, publishSet(count, second, first));
				const after = await pollActivity(page, origin, () => page.clock.fastForward(16_000));
				await expect(
					row(page).getByText(count === 2 ? "Saved" : "Saved 2 of 3", { exact: true }),
				).toBeVisible();
				await expect
					.poll(() => firstAnnouncement?.evaluate((element) => element.isConnected))
					.toBe(false);
				await expect(stripLog).toHaveText("Seedream 5.5 job retry. Saved to Gallery.");
				await expect(jobsLog).toHaveText(
					count === 2 ? "" : "Seedream 5.5 job retry. Gallery is missing 1 of 3 requested images.",
				);
				const secondAnnouncement = await stripLog.locator("span").elementHandle();
				const ending = { job: "retry", name: "Seedream 5.5", phase: "saved", time: now };
				const digest = (revision: string) => createHash("sha256").update(revision).digest("hex");
				expect(before.recent).toEqual([{ ...ending, setRevision: digest(first) }]);
				expect(after.recent).toEqual([{ ...ending, setRevision: digest(second) }]);
				await expect(row(page)).toBeFocused();
				await pollActivity(page, origin, () => page.clock.fastForward(16_000));
				await pollActivity(page, origin, () => page.clock.fastForward(16_000));
				expect(reloads()).toBe(1);
				expect(await secondAnnouncement?.evaluate((element) => element.isConnected)).toBe(true);
			},
		);
	});
}

test("Jobs announces a refused Kling image when retry leaves the saved count unchanged", async ({
	page,
	context,
}) => {
	await withRetry(
		page,
		{ kling: true, prepare: publishSet(2, crypto.randomUUID(), undefined, klingSeriesSave(2)) },
		async ({ origin }) => {
			const stripLog = page.getByRole("log", { name: "Activity updates" });
			const jobsLog = page.getByRole("log", { name: "Job updates" });
			const members = row(page).getByRole("list", { name: "Images by position" });
			const saved = row(page).getByText("Saved 1 of 2", { exact: true });
			const sharedAnnouncement = "kling-4.0-image job retry. Saved to Gallery.";
			await expect(members).toContainText("Image 2: unavailable");
			await expect(saved).toBeVisible();
			await expect(stripLog).toHaveText(sharedAnnouncement);
			await expect(jobsLog).toBeEmpty();
			const firstAnnouncement = await stripLog.locator("span").elementHandle();

			const retryTab = await context.newPage();
			try {
				await retryTab.goto(`${origin}/jobs`);
				await row(retryTab).getByRole("button", { name: "Retry missing positions" }).press("Enter");
				await expect(row(retryTab)).toContainText("Image 2: refused");
				await expect(retryTab.getByRole("button", { name: "Retry missing positions" })).toHaveCount(
					0,
				);
				await pollActivity(page, origin, () => page.clock.fastForward(16_000));
				await expect(members).toContainText("Image 2: refused");
				await expect(saved).toBeVisible();
				await expect
					.poll(() => firstAnnouncement?.evaluate((element) => element.isConnected))
					.toBe(false);
				await expect(stripLog).toHaveText(sharedAnnouncement);
				await expect(row(page)).toBeFocused();
				await expect(jobsLog).toHaveText(
					"kling-4.0-image job retry. Image 2 was refused. The image type is not one this set saves.",
				);
				const refusal = await jobsLog.locator("span").elementHandle();
				const publication = await stripLog.locator("span").elementHandle();
				await pollActivity(page, origin, () => page.clock.fastForward(16_000));
				await pollActivity(page, origin, () => page.clock.fastForward(16_000));
				await setVisibility(page, "hidden");
				const [history] = await Promise.all([
					page.waitForResponse((response) => isHistory(response.url())),
					pollActivity(page, origin, () => setVisibility(page, "visible")),
				]);
				await history.finished();
				await expect(saved).toBeVisible();
				await expect(row(page)).toBeFocused();
				expect(await refusal?.evaluate((element) => element.isConnected)).toBe(true);
				expect(await publication?.evaluate((element) => element.isConnected)).toBe(true);
			} finally {
				await retryTab.close();
			}
		},
	);
});

test("Jobs shows a retry's exact failure when its ending and the removed snapshot have the same time", async ({
	page,
	context,
}) => {
	await withRetry(
		page,
		{ fail: true },
		async ({ origin, now, statusStarted, releaseStatus, reloads }) => {
			const retryTab = await context.newPage();
			await retryTab.goto(`${origin}/jobs`);
			await expect(row(page).getByText("Removed from Gallery", { exact: true })).toBeVisible();
			await row(retryTab).getByRole("button", { name: "Download again" }).press("Enter");
			await statusStarted;
			releaseStatus();
			await expect(row(retryTab).getByText("Download failed", { exact: true })).toBeVisible();
			expect(
				(await pollActivity(page, origin, () => setVisibility(page, "visible"))).recent,
			).toEqual([expect.objectContaining({ job: "retry", phase: "failed", time: now })]);
			await expect(row(page).getByText("Download failed", { exact: true })).toBeVisible();
			await expect(page.getByRole("log", { name: "Activity updates" })).toHaveText(
				"Seedream 5.5 job retry. Download failed.",
			);
			await expect(page.getByRole("log", { name: "Job updates" })).toBeEmpty();
			await expect(row(page)).toBeFocused();
			await pollActivity(page, origin, () => setVisibility(page, "visible"));
			expect(reloads()).toBe(1);
		},
	);
});

test("Jobs reconciles a backward-time save after an older history response is applied", async ({
	page,
	context,
}) => {
	await withRetry(page, { skew: 60_000 }, async ({ origin, now, reloads }) => {
		const retryTab = await context.newPage();
		await retryTab.goto(`${origin}/jobs`);
		const captured = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const before = await pollActivity(page, origin, () => setVisibility(page, "visible"));
		await page.route(
			(url) => isHistory(url.href),
			async (route) => {
				const response = await route.fetch();
				expect(response.ok()).toBe(true);
				captured.resolve();
				await release.promise;
				await route.fulfill({ response });
			},
			{ times: 1 },
		);
		await page.route(
			`${origin}/activity`,
			(route) =>
				route.fulfill({
					json: {
						...before,
						items: [
							{
								job: "other",
								phase: "saving",
								name: "Seedream 5.5",
								provider: "poyo",
								kind: "image",
								since: now,
							},
						],
					} satisfies Activity,
				}),
			{ times: 1 },
		);
		const history = page.waitForResponse((response) => isHistory(response.url()));
		try {
			await pollActivity(page, origin, () => setVisibility(page, "visible"));
			await captured.promise;
			await row(retryTab).getByRole("button", { name: "Retry download" }).press("Enter");
			await expect(openSaved(retryTab)).toBeVisible();
			const saved = await pollActivity(page, origin, () => setVisibility(page, "visible"));
			expect(saved.recent).toEqual([
				expect.objectContaining({ job: "retry", phase: "saved", time: now }),
			]);
			expect(reloads()).toBe(1);
		} finally {
			release.resolve();
		}
		await (await history).finished();
		await expect(openSaved(page)).toBeVisible();
		await expect(row(page)).toBeFocused();
		expect(reloads()).toBe(2);
		await pollActivity(page, origin, () => setVisibility(page, "visible"));
		expect(reloads()).toBe(2);
	});
});

for (const expires of [false, true]) {
	test(`Jobs retries a rejected history invalidation ${expires ? "after the ending expires" : "with the same ending"}`, async ({
		page,
		context,
	}) => {
		await withRetry(page, {}, async ({ origin, now, restart, reloads }) => {
			const retryTab = await context.newPage();
			await retryTab.goto(`${origin}/jobs`);
			await row(retryTab).getByRole("button", { name: "Retry download" }).press("Enter");
			await expect(openSaved(retryTab)).toBeVisible();

			const errors: Error[] = [];
			page.on("pageerror", (error) => errors.push(error));
			// A data redirect that cannot be parsed rejects invalidate() without replacing Jobs.
			await page.route(
				(url) => isHistory(url.href),
				(route) => route.fulfill({ json: { type: "redirect", location: "http://[" } }),
				{ times: 1 },
			);
			const rejected = page.waitForResponse((response) => isHistory(response.url()));
			const first = await pollActivity(page, origin, () => setVisibility(page, "visible"));
			await (await rejected).finished();
			await expect(openSaved(page)).toHaveCount(0);
			if (expires) await restart(now + 11 * 60_000);
			const second = await pollActivity(page, origin, () => setVisibility(page, "visible"));
			expect(second).toEqual(expires ? { items: [], recent: [], overflow: 0 } : first);
			await expect(openSaved(page)).toBeVisible({ timeout: 5000 });
			await expect(row(page)).toBeFocused();
			expect(errors).toEqual([]);
			await pollActivity(page, origin, () => setVisibility(page, "visible"));
			expect(reloads()).toBe(2);
		});
	});
}

test("Jobs catches up once on return after recent Activity expires", async ({ page, context }) => {
	await withRetry(page, {}, async ({ origin, now, restart, reloads }) => {
		const retryTab = await context.newPage();
		await retryTab.goto(`${origin}/jobs`);
		await setVisibility(page, "hidden");
		let polls = 0;
		page.on("request", (request) => {
			if (request.url() === `${origin}/activity`) polls++;
		});
		await row(retryTab).getByRole("button", { name: "Retry download" }).press("Enter");
		await expect(openSaved(retryTab)).toBeVisible();
		await restart(now + 11 * 60_000);
		await page.clock.fastForward(11 * 60_000);
		expect(polls).toBe(0);
		expect(reloads()).toBe(0);

		const resumed = await pollActivity(page, origin, () => setVisibility(page, "visible"));
		expect(resumed).toEqual({ items: [], recent: [], overflow: 0 });
		await expect(openSaved(page)).toBeVisible();
		await expect(row(page)).toBeFocused();
		expect(reloads()).toBe(1);
		await pollActivity(page, origin, () => page.clock.fastForward(16_000));
		expect(reloads()).toBe(1);

		await retryTab.goto(origin);
		await retryTab.getByRole("button", { name: "Sign out" }).press("Enter");
		await expect(page).toHaveURL(`${origin}/sign-in`);
		await expect(page.getByRole("region", { name: "Activity" })).toHaveCount(0);
		const before = polls;
		await page.clock.fastForward(16_000);
		expect(polls).toBe(before);
		expect(reloads()).toBe(1);
	});
});
