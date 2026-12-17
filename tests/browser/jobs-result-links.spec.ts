import { rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import type { ImageJob } from "../../src/lib/server/db/image-job-store";
import { resultLinkStore } from "../../src/lib/server/db/job-result-links";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import { saveIntentStore } from "../../src/lib/server/db/save-intent";
import { originalPath } from "../../src/lib/server/services/gallery/reads/files";
import { galleryStorage } from "../../src/lib/server/services/gallery/storage";
import { verifyImage } from "../../src/lib/server/services/gallery/verify-image";
import { originalLinkLifetimeMs } from "../../src/lib/server/services/jobs/result-window";
import { createOwnerAccess } from "../../src/lib/server/services/owner/access";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startProviderFixtures } from "../fixtures/provider-connections";
import { referencePng } from "../fixtures/reference-image";
import { startStudio } from "./built-studio";
import { restrictToStudio } from "./gallery-capture-session";
import { signInOwner } from "./owner-session";
import { test } from "./studio-test";

const removed = crypto.randomUUID();
const lost = crypto.randomUUID();
const kept = crypto.randomUUID();
const hour = 3_600_000;
const signed = (id: string) =>
	`https://93.184.216.34/result/image?signature=QUERY_MARKER%2f+ab&task=${id}#FRAGMENT_MARKER`;
const markers = /QUERY_MARKER|FRAGMENT_MARKER/;

// Save through the ordinary Gallery publication fence. Only the oldest link
// will expire when the second server starts two hours later.
async function seed(directory: string, password: string, now: number) {
	const install = await openRuntimeInstallation(directory);
	try {
		const access = createOwnerAccess(install);
		await access.claim(access.rotate(), "creator", password, "fixture");
		const providers = providerStore(install);
		await providers.save("poyo", "fixture", now - originalLinkLifetimeMs, true, 0);
		const image = await verifyImage(referencePng);
		for (const id of [kept, lost, removed]) {
			const at = id === kept ? now - originalLinkLifetimeMs + hour : now;
			const task = `task-${id}`;
			await install.use((db) =>
				db.transaction(
					async (tx) => {
						const job = await tx.get<ImageJob>(sql`INSERT INTO image_job
							(id,binding,provider,revision,quote,state,model,created_at,submission_recorded_at,task_id,completion_seen,save_due)
							VALUES (${id},${id},'poyo',1,'{"status":"unknown","reason":"missing-feed"}','completed',
							'seedream-5.5',${at},${at},${task},1,${at}) RETURNING *`);
						if (!job) throw Error("Missing completed job");
						await resultLinkStore(install).record(tx, {
							job,
							origin: "https://api.poyo.ai",
							observedAt: at,
							firstCompletion: true,
							links: [{ position: 1, role: "primary", url: signed(id) }],
						});
					},
					{ behavior: "immediate" },
				),
			);
			const token = crypto.randomUUID();
			await saveIntentStore(install).claim(id, token, now);
			expect(await galleryStorage(install).publish(id, token, referencePng, image)).toBe("saved");
		}
		await providers.remove("poyo");
	} finally {
		await install.close();
	}
}

async function openSaved(page: Page, id: string) {
	await page.getByRole("link", { name: "Open saved image" }).press("Enter");
	const image = page.getByRole("img", { name: `Saved image from job ${id.slice(0, 8)}` });
	await expect(image).toHaveAttribute("src", /^blob:/);
	await image.evaluate((img: HTMLImageElement) => img.decode());
}

// The owner has access when the POST succeeds. Revoke the session before
// the tab receives the answer, then let that old answer settle.
async function signOutDuringRead(page: Page, origin: string) {
	const other = await page.context().newPage();
	const held = Promise.withResolvers<number>();
	const release = Promise.withResolvers<void>();
	const settled = Promise.withResolvers<void>();
	await page.route(
		"**/jobs/result-link",
		async (route) => {
			try {
				const response = await route.fetch();
				held.resolve(response.status());
				await release.promise;
				await route.fulfill({ response });
			} catch (error) {
				// A tab leaving Jobs can cancel its held response.
				held.reject(error);
			} finally {
				settled.resolve();
			}
		},
		{ times: 1 },
	);
	try {
		await other.setViewportSize({ width: 1280, height: 800 });
		await other.goto(origin);
		await page.bringToFront();
		await page.getByRole("button", { name: "Show provider link" }).press("Enter");
		expect(await held.promise).toBe(200);
		await expect(page.getByRole("button", { name: "Hide provider link" })).toBeVisible();
		await other.getByRole("button", { name: "Sign out" }).press("Enter");
		await expect(other).toHaveURL(`${origin}/sign-in`);
		await page.bringToFront();
		await expect(page).toHaveURL(`${origin}/sign-in`);
	} finally {
		release.resolve();
		await other.close();
	}
	await settled.promise;
	await expect(page.getByText(markers)).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Copy link" })).toHaveCount(0);
}

test("Jobs keeps provider links after key and Gallery removal, and local files after link expiry", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const provider = startProviderFixtures();
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		const now = Date.now();
		const password = crypto.randomUUID();
		await seed(directory, password, now);
		studio = await startStudio(directory, "0", false, provider.env);
		const { origin, port } = studio.origin;
		const outbound = await restrictToStudio(page, () => origin);
		await signInOwner(page, origin, password);
		await page.setViewportSize({ width: 320, height: 800 });
		const job = (id: string) => page.goto(`${origin}/jobs/${id}`);
		const list = page.getByRole("list", { name: "Provider links" });
		const show = list.getByRole("button", { name: "Show provider link" });
		const copy = list.getByRole("button", { name: "Copy link" });
		const reads: string[] = [];
		const media: string[] = [];
		page.on("request", (request) => {
			if (request.url() === `${origin}/jobs/result-link`) reads.push(request.method());
			if (new URL(request.url()).pathname.endsWith("/media")) media.push(request.url());
		});

		await job(kept);
		await expect(show).toBeVisible();
		const tile = page.locator(`a[href="/gallery/${kept}"]`);
		const preview = tile.locator("img");
		await preview.scrollIntoViewIfNeeded();
		await expect(preview).toHaveAttribute("src", /^blob:/);
		await expect(page.getByText("Gallery cover", { exact: true })).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			320,
		);
		await page.goto(`${origin}/gallery`);
		await tile.scrollIntoViewIfNeeded();
		await expect(tile.locator("img")).toHaveAttribute("src", /^blob:/);
		// A failed local thumbnail cannot trigger a fallback to remote media.
		await page.route(`**/gallery/${kept}/thumbnail`, (route) => route.fulfill({ status: 422 }));
		await page.reload();
		await tile.scrollIntoViewIfNeeded();
		await expect(tile).toContainText("Preview unavailable");
		await page.setViewportSize({ width: 568, height: 320 });
		await job(kept);
		await preview.scrollIntoViewIfNeeded();
		await expect(page.locator(`#job-${kept}`)).toContainText("Preview unavailable");
		await show.focus();
		await expect(show).toBeInViewport();
		await page.setViewportSize({ width: 320, height: 800 });
		expect(media).toEqual([]);
		expect(reads).toEqual([]);

		await page.goto("about:blank");
		await studio.stop();
		expect(studio.diagnostics()).not.toMatch(markers);
		studio = undefined;
		await rm(originalPath(directory, lost));
		studio = await startStudio(directory, port, false, {
			...provider.env,
			SILUET_TEST_PROVIDER_TIME: String(now + 2 * hour),
		});
		await job(kept);
		await expect(list).toContainText("Provider link expired");
		await expect(list.getByRole("button")).toHaveCount(0);
		await expect(page.locator(`#job-${kept}`)).toContainText(`task-${kept}`);
		await openSaved(page, kept);

		await job(removed);
		await openSaved(page, removed);
		const opened = [...media];
		await page.getByRole("link", { name: "Remove from Gallery" }).press("Enter");
		await page.getByRole("button", { name: "Remove from Gallery" }).press("Enter");
		await expect(page).toHaveURL(`${origin}/gallery`);
		await job(removed);
		await expect(page.locator("[data-library]")).toHaveText("Removed from Gallery");
		await expect(list).toContainText("Image · Removed");
		await expect(page.locator(`#job-${removed} img`)).toHaveCount(0);
		await expect(list).toContainText("May expire sooner");
		expect(reads).toEqual([]);
		expect(await page.content()).not.toMatch(markers);

		const clipboard = await page.evaluateHandle(() => {
			const values: string[] = [];
			Object.defineProperty(navigator, "clipboard", {
				value: {
					async writeText(text: string) {
						if (values.length) throw new DOMException("Denied", "NotAllowedError");
						values.push(text);
					},
				},
			});
			return values;
		});
		await show.press("Enter");
		await expect(list.getByText(signed(removed), { exact: true })).toBeVisible();
		await expect(list).toContainText("Anyone with this link");
		await expect(list.locator("a,img,video,iframe")).toHaveCount(0);
		expect(
			await list.evaluate((el) =>
				Array.from(el.querySelectorAll("*"))
					.flatMap((node) => Array.from(node.attributes, (a) => a.value))
					.join(""),
			),
		).not.toMatch(markers);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			320,
		);
		await page.keyboard.press("Tab");
		await expect(copy).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(list).toContainText("Link copied");
		expect(await clipboard.jsonValue()).toEqual([signed(removed)]);
		await page.keyboard.press("Enter");
		await expect(list).toContainText("Copy failed");
		expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(signed(removed));
		await list.getByRole("button", { name: "Hide provider link" }).press("Enter");
		await expect(show).toBeVisible();
		expect(await page.content()).not.toMatch(markers);
		expect(
			await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href])),
		).not.toMatch(markers);
		expect(reads).toEqual(["POST"]);

		await job(lost);
		await expect(page.locator("[data-library]")).toHaveText("File missing from Gallery");
		await expect(list).toContainText("Image · File missing");
		await expect(page.locator(`#job-${lost} img`)).toHaveCount(0);
		// Exercise the watched Copy path with this fixture's real signed link.
		// Only Wan links normally request a watch. Keep the stream open while
		// the local service answers Show and both Copy checks.
		const watched = await page.evaluateHandle(() => {
			const actual = window.fetch;
			let revision = "";
			window.fetch = Object.assign(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					if (input === "/jobs/result-link/watch") {
						window.fetch = actual;
						return new Response(new ReadableStream(), { headers: { "X-Revision": revision } });
					}
					const response = await actual(input, init);
					if (revision || input !== "/jobs/result-link") return response;
					const value = await response.json();
					revision = value.revision;
					return Response.json({ ...value, watch: true });
				},
				{ preconnect: actual.preconnect },
			);
			const values: string[] = [];
			Object.defineProperty(navigator, "clipboard", {
				value: {
					async write([item]: ClipboardItem[]) {
						const blob = await item.getType("text/plain");
						values.push(await blob.text());
					},
				},
			});
			return values;
		});
		await show.press("Enter");
		await expect(list.getByText(signed(lost), { exact: true })).toBeVisible();
		await copy.press("Enter");
		await expect(list).toContainText("Link copied");
		expect(await watched.jsonValue()).toEqual([signed(lost)]);
		// Save can withdraw the link before the next Jobs refresh.
		await page.route("**/jobs/result-link", (route) => route.fulfill({ status: 404 }), {
			times: 1,
		});
		await copy.press("Enter");
		await expect(show).toBeVisible();
		await expect(copy).toHaveCount(0);
		await expect(list).not.toContainText(markers);
		expect(await watched.jsonValue()).toEqual([signed(lost)]);
		await signOutDuringRead(page, origin);
		expect(reads).toEqual(Array(6).fill("POST"));
		expect(studio.diagnostics()).not.toMatch(markers);
		expect(media).toEqual(opened);
		expect(outbound).toEqual([]);
		expect(provider.requests).toEqual([]);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
