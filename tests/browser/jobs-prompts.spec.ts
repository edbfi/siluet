import { randomUUID } from "node:crypto";
import { cp, mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openInstallation } from "../../src/lib/server/db/installation";
import { openPromptFile } from "../../src/lib/server/db/prompt-store";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest, signInOwner } from "./owner-session";
import { test } from "./studio-test";

const start = `A ${"😀".repeat(158)}`;
const full = `A\t\n${"😀".repeat(158)} tail <a href="https://example.test/">plain</a>\nLast line`;
const privateOption = "draft-text-marker";
const jobsData = "**/jobs/__data.json*";
const promptPath = (id: string) => `/jobs/${id}/prompt`;
const disclosure = (page: Page) => page.locator("#job-image details");

async function seed(directory: string, fault?: "deleting" | "unavailable") {
	const now = Date.now();
	const quote = JSON.stringify({ status: "unknown", reason: "missing-feed", maxAttempts: 1 });
	const db = await openInstallation(directory);
	try {
		await db.use(async (tx) => {
			await tx.run(sql`INSERT INTO image_batch(id,binding,provider,revision,model,operation,
				terms_digest,disclosure_version,quote,accepted_unknown,request_count,retry_limit,
				created_at,deadline,closed_reason,closed_at)
				VALUES ('batch','binding','poyo',1,'seedream-5.5','generate','terms','d4',${quote},
					1,1,0,${now},${now + 120_000},'finished',${now})`);
			for (const [id, model, operation, batch] of [
				["image", "z-image-turbo", "text-to-image", null],
				["missing", "z-image-turbo", "text-to-image", null],
				["bria", "bria-rmbg-3.0", "image-background-removal", null],
				["bria-prompt", "bria-rmbg-3.0", "image-background-removal", null],
				["attempt", "seedream-5.5", "text-to-image", "batch"],
			]) {
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,
					operation,created_at,poll_deadline,batch_id,slot,attempt)
					VALUES (${id},'binding','poyo',1,${quote},'rejected',${model},${operation},${now},
						NULL,${batch},${batch ? 1 : null},${batch ? 1 : null})`);
			}
		});
	} finally {
		await db.close();
	}
	const folder = join(directory, "prompts");
	if (fault === "unavailable") {
		await mkdir(folder, { mode: 0o700 });
		await writeFile(join(folder, "0.db"), "damaged store", { mode: 0o600 });
		return;
	}
	const store = await openPromptFile(folder, 0, { create: true });
	if (!store) throw new Error("Missing prompt store.");
	try {
		for (const [claimId, prompt] of [
			["image", full],
			["batch", "Batch prompt"],
			["bria", null],
			["bria-prompt", "Keep the glass rim"],
			// A batch attempt is never a prompt claim, even with a stray store row.
			["attempt", "wrong-row-marker"],
		] as const) {
			await store.insert({
				claimId,
				savedAt: now,
				studio: "image",
				prompt,
				draft: JSON.stringify({ text: { negative_prompt: privateOption } }),
			});
		}
	} finally {
		await store.close();
	}
	if (fault === "deleting") await symlink(join(directory, "installation.id"), join(folder, "link"));
}

async function withStudio(
	page: Page,
	run: (origin: string, directory: string) => Promise<void>,
	fault?: "deleting" | "unavailable",
) {
	const directory = await createOwnerDirectory();
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory);
		const password = randomUUID();
		await claimOwner(page, studio, password);
		await studio.stop();
		await seed(directory, fault);
		// Use a fresh listener for sign-in so Firefox cannot reuse the stopped connection.
		studio = await startStudio(directory);
		await signInOwner(page, studio.origin.origin, password);
		await run(studio.origin.origin, directory);
		expect(studio.diagnostics()).not.toContain(privateOption);
		expect(studio.diagnostics()).not.toContain("Last line");
	} finally {
		await studio?.stop();
		await rm(directory, { recursive: true, force: true });
	}
}

test("Jobs projects previews and fetches plain text on every disclosure open", async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 800 });
	await withStudio(page, async (origin) => {
		const gets: string[] = [];
		let jobsReads = 0;
		page.on("request", (request) => {
			const path = new URL(request.url()).pathname;
			if (path === "/jobs/__data.json") jobsReads++;
			if (path.endsWith("/prompt")) gets.push(request.url());
		});
		const load = page.waitForResponse((response) => response.url().includes("/jobs/__data.json"));
		await page.goto(`${origin}/jobs`);
		await expect(page.locator("#job-image")).toContainText(`Prompt ${start}…`);
		await expect(page.getByText(`${start}…`)).toHaveCSS("white-space", "nowrap");
		await expect(page.locator("#job-batch")).toContainText("Prompt Batch prompt");
		await expect(page.locator("#job-batch summary")).toHaveCount(1);
		await expect(page.locator("#job-attempt summary")).toHaveCount(0);
		await expect(page.locator("#job-bria")).not.toContainText("Prompt");
		await expect(page.locator("#job-bria-prompt")).toContainText("Keep the glass rim");
		await expect(page.locator("#job-bria-prompt summary")).toHaveText("Show full prompt");
		await expect(page.locator("#job-missing")).toContainText("Prompt not saved.");
		const data = await load;
		expect(data.headers()["cache-control"]).toBe("private, no-store");
		expect(await data.text()).not.toMatch(/Last line|draft-text-marker|wrong-row-marker/);
		expect(gets).toEqual([]);
		const anonymous = await page.request.get(origin + promptPath("image"));
		expect(anonymous.status()).toBe(401);
		expect(anonymous.headers()["cache-control"]).toBe("private, no-store");
		expect(await anonymous.text()).not.toContain("Last line");

		const summary = disclosure(page).locator("summary");
		await expect(summary).toHaveText("Show full prompt");
		const reply = page.waitForResponse(
			(response) => response.url() === origin + promptPath("image"),
		);
		await summary.press("Enter");
		const response = await reply;
		expect(response.headers()["cache-control"]).toBe("private, no-store");
		expect(await response.json()).toEqual({ prompt: full, revision: 0 });
		const body = disclosure(page).locator("p");
		await expect(body).toHaveText(full, { useInnerText: true });
		expect(await body.textContent()).toBe(full);
		await expect(body).toHaveCSS("white-space", "pre-wrap");
		await expect(disclosure(page).getByRole("link")).toHaveCount(0);
		await summary.press("Enter");
		await expect(body).toHaveCount(0);
		const openedAgain = page.waitForResponse((res) => res.url() === origin + promptPath("image"));
		await summary.press("Enter");
		await openedAgain;
		await expect(body).toHaveText(full, { useInnerText: true });
		expect(gets).toHaveLength(2);
		for (const id of ["bria", "attempt", "missing", "absent"])
			expect((await ownerRequest(page).get(origin + promptPath(id))).status()).toBe(404);
		const batch = await ownerRequest(page).get(origin + promptPath("batch"));
		expect(await batch.json()).toEqual({ prompt: "Batch prompt", revision: 0 });

		// If a read finds the row gone, the disclosure closes as soon as its answer arrives.
		const endpoint = `**${promptPath("image")}`;
		await page.route(endpoint, (route) => route.fulfill({ status: 404 }));
		await summary.press("Enter");
		await summary.press("Enter");
		await expect(page.locator("#job-image")).toContainText("Prompt not saved.");
		await expect(disclosure(page)).toHaveCount(0);
		await page.unroute(endpoint);
		expect(jobsReads).toBe(1);

		// This history is settled. Returning to the tab is enough to load it again.
		const reload = page.waitForRequest(jobsData);
		await page.evaluate(() => {
			Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await reload;
		await expect(summary).toBeVisible();
		const job = page.locator("#job-image");
		const failure = "Siluet could not load the full prompt. Close and reopen to try again.";
		const privacy = job.getByRole("link", { name: "Settings › Privacy" });
		for (const status of [401, 500, null]) {
			await page.route(endpoint, (route) =>
				status === null ? route.abort() : route.fulfill({ status }),
			);
			await summary.press("Enter");
			await expect(disclosure(page)).toContainText(failure);
			await expect(job).toContainText(start);
			await expect(privacy).toHaveCount(0);
			await summary.press("Enter");
			await expect(disclosure(page)).not.toHaveAttribute("open");
			await page.unroute(endpoint);
		}
		await summary.press("Enter");
		await expect(disclosure(page).locator("p")).toHaveText(full);
		await summary.press("Enter");
		await expect(disclosure(page)).not.toHaveAttribute("open");
		await page.route(endpoint, (route) => route.fulfill({ status: 503 }));
		await summary.press("Enter");
		await expect(job).toContainText("Saved prompts are unavailable.");
		await expect(privacy).toHaveAttribute("href", "/settings/privacy");
		await expect(disclosure(page)).toHaveCount(0);
	});
});

test("turn-off clears both Jobs views before their reloads and ignores a late full response", async ({
	page,
	context,
}) => {
	await withStudio(
		page,
		async (origin, directory) => {
			const second = await context.newPage();
			// This view receives the same notice over the storage fallback.
			await second.addInitScript(() => Object.assign(window, { BroadcastChannel: undefined }));
			const privacy = await context.newPage();
			await Promise.all([
				page.goto(`${origin}/jobs`),
				second.goto(`${origin}/jobs`),
				privacy.goto(`${origin}/settings/privacy`),
			]);
			await expect(privacy.getByText("5 saved prompts")).toBeVisible();
			for (const tab of [page, second]) await expect(disclosure(tab)).toBeVisible();
			await disclosure(page).locator("summary").click();
			await expect(disclosure(page)).toContainText("Last line");
			const read = Promise.withResolvers<void>();
			const releaseFull = Promise.withResolvers<void>();
			const fullSettled = Promise.withResolvers<void>();
			const releaseLoads = Promise.withResolvers<void>();
			await second.route(`**${promptPath("image")}`, async (route) => {
				const response = await route.fetch();
				read.resolve();
				await releaseFull.promise;
				await route.fulfill({ response }).catch(() => {});
				fullSettled.resolve();
			});
			try {
				await disclosure(second).locator("summary").click();
				await read.promise;
				const reloads = [page, second].map((tab) => tab.waitForRequest(jobsData));
				for (const tab of [page, second])
					await tab.route(jobsData, async (route) => {
						await releaseLoads.promise;
						await route.fallback().catch(() => {});
					});
				await privacy.getByRole("switch", { name: "Save prompts" }).click();
				await privacy.getByRole("button", { name: "Turn off and delete" }).click();
				await expect(privacy.getByRole("alertdialog")).toContainText("Storing is off");
				await Promise.all(reloads);
				releaseFull.resolve();
				await fullSettled.promise;
				for (const tab of [page, second]) {
					await expect(tab.locator("#job-image")).not.toContainText(/Last line|😀/);
					await expect(disclosure(tab)).toHaveCount(0);
				}
				expect((await ownerRequest(page).get(origin + promptPath("image"))).status()).toBe(404);
			} finally {
				releaseFull.resolve();
				releaseLoads.resolve();
			}
			for (const tab of [page, second])
				await expect(tab.locator("#job-image")).toContainText("Prompt not saved.");

			// A completed Delete now also refreshes Jobs, without a change of revision.
			await privacy.getByRole("button", { name: "Cancel" }).click();
			await rm(join(directory, "prompts", "link"));
			const refreshed = page.waitForRequest(jobsData);
			await privacy.getByRole("button", { name: "Delete now" }).click();
			await refreshed;
			await expect(privacy.getByText("No saved prompts")).toBeVisible();
			expect((await ownerRequest(page).get(origin + promptPath("image"))).status()).toBe(404);
			const notice = await page.evaluate(() => {
				const key = Object.keys(localStorage).find((key) => key.startsWith("siluet-prompts-"));
				return key ? JSON.parse(localStorage.getItem(key) ?? "{}") : null;
			});
			expect(notice).toEqual({ id: expect.any(String), revision: 1 });
		},
		"deleting",
	);
});

test("a Privacy notice revokes prompts while idle Activity refreshes Jobs", async ({
	page,
	context,
}) => {
	await withStudio(page, async (origin) => {
		await page.clock.install();
		const privacy = await context.newPage();
		await privacy.goto(`${origin}/settings/privacy`);
		let recent: { job: string; phase: "failed"; name: string; time: number }[] = [];
		await page.route(`${origin}/activity`, (route) =>
			route.fulfill({ json: { items: [], recent, overflow: 0 } }),
		);
		const firstPoll = page.waitForResponse(`${origin}/activity`);
		await page.goto(`${origin}/jobs`);
		await firstPoll;
		const job = page.locator("#job-image");
		await disclosure(page).locator("summary").click();
		await expect(disclosure(page)).toContainText("Last line");
		await job.focus();

		const captured = Promise.withResolvers<string>();
		const release = Promise.withResolvers<void>();
		const recover = Promise.withResolvers<void>();
		const reads: string[] = [];
		let released = false;
		const delivered = Promise.withResolvers<void>();
		await page.route(jobsData, async (route) => {
			reads.push(released ? "after release" : "before release");
			if (reads.length !== 1) {
				await recover.promise;
				await route.fallback().catch(() => {});
				return;
			}
			const response = await route.fetch();
			captured.resolve(await response.text());
			await release.promise;
			await route.fulfill({ response }).catch(() => {});
			delivered.resolve();
		});
		try {
			recent = [
				{
					job: "image",
					phase: "failed",
					name: "Z Image Turbo",
					time: await page.evaluate(() => Date.now()),
				},
			];
			await page.clock.fastForward(16_000);
			expect(await captured.promise).toContain(start);
			const announcements = page.getByRole("region", { name: "Activity" }).getByRole("log");
			await expect(announcements).toContainText("Failed.");
			const announced = await announcements.locator("span").elementHandle();
			await privacy.getByRole("switch", { name: "Save prompts" }).click();
			await privacy.getByRole("button", { name: "Turn off and delete" }).click();
			await expect(disclosure(page)).toHaveCount(0);
			await expect(job).not.toContainText(/Last line|😀/);
			await expect(job).toBeFocused();
			released = true;
			release.resolve();
			await delivered.promise;
			await expect(disclosure(page)).toHaveCount(0);
			recover.resolve();
			await expect(job).toContainText("Prompt not saved.");
			await expect(job).toBeFocused();

			const nextPoll = page.waitForResponse(`${origin}/activity`);
			await page.clock.fastForward(16_000);
			await nextPoll;
			await expect(announcements.locator("span")).toHaveText(/Failed\.$/);
			expect(await announced?.evaluate((node) => node.isConnected)).toBe(true);
			expect(reads).toEqual(["before release", "after release"]);
			await expect(job).not.toContainText(/Last line|😀/);
		} finally {
			release.resolve();
			recover.resolve();
		}
	});
});

for (const transport of ["storage", "broadcast"] as const) {
	test(`the setup offer revokes an initial Jobs response over ${transport} alone`, async ({
		page,
		context,
	}) => {
		await withStudio(page, async (origin) => {
			const privacy = await context.newPage();
			const mounting = await context.newPage();
			if (transport === "storage") {
				await mounting.addInitScript(() => Object.assign(window, { BroadcastChannel: undefined }));
			} else {
				await privacy.addInitScript(() => {
					const set = Storage.prototype.setItem;
					Storage.prototype.setItem = function (key, value) {
						if (key.startsWith("siluet-prompts-"))
							throw new DOMException("Test quota", "QuotaExceededError");
						set.call(this, key, value);
					};
				});
			}
			await privacy.goto(`${origin}/settings/privacy?offer`);
			await page.goto(`${origin}/jobs`);
			await expect(disclosure(page)).toBeVisible();

			// Capture the original server response and hold it while Privacy deletes the prompts.
			const captured = Promise.withResolvers<string>();
			const release = Promise.withResolvers<void>();
			await mounting.route(
				jobsData,
				async (route) => {
					const response = await route.fetch();
					captured.resolve(await response.text());
					await release.promise;
					await route.fulfill({ response }).catch(() => {});
				},
				{ times: 1 },
			);
			const fresh = Promise.withResolvers<void>();
			const releaseFresh = Promise.withResolvers<void>();
			try {
				await mounting.goto(`${origin}/jobs`, { waitUntil: "domcontentloaded" });
				expect(await captured.promise).toContain(start);
				await mounting.route(jobsData, async (route) => {
					fresh.resolve();
					await releaseFresh.promise;
					await route.fallback().catch(() => {});
				});
				await mounting.evaluate((transport) => {
					const root = document.documentElement;
					new MutationObserver((changes) => {
						for (const { target, addedNodes, oldValue } of changes) {
							if (
								oldValue?.includes("😀") ||
								(target.nodeType === Node.TEXT_NODE && target.textContent?.includes("😀")) ||
								Array.from(addedNodes).some((node) => node.textContent?.includes("😀"))
							)
								root.setAttribute("data-revoked-prompt-rendered", "");
						}
					}).observe(root, {
						subtree: true,
						childList: true,
						characterData: true,
						characterDataOldValue: true,
					});
					if (transport === "broadcast") {
						// Confirm that the real notice arrives in this document before we release Jobs data.
						const id = document.querySelector<HTMLMetaElement>(
							'meta[name="siluet-installation"]',
						)?.content;
						const channel = new BroadcastChannel(`siluet-prompts-${id}`);
						channel.onmessage = ({ data }) => {
							if (data.revision !== 1) return;
							root.setAttribute("data-prompt-notice", "received");
							channel.close();
						};
					}
				}, transport);

				await privacy.getByRole("switch", { name: "Save prompts" }).click();
				await privacy.getByRole("button", { name: "Continue" }).click();
				const changed = page.waitForRequest(jobsData);
				await privacy.getByRole("button", { name: "Turn off and delete" }).click();
				await expect(privacy).toHaveURL(`${origin}/`);
				await changed;
				const marker = await mounting.evaluate(() =>
					Object.keys(localStorage).find((key) => key.startsWith("siluet-prompts-")),
				);
				if (transport === "broadcast") {
					expect(marker).toBeUndefined();
					await expect(mounting.locator("html")).toHaveAttribute("data-prompt-notice", "received");
				} else {
					expect(marker).toBeDefined();
				}

				release.resolve();
				await expect(mounting.locator("#job-image")).toBeVisible();
				await expect(disclosure(mounting)).toHaveCount(0);
				await fresh.promise;
			} finally {
				release.resolve();
				releaseFresh.resolve();
			}
			for (const tab of [page, mounting]) {
				await expect(tab.locator("#job-image")).toContainText("Prompt not saved.");
				await expect(disclosure(tab)).toHaveCount(0);
			}
			await expect(mounting.locator("html")).not.toHaveAttribute("data-revoked-prompt-rendered");
			const endpoint = await ownerRequest(page).get(origin + promptPath("image"));
			expect(endpoint.status()).toBe(404);
			expect(await endpoint.text()).not.toContain("Last line");
		});
	});
}

test("a notice from before a backup restore lets fresh Jobs data establish the revision", async ({
	page,
	context,
}) => {
	await withStudio(page, async (origin) => {
		await page.addInitScript(() => Object.assign(window, { BroadcastChannel: undefined }));
		await page.goto(origin);
		await page.evaluate(() => {
			const id = document.querySelector<HTMLMetaElement>(
				'meta[name="siluet-installation"]',
			)?.content;
			if (!id) throw new Error("Missing installation ID.");
			localStorage.setItem(
				`siluet-prompts-${id}`,
				JSON.stringify({ id: crypto.randomUUID(), revision: 3 }),
			);
		});
		const reads: string[] = [];
		page.on("request", (request) => {
			if (new URL(request.url()).pathname === "/jobs/__data.json") reads.push(request.url());
		});
		await page.goto(`${origin}/jobs`);
		const summary = disclosure(page).locator("summary");
		await expect(summary).toBeVisible();
		await summary.click();
		await expect(disclosure(page).locator("p")).toHaveText(full);
		// A notice already present before the request needs no second Jobs load on mount.
		expect(reads).toHaveLength(1);

		// Playwright disables or does not exercise the cache, so dispatch its transition events.
		await page.evaluate(() =>
			dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
		);
		await expect(disclosure(page)).toHaveCount(0);
		const restored = page.waitForRequest(jobsData);
		await page.evaluate(() =>
			dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
		);
		await restored;
		await expect(summary).toBeVisible();
		await expect(disclosure(page).locator("p")).toHaveCount(0);
		await summary.click();
		await expect(disclosure(page).locator("p")).toHaveText(full);

		const privacy = await context.newPage();
		await privacy.goto(`${origin}/settings/privacy`);
		await privacy.getByRole("switch", { name: "Save prompts" }).click();
		await privacy.getByRole("button", { name: "Turn off and delete" }).click();
		await expect(disclosure(page)).toHaveCount(0);
		await expect(page.locator("#job-image")).toContainText("Prompt not saved.");
	});
});

test("mounted Jobs recovers from a restored backup after receiving a live revision 3 notice", async ({
	page,
	context,
}) => {
	const scratch = await createOwnerDirectory();
	const directory = join(scratch, "live");
	const backup = join(scratch, "backup");
	await mkdir(directory, { mode: 0o700 });
	let studio = await startStudio(directory);
	const { origin, port } = studio.origin;
	try {
		await claimOwner(page, studio, randomUUID());
		await studio.stop();
		await seed(directory);
		await cp(directory, backup, { recursive: true });
		studio = await startStudio(directory, port);

		// Use only storage and delay the first real notice until after the restore.
		await page.addInitScript(() => {
			Object.assign(window, { BroadcastChannel: undefined });
			window.addEventListener("storage", function holdFirstNotice(event: StorageEvent) {
				if (!event.key?.startsWith("siluet-prompts-") || !event.newValue) return;
				event.stopImmediatePropagation();
				window.removeEventListener("storage", holdFirstNotice);
				document.body.setAttribute(
					"data-delayed-prompt-notice",
					JSON.parse(event.newValue).revision,
				);
				const delayed = new StorageEvent("storage", { key: event.key, newValue: event.newValue });
				addEventListener("deliver-prompt-notice", () => dispatchEvent(delayed), { once: true });
			});
		});
		await page.goto(`${origin}/jobs`);
		const job = page.locator("#job-image");
		const summary = disclosure(page).locator("summary");
		await expect(summary).toBeVisible();
		await job.evaluate((element) => element.setAttribute("data-mounted-jobs", "true"));

		const privacy = await context.newPage();
		await privacy.goto(`${origin}/settings/privacy`);
		const toggle = privacy.getByRole("switch", { name: "Save prompts" });
		const confirm = privacy.getByRole("button", { name: "Turn off and delete" });
		await toggle.click();
		await confirm.click();
		await expect(privacy.getByText("No saved prompts")).toBeVisible();
		await expect(page.locator("body")).toHaveAttribute("data-delayed-prompt-notice", "1");
		await toggle.click();
		await expect(privacy.getByText("Saved.")).toBeVisible();

		await toggle.click();
		const noticed = page.waitForRequest(jobsData);
		await confirm.click();
		await noticed;
		await expect(job).toContainText("Prompt not saved.");
		const latestRevision = await privacy.evaluate(() => {
			const key = Object.keys(localStorage).find((key) => key.startsWith("siluet-prompts-"));
			return key && JSON.parse(localStorage.getItem(key) ?? "{}").revision;
		});
		expect(latestRevision).toBe(3);

		await studio.stop();
		await rename(directory, join(scratch, "deleted"));
		await rename(backup, directory);
		studio = await startStudio(directory, port);
		const refreshed = page.waitForResponse(
			(response) => response.url().includes("/jobs/__data.json") && response.ok(),
		);
		await page.evaluate(() => {
			Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
			document.dispatchEvent(new Event("visibilitychange"));
			Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await refreshed;
		await expect(summary).toBeVisible();
		await summary.click();
		await expect(disclosure(page).locator("p")).toHaveText(full);

		const releaseLate = Promise.withResolvers<void>();
		await page.route(jobsData, async (route) => {
			await releaseLate.promise;
			await route.fallback().catch(() => {});
		});
		try {
			const reloading = page.waitForRequest(jobsData);
			await page.evaluate(() => dispatchEvent(new Event("deliver-prompt-notice")));
			await reloading;
			await expect(disclosure(page)).toHaveCount(0);
		} finally {
			releaseLate.resolve();
		}
		await expect(summary).toBeVisible();
		await expect(disclosure(page).locator("p")).toHaveCount(0);
		await expect(job).toHaveAttribute("data-mounted-jobs", "true");
	} finally {
		await studio.stop();
		await rm(scratch, { recursive: true, force: true });
	}
});

test("Jobs links to Privacy when the store is unavailable", async ({ page }) => {
	await withStudio(
		page,
		async (origin) => {
			await page.goto(`${origin}/jobs`);
			const job = page.locator("#job-image");
			await expect(job).toContainText("Saved prompts are unavailable.");
			await expect(job.getByRole("link", { name: "Settings › Privacy" })).toHaveAttribute(
				"href",
				"/settings/privacy",
			);
			await expect(disclosure(page)).toHaveCount(0);
			const response = await ownerRequest(page).get(origin + promptPath("image"));
			expect(response.status()).toBe(503);
			expect(response.headers()["cache-control"]).toBe("private, no-store");
			expect(await response.text()).toBe("");
		},
		"unavailable",
	);
});
