import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { originalName } from "../../src/lib/server/db/gallery-original";
import { openInstallation } from "../../src/lib/server/db/installation";
import { poyoLayerKey } from "../../src/lib/shared/gallery/positioned-layers";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startStudio } from "./built-studio";
import { claimOwner, signInOwner } from "./owner-session";
import { test } from "./studio-test";

const jobId = "0c2e490c-5957-408c-a33b-25209b76aa68";
const bytes = (position: number) => Buffer.from([0, position, 2, 1, 7]);

// Two complete transfers from an incomplete decomposition. No credentials or Gallery manifest.
async function seed(directory: string) {
	const db = await openInstallation(directory);
	try {
		await db.use(async (tx) => {
			const quote = '{"status":"unknown","reason":"missing-feed"}';
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,created_at,expires_at,save_hold)
				VALUES(${jobId},'binding','poyo',1,${quote},'completed',${poyoLayerKey.model},${poyoLayerKey.operation},1,2,'unsupported')`);
			for (const position of [1, 3]) {
				const data = bytes(position);
				const revision = crypto.randomUUID().replaceAll("-", "");
				const digest = createHash("sha256").update(data).digest("hex");
				await writeFile(join(directory, originalName(revision)), data, { mode: 0o600 });
				await tx.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,reason,available,candidate)
					VALUES(${jobId},${position},${revision},${crypto.randomUUID()},'image',${data.length},'0/0/0',${digest},
					${position === 1 ? "unsupported" : "damaged"},${position === 1 ? "format" : "decode"},1,0)`);
			}
		});
	} finally {
		await db.close();
	}
}

test("Jobs exports incomplete layers after restart without a key or preview and removes all local originals", async ({
	page,
	browserName,
}) => {
	const directory = await createOwnerDirectory();
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory);
		const password = crypto.randomUUID();
		await claimOwner(page, studio, password);
		await studio.stop();
		await seed(directory);
		studio = await startStudio(directory);
		const { origin } = studio.origin;
		await signInOwner(page, origin, password);
		if (browserName === "chromium")
			await page.addInitScript(() => {
				Object.assign(window, {
					async showSaveFilePicker({ suggestedName: name }: { suggestedName: string }) {
						if (document.body.dataset.cancelPicker) throw new DOMException("", "AbortError");
						const written: number[] = [];
						return {
							name,
							async createWritable() {
								return new WritableStream({
									write(chunk: Uint8Array) {
										written.push(...chunk);
									},
									close() {
										document.body.dataset.picked = JSON.stringify(written);
									},
								});
							},
						};
					},
				});
			});
		const transfers: string[] = [];
		page.on("request", (request) => {
			if (new URL(request.url()).pathname.includes("/original/")) transfers.push(request.method());
		});
		await page.setViewportSize({ width: 320, height: 800 });
		await page.goto(`${origin}/jobs?filter=saved`);
		const row = page.locator(`#job-${jobId}`);
		await expect(row).toContainText("2 originals saved");
		await expect(row.locator("img,video,a[href*='/gallery/']")).toHaveCount(0);
		await row.getByRole("link", { name: "View job" }).click();
		const files = row.getByRole("list", { name: "Original files" });
		await expect(files).toContainText("File 1 · Original saved · Preview unavailable");
		await expect(files).toContainText("File 3 · Original saved · Damaged");
		await expect(row).toContainText("may be unsafe");
		await expect(row.locator("img,video,a[href*='/original/'],a[href*='/gallery/']")).toHaveCount(
			0,
		);
		expect(transfers).toEqual([]);
		const first = files.getByRole("group", { name: /File 1/ });
		if (browserName === "chromium") {
			await first.getByRole("button", { name: "Download to chosen file" }).click();
			await expect(first).toContainText("Saved siluet-original-0c2e490c-1.bin.");
			await expect(page.locator("body")).toHaveAttribute(
				"data-picked",
				JSON.stringify([...bytes(1)]),
			);
		}
		const third = files.getByRole("group", { name: /File 3/ });
		await third.getByRole("button", { name: "Export on this machine" }).click();
		await expect(third).toContainText("Exported to");
		expect(transfers).toEqual(browserName === "chromium" ? ["GET", "POST"] : ["POST"]);
		const [name] = await readdir(join(directory, "exports"));
		expect(name).toMatch(/^siluet-original-0c2e490c-3-.*\.bin$/);
		await expect(third).toContainText(name);
		if (browserName === "chromium") {
			// The server detects a changed original after the tab already received headers.
			await page.route(
				"**/jobs/*/original/1/*",
				async (route) => {
					const revision = new URL(route.request().url()).pathname.split("/").pop();
					if (!revision) throw new Error("Missing revision.");
					await writeFile(join(directory, originalName(revision)), Buffer.alloc(bytes(1).length));
					expect((await route.fetch()).status()).toBe(404);
					await route.fulfill({
						contentType: "application/octet-stream",
						headers: { "X-Siluet-Length": String(bytes(1).length) },
						body: bytes(1).subarray(0, 1),
					});
				},
				{ times: 1 },
			);
			await first.getByRole("button", { name: "Download to chosen file" }).click();
			await expect(first).toContainText("File 1 · File unavailable");
			await expect(first).toContainText(
				"Save interrupted. Check the chosen file. It may be empty.",
			);
			await expect(first.getByRole("button")).toHaveCount(0);
			// A replacement can win before the refresh after a second interrupted read.
			let previous = "";
			const replacement = crypto.randomUUID().replaceAll("-", "");
			await page.route(
				"**/jobs/*/original/3/*",
				async (route) => {
					previous = route.request().url().split("/").at(-1) ?? "";
					await route.fulfill({
						contentType: "application/octet-stream",
						headers: { "X-Siluet-Length": String(bytes(3).length) },
						body: bytes(3).subarray(0, 1),
					});
				},
				{ times: 1 },
			);
			await page.route(
				"**/jobs/*/__data.json*",
				async (route) => {
					const response = await route.fetch();
					const body = (await response.text())
						.replace(previous, replacement)
						.replace("Original saved · Damaged · Decoding failed", "Original saved · Verified");
					await route.fulfill({ response, body });
				},
				{ times: 1 },
			);
			await third.getByRole("button", { name: "Download to chosen file" }).click();
			await expect(third).toContainText("File 3 · Original saved · Verified");
			await expect(third).toContainText("Check the chosen file. It may be empty.");
			await expect(third).not.toContainText("Save interrupted.");
			await page.evaluate(() => {
				document.body.dataset.cancelPicker = "yes";
			});
			await third.getByRole("button", { name: "Download to chosen file" }).click();
			await expect(third).toContainText("Cancelled. Check the chosen file. It may be empty.");
		}
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			320,
		);
		await row.getByText("Remove all originals", { exact: true }).click();
		// Make one unlink fail after the removal intent has committed.
		const original = (await readdir(directory)).find((name) => name.startsWith("original-"));
		if (!original) throw new Error("Missing original.");
		const path = join(directory, original);
		if (browserName === "chromium") {
			await rename(path, `${path}.held`);
			await mkdir(path);
		}
		await row.getByRole("button", { name: "Remove all files for this job" }).click();
		if (browserName === "chromium") {
			const retry = row.getByRole("button", { name: "Retry removal" });
			await expect(retry).toBeVisible();
			await expect(files).toHaveCount(0);
			await page.goto(`${origin}/jobs?filter=attention`);
			await row.getByRole("link", { name: "View job" }).click();
			await expect(row).toContainText("File removal incomplete");
			await rmdir(path);
			await rename(`${path}.held`, path);
			await retry.click();
			await expect(retry).toHaveCount(0);
		}
		await expect(row).toContainText("Removed all originals");
		await expect(files).toHaveCount(0);
		expect((await readdir(directory)).filter((name) => name.startsWith("original-"))).toEqual([]);
		expect(await readFile(join(directory, "exports", name))).toEqual(bytes(3));
	} finally {
		await studio?.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
