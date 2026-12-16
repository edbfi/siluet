import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import sharp from "sharp";
import {
	klingImagesAck,
	klingImagesFiles,
	klingImagesPaths,
	klingImagesPngs,
	klingImagesPrompt,
	klingImagesRows,
	klingImagesStatus,
	klingImagesTask,
} from "../../src/lib/server/providers/poyo/kling-images.fixture";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { removeFixtureKey, restrictToStudio } from "./gallery-capture-session";
import { claimOwner, connectProvider, ownerRequest, signInOwner } from "./owner-session";
import { test } from "./studio-test";

const build = process.env.SILUET_CAPTURE_FIXTURE_BUILD;
test.skip(!build, "Run prepare-capture-fixture-build.ts for the offline capture trial.");

const text = klingImagesRows[0];
async function queue(page: Page, origin: string, n: number) {
	const { model, operation } = text.key;
	const input = {
		draft: {
			model,
			operation,
			prompt: klingImagesPrompt,
			options: { resolution: "8K", size: "1:1", n },
		},
		operationKey: text.key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	const post = async (path: string, data: unknown) => {
		const response = await ownerRequest(page).post(`${origin}/image/${path}`, {
			data,
			headers: { origin },
		});
		expect(response.status(), path).toBe(200);
		return response.json();
	};
	const review = await post("review", input);
	expect(review.deliveryNotice).toContain(`${n} independent 8K square PNGs`);
	expect(review.deliveryNotice).toContain(`${n * 512} MiB for all originals`);
	expect(review.deliveryNotice).toContain("512 MiB for each local export");
	expect(review.wording.gallery).toContain("verified images");
	const { jobId } = await post("queue", {
		...input,
		token: review.token,
		acceptUnknown: review.requiresConsent,
		acknowledgeD4: true,
	});
	expect(jobId).toMatch(/^[a-f0-9-]{36}$/);
	return String(jobId);
}

// Keep only the compressed PNGs. Generating and inspecting the images one at a
// time avoids allocating multiple 8192² pixel buffers in the fixture.
async function squarePngs() {
	const files: Buffer[] = [];
	for (const background of ["#b87333", "#5d8aa8", "#3b3355"]) {
		const bytes = await sharp({ create: { width: 8192, height: 8192, channels: 3, background } })
			.png()
			.toBuffer();
		expect(await sharp(bytes).metadata()).toMatchObject({
			width: 8192,
			height: 8192,
			format: "png",
		});
		files.push(bytes);
	}
	return files;
}

// Complete sets expose each original from Gallery. Export the selected member
// without asking the browser to decode all the 8K images at once.
async function exportSet(page: Page, origin: string, id: string, bodies: Buffer[], folder: string) {
	for (const [i, body] of bodies.entries()) {
		const position = i + 1;
		await page.goto(`${origin}/gallery/${id}?position=${position}`);
		// Each full navigation remounts the shell. Activate the export by keyboard
		// once the page is interactive, independent of preview layout changes.
		await expect(
			page.getByRole("button", { name: "Menu", exact: true, includeHidden: true }),
		).toBeEnabled();
		const exported = page.waitForResponse(
			(r) =>
				new URL(r.url()).pathname === `/gallery/${id}/export/${position}` &&
				r.request().method() === "POST",
		);
		await page.getByRole("button", { name: "Export on this machine" }).press("Enter");
		const result = await exported;
		expect(result.status()).toBe(200);
		const { path } = await result.json();
		expect(path.startsWith(join(folder, `siluet-image-${id.slice(0, 8)}-${position}-`))).toBe(true);
		await expect(page.getByText(`Exported to ${path}`, { exact: true })).toBeVisible();
		expect((await readFile(path)).equals(body)).toBe(true);
	}
}

test("ordinary sets preserve every original through a missing-position retry and export offline with or without previews", async ({
	page,
}) => {
	test.setTimeout(150000);
	const square = await squarePngs();
	const directory = await createOwnerDirectory();
	const password = crypto.randomUUID();
	const pngs = await klingImagesPngs();
	const gif = (i: number) => sharp(pngs[i]).gif().toBuffer();
	// Different bytes at every position make a sorted or shifted export fail.
	const mixed = [await gif(0), square[1], square[2]];
	const unsupported = [await gif(2), await gif(3)];
	const batches = [mixed, unsupported, square.slice(0, 2), square];
	const tasks = batches.map((_, i) => (i === 0 ? klingImagesTask : `${klingImagesTask}-${i}`));
	const posts: unknown[] = [];
	let retry = false;
	let offline = false;
	const provider = startProviderFixtures(async (request, path) => {
		if (offline) return new Response(null, { status: 503 });
		if (path === "/poyo/submit" && request.method === "POST") {
			posts.push(await request.json());
			return posts.length === 1
				? klingImagesAck()
				: Response.json({ code: 200, data: { task_id: tasks[posts.length - 1] } });
		}
		const task = tasks.findIndex((id) => path === `/poyo/status/${id}`);
		if (task >= 0) {
			const files = klingImagesFiles.slice(0, batches[task].length);
			if (task === 0 && !retry)
				files[2] = { ...files[2], file_url: "http://93.184.216.34/insecure" };
			return klingImagesStatus("finished", files, tasks[task], files.length * 32);
		}
		const index = klingImagesPaths.indexOf(path as (typeof klingImagesPaths)[number]);
		if (index === -1) return null;
		if (request.headers.has("authorization") || request.headers.has("cookie"))
			return new Response(null, { status: 403 });
		const bytes = batches[posts.length - 1][index];
		return new Response(new Uint8Array(bytes), {
			headers: { "content-type": bytes[0] === 0x47 ? "image/gif" : "image/png" },
		});
	});
	const transfers = () =>
		provider.requests.filter((r) => r.path.startsWith("/result/")).map((r) => r.path);
	const start = () => startStudio(directory, "0", false, provider.env, build);
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	const requests: string[] = [];
	try {
		studio = await start();
		let { origin } = studio.origin;
		const outbound = await restrictToStudio(page, () => origin);
		page.on("request", (request) => {
			const path = new URL(request.url()).pathname;
			if (path.includes("/original/")) requests.push(`${request.method()} ${path}`);
		});
		await claimOwner(page, studio, password);
		await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
		const partial = await queue(page, origin, 3);
		await page.goto(`${origin}/jobs/${partial}`);
		const row = page.locator(`#job-${partial}`);
		const missing = row.getByRole("button", { name: "Retry missing positions" });
		await expect(missing).toBeVisible({ timeout: 40000 });
		await expect(
			row.getByRole("list", { name: "Images by position" }).getByRole("listitem"),
		).toHaveText([
			"Image 1: Original saved · Preview unavailable · Unsupported file format",
			"Image 2: Original saved · Verified",
			/^Image 3:\s+unavailable/,
		]);
		expect(transfers()).toEqual(klingImagesPaths.slice(0, 2));
		retry = true;
		await missing.click();
		await expect(row).toContainText("Requested 3 · delivered 3 · in Gallery 2", { timeout: 40000 });
		await expect(missing).toHaveCount(0);
		expect(transfers()).toEqual(klingImagesPaths.slice(0, 3));
		const none = await queue(page, origin, 2);
		await page.goto(`${origin}/jobs/${none}`);
		const other = page.locator(`#job-${none}`);
		await expect(other).toContainText("Requested 2 · delivered 2 · in Gallery 0", {
			timeout: 20000,
		});
		await expect(other.getByRole("button", { name: /Retry/ })).toHaveCount(0);
		const complete = new Map<string, Buffer[]>();
		for (const bodies of batches.slice(2)) {
			const n = bodies.length;
			const id = await queue(page, origin, n);
			await page.goto(`${origin}/jobs/${id}`);
			await expect(page.locator(`#job-${id}`)).toContainText(
				`Requested ${n} · delivered ${n} · saved ${n}`,
				{ timeout: 50000 },
			);
			complete.set(id, bodies);
		}
		expect(posts).toEqual(batches.map((files) => text.body(files.length)));
		expect(transfers()).toEqual(
			batches.flatMap((files) => klingImagesPaths.slice(0, files.length)),
		);
		expect(provider.requests.some((r) => r.path === "/unexpected")).toBe(false);
		await removeFixtureKey(page, origin);
		await studio.stop();
		expect(studio.diagnostics()).not.toMatch(
			/private-kling-images-fixture|fixture-poyo-main-secret/,
		);
		studio = undefined;
		offline = true;
		const calls = provider.requests.length;
		studio = await start();
		origin = studio.origin.origin;
		await signInOwner(page, origin, password);
		const exports = join(directory, "exports");
		for (const [id, bodies] of complete) {
			await exportSet(page, origin, id, bodies, exports);
			await page.getByRole("link", { name: "Remove from Gallery" }).click();
			await page.getByRole("button", { name: "Remove from Gallery" }).click();
			await expect(page).toHaveURL(`${origin}/gallery`);
		}
		for (const [id, bodies] of [
			[partial, mixed],
			[none, unsupported],
		] as const) {
			if (id === partial) {
				await page.goto(`${origin}/gallery/${id}`);
				const positions = page.getByRole("list", { name: "Images in this set" });
				await expect(positions).toContainText(
					"Image 1 · Original saved · Preview unavailable · Unsupported file format",
				);
				await expect(positions.getByRole("link")).toHaveCount(2);
				await page.getByRole("link", { name: "Manage originals in Jobs" }).click();
				await expect(page).toHaveURL(`${origin}/jobs/${id}`);
			} else await page.goto(`${origin}/jobs/${id}`);
			const item = page.locator(`#job-${id}`);
			const files = item.getByRole("list", { name: "Original files" });
			await expect(files.locator("legend")).toHaveText(
				bodies.map(
					(_, i) =>
						`File ${i + 1} · Original saved · ${id === partial && i > 0 ? "Verified" : "Preview unavailable · Unsupported file format"}`,
				),
			);
			await expect(item).toContainText("may be unsafe");
			await expect(item.getByRole("button", { name: /Retry|Download again/ })).toHaveCount(0);
			await expect(item.getByRole("link", { name: "Open saved images" })).toHaveCount(
				id === partial ? 1 : 0,
			);
			await expect(files.locator("img,video,a")).toHaveCount(0);
			const startIndex = requests.length;
			for (const [i, body] of bodies.entries()) {
				const position = i + 1;
				const preview = await ownerRequest(page).get(`${origin}/gallery/${id}/media/${position}`);
				if (id === partial && i > 0) expect((await preview.body()).equals(body)).toBe(true);
				else expect(preview.status()).toBe(404);
				const file = files.getByRole("group", { name: new RegExp(`^File ${position} ·`) });
				await file.getByRole("button", { name: "Export on this machine" }).click();
				await expect(file).toContainText("Exported to");
				const names = (await readdir(exports)).filter((name) =>
					name.startsWith(`siluet-original-${id.slice(0, 8)}-${position}-`),
				);
				expect(names).toHaveLength(1);
				await expect(file).toContainText(names[0]);
				expect((await readFile(join(exports, names[0]))).equals(body)).toBe(true);
				expect(requests.at(-1)).toMatch(
					new RegExp(`^POST /jobs/${id}/original/${position}/[a-f0-9]{32}$`),
				);
			}
			// Position one is unverified in both sets. Its only browser response is a download.
			const url = origin + requests[startIndex].slice("POST ".length);
			const attachment = await ownerRequest(page).get(url);
			expect(attachment.headers()["content-type"]).toBe("application/octet-stream");
			expect(attachment.headers()["content-disposition"]).toMatch(/^attachment; .*\.bin"$/);
			expect(await attachment.body()).toEqual(bodies[0]);
			if (id === partial) {
				await item.getByRole("link", { name: "Open saved images" }).click();
				await page.getByRole("link", { name: "Remove from Gallery" }).click();
				await expect(
					page.getByText(
						"This deletes every original and preview for this job from this device and stops saving. You can still find the job and any provider links in Jobs.",
					),
				).toBeVisible();
				await page.getByRole("button", { name: "Remove from Gallery" }).click();
				await expect(page).toHaveURL(`${origin}/gallery`);
			} else {
				await item.getByText("Remove all originals", { exact: true }).click();
				await item.getByRole("button", { name: "Remove all files for this job" }).click();
				await expect(item).toContainText("Removed all originals");
				await expect(files).toHaveCount(0);
			}
			expect((await ownerRequest(page).get(url)).status()).toBe(404);
		}
		expect(requests).toHaveLength(5);
		expect(
			(await readdir(directory)).filter((name) => /^(gallery-set-|original-|capture-)/.test(name)),
		).toEqual([]);
		expect(await readdir(exports)).toHaveLength(10);
		expect(provider.requests).toHaveLength(calls);
		expect(outbound).toEqual([]);
	} finally {
		await studio?.stop();
		await provider.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
