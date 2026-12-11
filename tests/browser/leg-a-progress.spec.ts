import { once } from "node:events";
import { rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { expect, type Locator } from "@playwright/test";
import sharp from "sharp";
import { maxLocalImageBytes } from "../../src/lib/shared/media-staging/limits";
import { markedFile } from "../fixtures/local-image";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startStudio } from "./built-studio";
import { withEditStudio } from "./edit-studio-fixture";
import { claimOwner } from "./owner-session";
import { test } from "./studio-test";

const stagingPath = /^\/image\/files\/[^/]+$/;

// Record the actual polite-region mutations, including a phase that only lasts one update.
function observeStatus(status: Locator) {
	return status.evaluateHandle((element) => {
		const text = () => element.textContent?.trim() ?? "";
		const phases = [text()];
		new MutationObserver(() => phases.push(text())).observe(element, {
			characterData: true,
			childList: true,
			subtree: true,
		});
		return phases;
	});
}

async function imageStatus(file: Locator) {
	const describedBy = await file.getAttribute("aria-describedby");
	const statusId = describedBy?.split(" ").find((id) => id.endsWith("-status"));
	expect(statusId).toBeDefined();
	return file.page().locator(`[id="${statusId}"]`);
}

// A plain HTTP loopback proxy preserves the browser's real File upload events. Read the body
// slowly enough for backpressure, then hold the reply so the cleaning indicator is observable.
async function throttleStaging(origin: URL) {
	const receipt = Promise.withResolvers<void>();
	const received = Promise.withResolvers<{
		bytes: number;
		length: string | undefined;
		bearer: boolean;
	}>();
	const server = createServer((incoming, outgoing) => {
		const url = new URL(incoming.url ?? "", origin);
		if (url.origin !== origin.origin) {
			outgoing.writeHead(403).end();
			return;
		}
		const stage = incoming.method === "POST" && stagingPath.test(url.pathname);
		const upstream = request(
			origin.origin + url.pathname + url.search,
			{
				method: incoming.method,
				headers: { ...incoming.headers, host: origin.host },
			},
			async (response) => {
				if (stage) await receipt.promise;
				outgoing.writeHead(response.statusCode ?? 502, response.headers);
				response.pipe(outgoing);
			},
		);
		upstream.on("error", () => outgoing.destroy());
		outgoing.on("close", () => upstream.destroy());
		if (!stage) {
			incoming.pipe(upstream);
			return;
		}
		void (async () => {
			let bytes = 0;
			for await (const chunk of incoming) {
				bytes += chunk.length;
				if (!upstream.write(chunk)) await once(upstream, "drain");
				await Bun.sleep((chunk.length / (4 * 1024 * 1024)) * 1000);
			}
			upstream.end();
			received.resolve({
				bytes,
				length: incoming.headers["content-length"],
				bearer: incoming.headers.authorization?.startsWith("Bearer ") ?? false,
			});
		})().catch((error) => upstream.destroy(error));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing test proxy address.");
	return {
		url: `http://127.0.0.1:${address.port}`,
		received: received.promise,
		release: () => receipt.resolve(),
		async close() {
			receipt.resolve();
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

// A qualified PNG exactly at the local image limit, padded with a removable text chunk.
async function limitPng(path: string) {
	const image = await sharp({
		create: { width: 2048, height: 2720, channels: 3, background: "#406080" },
	})
		.png({ compressionLevel: 0 })
		.toBuffer();
	const text = Buffer.alloc(maxLocalImageBytes - image.length, 0x61);
	text.writeUInt32BE(text.length - 12);
	text.write("tEXtComment\0", 4, "ascii");
	text.writeUInt32BE(crc32(text.subarray(4, -4)), text.length - 4);
	await writeFile(path, Buffer.concat([image.subarray(0, 33), text, image.subarray(33)]));
}

test("a throttled attachment shows rising bytes, cleaning and a ready copy in order", async ({
	browser,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		studio = await startStudio(directory);
		const proxy = await throttleStaging(studio.origin);
		try {
			const context = await browser.newContext({
				proxy: { server: proxy.url },
				reducedMotion: "reduce",
			});
			try {
				const page = await context.newPage();
				const path = join(directory, "at-limit.png");
				await limitPng(path);
				await expect.poll(studio.token).not.toBe("");
				await claimOwner(page, studio, crypto.randomUUID());
				await page.goto(new URL("/image", studio.origin).href);
				await page.getByLabel("Operation", { exact: true }).selectOption("edit");
				const file = page.getByLabel("Reference image 1", { exact: true });
				await file.setInputFiles(path);
				await expect(file).toHaveAccessibleDescription(/Sending to Siluet/);
				const bytes = page.getByRole("progressbar", {
					name: "Sending to Siluet · Reference image 1",
				});
				await expect(bytes).toHaveAttribute("aria-valuemax", String(maxLocalImageBytes));
				const first = Number(await bytes.getAttribute("aria-valuenow"));
				expect(first).toBeLessThan(maxLocalImageBytes);
				await expect
					.poll(async () => Number(await bytes.getAttribute("aria-valuenow", { timeout: 500 })))
					.toBeGreaterThan(first);
				await expect(file).toHaveAccessibleDescription(/Cleaning and verifying…/, {
					timeout: 15_000,
				});
				const cleaning = page.getByRole("progressbar", {
					name: "Cleaning and verifying… · Reference image 1",
				});
				await expect(cleaning).toBeVisible();
				await expect(cleaning).not.toHaveAttribute("aria-valuenow");
				await expect(cleaning.locator('[data-part="range"]')).toHaveCSS("animation-name", "none");
				await page.emulateMedia({ reducedMotion: "no-preference" });
				await expect(cleaning.locator('[data-part="range"]')).toHaveCSS(
					"animation-name",
					"localCopyCleaning",
				);
				await expect(bytes).toHaveCount(0);
				expect(await proxy.received).toEqual({
					bytes: maxLocalImageBytes,
					length: String(maxLocalImageBytes),
					bearer: true,
				});
				const phases = await observeStatus(await imageStatus(file));
				proxy.release();
				await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
				await expect(cleaning).toHaveCount(0);
				expect(await phases.jsonValue()).toEqual([
					"Cleaning and verifying…",
					"Cleaned copy ready.",
				]);
			} finally {
				await context.close();
			}
		} finally {
			await proxy.close();
		}
	} finally {
		await studio?.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

for (const { operation, label, group, statusSelector } of [
	{
		operation: "Animate a still",
		label: "Starting frame",
		group: "Starting frame",
		statusSelector: '[id$="-status"]',
	},
	{
		operation: "Guide with reference images",
		label: "Reference image 1",
		group: "Reference images",
		statusSelector: '[id$="-help"]',
	},
]) {
	test(`Video Studio keeps cleaning visible through the staging reply for ${label}`, async ({
		browser,
	}) => {
		const directory = await createOwnerDirectory();
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		try {
			studio = await startStudio(directory);
			const proxy = await throttleStaging(studio.origin);
			try {
				const context = await browser.newContext({ proxy: { server: proxy.url } });
				try {
					const page = await context.newPage();
					await claimOwner(page, studio, crypto.randomUUID());
					await page.goto(new URL("/video?model=h3-max", studio.origin).href);
					await page.getByRole("radio", { name: operation }).check();
					await page
						.getByLabel(`${label} file`, { exact: true })
						.setInputFiles(await markedFile("png"));
					const cleaning = page.getByRole("progressbar", {
						name: `Cleaning and verifying… · ${label}`,
					});
					await expect(cleaning).toBeVisible();
					const status = page
						.getByRole("group", { name: group, exact: true })
						.locator(statusSelector);
					const phases = await observeStatus(status);
					proxy.release();
					await expect(status).toHaveText("Cleaned copy ready.");
					await expect(cleaning).toHaveCount(0);
					expect(await phases.jsonValue()).toEqual([
						"Cleaning and verifying…",
						"Cleaned copy ready.",
					]);
				} finally {
					await context.close();
				}
			} finally {
				await proxy.close();
			}
		} finally {
			await studio?.stop();
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("busy waits and a bearer refusal resends the file in the same staging draft", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		await page.goto(`${origin}/image`);
		await page.getByLabel("Operation", { exact: true }).selectOption("edit");
		const file = page.getByLabel("Reference image 1", { exact: true });
		const staged = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const resumeStarted = Promise.withResolvers<void>();
		const resumeAllowed = Promise.withResolvers<void>();
		await page.route("**/owner/resume", async (route) => {
			resumeStarted.resolve();
			await resumeAllowed.promise;
			await route.continue();
		});
		const sent: { url: string; size: number }[] = [];
		await page.route("**/image/files/*", async (route) => {
			const request = route.request();
			if (request.method() !== "POST") return route.fallback();
			sent.push({ url: request.url(), size: request.postDataBuffer()?.length ?? 0 });
			if (sent.length <= 3) return route.fulfill({ status: 422, json: { code: "busy" } });
			if (sent.length === 4)
				return route.fulfill({
					status: 401,
					headers: { "www-authenticate": 'Bearer error="invalid_token"' },
					json: {},
				});
			if (sent.length === 5) {
				staged.resolve();
				await release.promise;
			}
			return route.fallback();
		});
		const source = await markedFile("png");
		const second = page.getByLabel("Reference image 2", { exact: true });
		try {
			await file.setInputFiles(source);
			await expect(file).toHaveAccessibleDescription(/Waiting for Siluet/);
			const phases = await observeStatus(await imageStatus(file));
			await resumeStarted.promise;
			await expect(file).toHaveAccessibleDescription(/Waiting · file 1 of 1/);
			await expect(page.getByRole("progressbar")).toHaveCount(0);
			expect(await phases.jsonValue()).toEqual(["Waiting for Siluet", "Waiting · file 1 of 1"]);
			resumeAllowed.resolve();
			await staged.promise;
			await expect(file).toHaveAccessibleDescription(/Sending again/);
			await second.setInputFiles(await markedFile("jpeg"));
			await expect(second).toHaveAccessibleDescription(/Waiting · file 2 of 2/);
			expect(sent).toEqual(Array(5).fill({ url: sent[0].url, size: source.buffer.length }));
		} finally {
			resumeAllowed.resolve();
			release.resolve();
		}
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./);
		await expect(second).toHaveAccessibleDescription(/Cleaned copy ready\./);
		expect(sent).toHaveLength(6);
		expect(sent[5].url).not.toBe(sent[0].url);
		expect(fixtures.uploads).toHaveLength(0);
	});
});
