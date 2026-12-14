import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import { positionedContract } from "../../src/lib/server/services/queue/positioned-contract";
import { poyoLayerKey } from "../../src/lib/shared/gallery/positioned-layers";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import {
	layerNameSentinel,
	layerTextSentinel,
	linkSentinel,
	positionedFixtures,
	positionedImages,
	taskId,
} from "../fixtures/positioned-layers";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { removeFixtureKey, restrictToStudio } from "./gallery-capture-session";
import { claimOwner, ownerRequest, signInOwner } from "./owner-session";
import { test } from "./studio-test";

const build = process.env.SILUET_CAPTURE_FIXTURE_BUILD;
test.skip(!build, "Run prepare-capture-fixture-build.ts for the offline capture trial.");

// Resume a completed task with its original policy and an outstanding Save.
// New submissions stay held. The built worker must recover the delivery itself.
async function interruptedSave(directory: string) {
	const db = await openRuntimeInstallation(directory);
	try {
		const id = crypto.randomUUID();
		const now = Date.now();
		// The completed task is already past its initial five-second status cooldown.
		const created = now - 10_000;
		await providerStore(db).save("poyo", providerFixtureKeys.poyo, now, true, 0);
		const contract = JSON.stringify(positionedContract(3, "image/png", true));
		const quote = '{"status":"unknown","reason":"missing-feed"}';
		await db.use((tx) =>
			tx.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,operation,created_at,save_due,contract,task_id,expires_at)
				VALUES(${id},${id},'poyo',1,${quote},'completed',${poyoLayerKey.model},${poyoLayerKey.operation},
				${created},${now},${contract},${taskId},${now + 3_600_000})`),
		);
		return id;
	} finally {
		await db.close();
	}
}

for (const complete of [false, true]) {
	test(
		complete
			? "a complete layer capture reopens as one ordered composition without a key"
			: "an unsupported middle layer keeps all three files in Jobs only after a keyless restart",
		async ({ page }) => {
			test.setTimeout(45_000);
			const directory = await createOwnerDirectory();
			const password = crypto.randomUUID();
			const bytes = await positionedImages();
			// Status lists position 2 last. Its refusal must not lose position 3.
			if (!complete)
				bytes[1] = await sharp({
					create: { width: 16_385, height: 1, channels: 4, background: "#00000080" },
				})
					.png()
					.toBuffer();
			const provider = positionedFixtures(bytes, 3);
			const start = () => startStudio(directory, "0", false, provider.env, build);
			let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
			try {
				const id = await interruptedSave(directory);
				studio = await start();
				let { origin } = studio.origin;
				const reads: string[] = [];
				const outbound = await restrictToStudio(page, () => origin);
				page.on("request", (request) => {
					const path = new URL(request.url()).pathname;
					if (
						request.method() === "GET" &&
						(path.includes("/original/") || path.startsWith(`/gallery/${id}`))
					)
						reads.push(path);
				});
				await claimOwner(page, studio, password);
				await page.goto(`${origin}/jobs/${id}`);
				const row = page.locator(`#job-${id}`);
				const files = row.getByRole("list", { name: "Original files" });
				const labels = [
					"File 1 · Original saved · Verified",
					"File 2 · Original saved · Preview unavailable · Unsupported dimensions",
					"File 3 · Original saved · Verified",
				];
				if (complete)
					await expect(row.getByRole("link", { name: "Open saved image" })).toBeVisible({
						timeout: 15_000,
					});
				else await expect(files.locator("legend")).toHaveText(labels, { timeout: 15_000 });
				expect(provider.requests.filter((r) => r.path.startsWith("/poyo/status/"))).toHaveLength(1);
				expect(
					provider.requests
						.filter((r) => r.path.startsWith("/result/"))
						.map((r) => [r.path, r.key]),
				).toEqual([0, 1, 2].map((position) => [`/result/positioned/${position}.png`, null]));
				await removeFixtureKey(page, origin);
				await studio.stop();
				for (const marker of [
					linkSentinel,
					providerFixtureKeys.poyo,
					layerNameSentinel,
					layerTextSentinel,
				])
					expect(studio.diagnostics()).not.toContain(marker);
				const before = provider.requests.length;
				studio = await start();
				origin = studio.origin.origin;
				await signInOwner(page, origin, password);
				await page.goto(`${origin}/gallery`);
				const item = `${origin}/gallery/${id}`;
				if (complete) {
					await expect(page.getByRole("link", { name: /Image decomposition/ })).toHaveCount(1);
					await page.getByRole("link", { name: /Image decomposition/ }).click();
					const list = page.getByRole("list", { name: "Layers in stack order" });
					await expect(list.getByRole("link")).toHaveText([
						"Base image",
						"Layer 1",
						layerNameSentinel,
					]);
					await list.getByRole("link", { name: layerNameSentinel }).click();
					await page.getByText("Recognized text", { exact: true }).click();
					await expect(page.getByText(layerTextSentinel, { exact: true })).toBeVisible();
					for (const [index, expected] of bytes.entries()) {
						const response = await ownerRequest(page).get(`${item}/media/${index + 1}`);
						expect(response.status()).toBe(200);
						expect(await response.body()).toEqual(expected);
					}
					await page.getByRole("link", { name: "Remove from Gallery" }).click();
					await page.getByRole("button", { name: "Remove from Gallery" }).click();
					await expect(page.getByText(/No saved media yet/)).toBeVisible();
				} else {
					await expect(page.getByText(/No saved media yet/)).toBeVisible();
					await page.goto(`${origin}/jobs/${id}`);
					await expect(files.locator("legend")).toHaveText(labels);
					await expect(row).toContainText("Individual files only");
					await expect(row).toContainText("may be unsafe");
					await expect(
						row.locator("img,video,a[href*='/original/'],a[href*='/gallery/']"),
					).toHaveCount(0);
					const document = await page.content();
					for (const marker of [layerNameSentinel, layerTextSentinel, linkSentinel])
						expect(document).not.toContain(marker);
					for (const position of [1, 2, 3]) {
						expect((await ownerRequest(page).get(`${item}/media/${position}`)).status()).toBe(404);
						const group = files.getByRole("group", { name: new RegExp(`^File ${position} `) });
						await group.getByRole("button", { name: "Export on this machine" }).click();
						await expect(group).toContainText("Exported to");
					}
					expect(reads).toEqual([]);
					await row.getByText("Remove all originals", { exact: true }).click();
					await row.getByRole("button", { name: "Remove all files for this job" }).click();
					await expect(row).toContainText("Removed all originals");
					await expect(files).toHaveCount(0);
					const copies = join(directory, "exports");
					const names = (await readdir(copies)).sort();
					expect(names).toHaveLength(3);
					for (const [index, name] of names.entries()) {
						expect(name).toMatch(
							new RegExp(`^siluet-original-${id.slice(0, 8)}-${index + 1}-[a-f0-9-]{36}\\.bin$`),
						);
						expect(await readFile(join(copies, name))).toEqual(bytes[index]);
					}
				}
				expect(
					(await readdir(directory)).filter((name) =>
						/^(original-|gallery-layer-|capture-)/.test(name),
					),
				).toEqual([]);
				await page.goto("about:blank");
				await studio.stop();
				for (const marker of [
					linkSentinel,
					providerFixtureKeys.poyo,
					layerNameSentinel,
					layerTextSentinel,
				])
					expect(studio.diagnostics()).not.toContain(marker);
				studio = undefined;
				expect(provider.requests).toHaveLength(before);
				expect(provider.submissions).toEqual([]);
				expect(provider.requests.some((r) => r.path === "/unexpected")).toBe(false);
				expect(outbound).toEqual([]);
			} finally {
				await studio?.stop();
				await provider.stop();
				await rm(directory, { force: true, recursive: true });
			}
		},
	);
}
