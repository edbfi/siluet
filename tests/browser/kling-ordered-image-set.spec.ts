import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { writeRevision } from "../../src/lib/server/db/gallery-set";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import {
	panelDelivery,
	seriesAck,
	seriesPanels,
	seriesPaths,
	seriesPrompt,
	seriesStatus,
	seriesSubmit,
	seriesTask,
} from "../../src/lib/server/providers/poyo/kling-set.fixture";
import { memberName } from "../../src/lib/server/services/gallery/image-set";
import { klingPairSave } from "../../src/lib/server/services/queue/contract";
import { seriesTypeStatement } from "../../src/lib/shared/image-studio/derived-review";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

test("Kling saves an ordered 2K PNG pair of a series and serves both originals privately after restart", async ({
	page,
}) => {
	test.setTimeout(75_000);
	const directory = await createOwnerDirectory();
	const cacheHome = await bundledPricingHome();
	const panels = await seriesPanels();
	const posts: unknown[] = [];
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit" && request.method === "POST") {
			posts.push(await request.json());
			return seriesAck();
		}
		if (path === `/poyo/status/${seriesTask}`) return seriesStatus();
		const panel = seriesPaths.indexOf(path as (typeof seriesPaths)[number]);
		if (panel !== -1)
			return request.headers.has("authorization") || request.headers.has("cookie")
				? new Response(null, { status: 403 })
				: panelDelivery(panels[panel]);
		return null;
	});
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	const env = { ...provider.env, XDG_CACHE_HOME: cacheHome };
	try {
		studio = await startStudio(directory, "0", false, env);
		const { origin, port } = studio.origin;
		await claimOwner(page, studio, crypto.randomUUID());
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		await page.goto(`${origin}/image`);
		await page.setViewportSize({ width: 360, height: 760 });
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:kling-4.0-image");
		await page.getByLabel("Operation", { exact: true }).selectOption("sequential-image-set");
		// Before any prompt the draft does not validate, and Review still names the series and its
		// one PNG statement.
		const operationFact = page
			.getByRole("term")
			.filter({ hasText: /^Operation$/ })
			.locator("xpath=following-sibling::dd[1]");
		await expect(operationFact).toHaveText("Image series");
		const draftExpected = page.locator("[data-studio-expected-type]");
		await expect(draftExpected.getByText(seriesTypeStatement, { exact: true })).toHaveCount(1);
		await expect(draftExpected).not.toContainText("JPEG");
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(seriesPrompt);
		// A new series starts at 8K 1:1 and two panels (S9); the published rate covers 2K.
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveValue("8K");
		await expect(page.getByRole("spinbutton", { name: "Images", exact: true })).toHaveValue("2");
		await page.getByLabel("Resolution", { exact: true }).selectOption("2K");
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("1:1");
		await page.getByRole("button", { name: "Review request" }).click();
		await expect(page.locator("[data-studio-images]")).toHaveText([
			"A series of 2 panels, in order. Gallery saves them as one set by position.",
			"Poyo.ai’s 2K example at 1:1 is 2048 × 2048.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 514 MiB for the set: 2 × 257 MiB. Save may retry a failed download.",
			"Poyo.ai may deliver fewer than 2 images. A refund for an image it does not deliver is not documented.",
		]);
		// One expected-type statement: PNG only, with no provider's choice and no JPEG or WebP.
		const expected = page.locator("[data-studio-expected-type]");
		await expect(expected.locator("p").first()).toHaveText(seriesTypeStatement);
		await expect(expected).not.toContainText("provider's choice");
		await expect(expected).not.toContainText("Save records");
		await expect(expected).not.toContainText("JPEG");
		await expect(expected.getByText(seriesTypeStatement, { exact: true })).toHaveCount(1);
		await expect(page.getByText("Estimated 26 Poyo.ai credits per request")).toBeVisible();
		await expect(page.getByText("Estimated $0.13 USD for both panels.")).toBeVisible();
		// The delivery note goes with a known quote only.
		await expect(page.getByText("The estimate assumes both panels are delivered.")).toBeVisible();
		// A prompt-only series sends no link, so Review states no link requirement.
		await expect(page.getByText(/Keep any image links reachable/)).toHaveCount(0);
		const queue = page.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeDisabled();
		await page.getByLabel(d4Acknowledgement("both"), { exact: true }).check();
		await queue.click();
		await viewQueuedJob(page);
		const saved = page.getByRole("link", { name: "Open saved image" });
		await expect(saved).toBeVisible({ timeout: 20_000 });
		const path = await saved.getAttribute("href");
		if (!path) throw new Error("Missing Gallery link.");
		expect(posts).toEqual([seriesSubmit]);
		expect(
			provider.requests.filter(({ method }) => method === "POST").map(({ path }) => path),
		).toEqual(["/poyo/submit"]);
		expect(
			provider.requests.filter(({ path }) => path.startsWith("/result/")).map(({ path }) => path),
		).toEqual([...seriesPaths]);
		const traffic = provider.requests.length;
		await studio.stop();
		studio = undefined;
		offline = true;
		studio = await startStudio(directory, port, false, env);
		ownerRequest(page).reset();
		await page.goto(`${origin}/gallery`);
		await expect(page.getByRole("list", { name: "Saved media" }).getByRole("listitem")).toHaveCount(
			1,
		);
		await expect(page.getByText("2 images", { exact: true })).toBeVisible();
		const media = `${origin}${path}/media`;
		// A temporary failure opening a member must leave its original exportable.
		await page.route(`${media}/1`, (route) => route.fulfill({ status: 503, body: "Try again" }), {
			times: 1,
		});
		await page.getByRole("link", { name: /Image series/ }).click();
		await expect(page.getByText(/could not be opened here/)).toBeVisible();
		// Hold the reply after the host has published the copy. Navigating panels
		// must keep the original action alive, even if its response is then lost.
		await page.route(`${media}/2`, (route) => route.fulfill({ status: 404 }), { times: 1 });
		const published = Promise.withResolvers<string>();
		const release = Promise.withResolvers<void>();
		await page.route(`${origin}${path}/export/1`, async (route) => {
			const response = await route.fetch();
			published.resolve((await response.json()).path);
			await release.promise;
			await route.abort();
		});
		await page.getByRole("button", { name: "Export on this machine" }).click();
		const destination = await published.promise;
		try {
			await page.getByRole("link", { name: "Panel 2" }).click();
			await expect(page.getByText("The saved image series file is unavailable.")).toBeVisible();
			await page.getByRole("button", { name: "Cancel export" }).click({ timeout: 3000 });
		} finally {
			release.resolve();
		}
		await expect(
			page.getByRole("status").filter({ hasText: /check the exports folder/i }),
		).toBeVisible();
		expect(await Bun.file(destination).bytes()).toEqual(new Uint8Array(panels[0]));
		expect(await readdir(join(directory, "exports"))).toHaveLength(1);
		await page.goto(`${origin}${path}`);
		const positions = page.getByRole("list", { name: "Panels in this series" });
		await expect(positions.getByRole("listitem")).toHaveText(["Panel 1", "Panel 2"]);
		// Only the selected member loads.
		await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Panel 1"]);
		await expect(page.getByRole("img", { name: "Saved panel 1" })).toHaveJSProperty(
			"naturalWidth",
			2048,
		);
		await expect(page.getByRole("img", { name: "Saved panel 2" })).toHaveCount(0);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			360,
		);
		await page.getByRole("link", { name: "Remove from Gallery" }).click();
		await expect(
			page.getByText("This deletes both panels from this device and stops saving."),
		).toBeVisible();
		await page.getByRole("link", { name: "Cancel" }).click();
		for (const [index, panel] of panels.entries()) {
			const position = index + 1;
			const member = `${media}/${position}`;
			expect((await page.request.get(member)).status()).toBe(401);
			const head = await ownerRequest(page).head(member);
			expect(head.status()).toBe(200);
			expect(head.headers()["content-length"]).toBe(String(panel.length));
			const response = await ownerRequest(page).get(`${member}?download=1`);
			expect(response.headers()["cache-control"]).toBe("private, no-store");
			expect(response.headers()["x-siluet-length"]).toBe(String(panel.length));
			expect(response.headers()["content-type"]).toBe("image/png");
			expect(response.headers()["content-disposition"]).toMatch(
				new RegExp(`panel-${position}\\.png`),
			);
			expect(await response.body()).toEqual(panel);
			await positions.getByRole("link", { name: `Panel ${position}` }).click();
			await expect(page.getByRole("img", { name: `Saved panel ${position}` })).toHaveJSProperty(
				"naturalHeight",
				2048,
			);
			const downloaded = page.waitForEvent("download");
			await page.getByRole("link", { name: `Download panel ${position}` }).click();
			const file = await downloaded;
			expect(file.suggestedFilename()).toMatch(new RegExp(`panel-${position}\\.png`));
			const savedPath = await file.path();
			expect(Buffer.from(await Bun.file(savedPath).arrayBuffer())).toEqual(panel);
		}
		expect(await (await ownerRequest(page).get(media)).body()).toEqual(panels[0]);
		expect((await ownerRequest(page).get(`${media}/3`)).status()).toBe(404);
		const file = (await readdir(directory)).find(
			(name) => name.startsWith("gallery-set-") && name.endsWith("-2"),
		);
		if (!file) throw new Error("Missing saved second panel.");
		await positions.getByRole("link", { name: "Panel 1" }).click();
		await expect(page.getByRole("img", { name: "Saved panel 1" })).toHaveJSProperty(
			"naturalWidth",
			2048,
		);
		await writeFile(join(directory, file), Buffer.alloc(panels[1].length));
		// The panel 1 preview still holds a blob, but a download lstat-checks every verified member.
		const staleDownloads: string[] = [];
		page.on("download", (download) => staleDownloads.push(download.suggestedFilename()));
		const checked = page.waitForResponse((response) => response.url() === `${media}/1?download=1`, {
			timeout: 5000,
		});
		await page.getByRole("link", { name: "Download panel 1" }).click();
		expect((await checked).status()).toBe(404);
		await expect(page.getByText("The saved image series file is unavailable.")).toBeVisible();
		await expect(page.getByRole("link", { name: /Download panel/ })).toHaveCount(0);
		expect(staleDownloads).toEqual([]);
		for (const route of [`${media}/1`, media, `${media}/2`])
			expect((await ownerRequest(page).get(route)).status()).toBe(404);
		await page.reload();
		await expect(page.getByText("The saved image series file is unavailable.")).toBeVisible();
		expect(provider.requests).toHaveLength(traffic);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(cacheHome, { recursive: true, force: true });
		await rm(directory, { recursive: true, force: true });
	}
});

test("a late member refusal leaves the next set open and downloadable", async ({ page }) => {
	const directory = await createOwnerDirectory();
	const first = crypto.randomUUID();
	const next = crypto.randomUUID();
	const release = Promise.withResolvers<void>();
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		const panels = await seriesPanels();
		const installation = await openRuntimeInstallation(directory);
		try {
			for (const job of [first, next]) {
				const attempt = crypto.randomUUID();
				const members = await Promise.all(
					[1, 2].map(async (position) => {
						const bytes = panels[position - 1];
						await writeFile(join(directory, memberName(job, attempt, position)), bytes);
						return {
							position,
							state: "saved" as const,
							writingAttempt: attempt,
							mime: "image/png" as const,
							width: 2048,
							height: 2048,
							size: bytes.length,
							digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
						};
					}),
				);
				await installation.use((db) =>
					db.transaction((tx) =>
						writeRevision(tx, job, {
							setAttempt: attempt,
							requested: klingPairSave.count,
							delivered: 2,
							profile: klingPairSave.profile,
							members,
						}),
					),
				);
			}
		} finally {
			await installation.close();
		}
		studio = await startStudio(directory);
		await claimOwner(page, studio, crypto.randomUUID());
		await page.goto(`${studio.origin.origin}/gallery/${first}`);
		const received = Promise.withResolvers<void>();
		const path = `/gallery/${first}/media/1?download=1`;
		await page.route(
			(url) => url.pathname + url.search === path,
			async (route) => {
				received.resolve();
				await release.promise;
				await route.fulfill({ status: 404 });
			},
		);
		const panel = page.getByRole("link", { name: "Download image 1" });
		// The preview can move the link between pointer down and pointer up.
		const preview = page.getByRole("img", { name: "Saved image 1" });
		await expect(preview).toHaveJSProperty("naturalWidth", 2048);
		await panel.click();
		await received.promise;
		// Follow a same-route link so SvelteKit keeps the detail page mounted.
		await page.evaluate((href) => {
			const link = document.createElement("a");
			link.href = href;
			document.body.append(link);
			link.click();
			link.remove();
		}, `/gallery/${next}`);
		await expect(
			page.getByRole("heading", { name: `Image set ${next.slice(0, 8)}` }),
		).toBeVisible();
		const reply = page.waitForResponse((response) => response.url().endsWith(path));
		release.resolve();
		await reply;
		await expect(preview).toHaveJSProperty("naturalWidth", 2048);
		const [downloaded] = await Promise.all([page.waitForEvent("download"), panel.click()]);
		expect(downloaded.suggestedFilename()).toContain(next.slice(0, 8));
	} finally {
		release.resolve();
		await studio?.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
