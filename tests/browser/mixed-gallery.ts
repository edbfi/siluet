import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import type { GalleryFixture } from "../fixtures/gallery-bounds";
import { signedInPage } from "./owner-session";
import {
	framesShown,
	loadSavedVideo,
	playsH264,
	startPlayback,
	watchNote,
} from "./saved-video-playback";

export async function fileIdentity(path: string) {
	const hash = createHash("sha256");
	let size = 0;
	for await (const chunk of Bun.file(path).stream()) {
		hash.update(chunk);
		size += chunk.length;
	}
	return { sha256: hash.digest("hex"), size };
}

export async function exportImage(page: Page, dir: string, jobId: string) {
	const response = page.waitForResponse(
		(r) => new URL(r.url()).pathname === `/gallery/${jobId}/export`,
	);
	await page.getByRole("button", { name: "Export on this machine" }).click();
	const result = await response;
	expect(result.status()).toBe(200);
	const { path } = await result.json();
	expect(path.startsWith(`${dir}/exports/siluet-image-${jobId.slice(0, 8)}-`)).toBe(true);
	await expect(page.getByText(`Exported to ${path}`, { exact: true })).toBeVisible();
	return fileIdentity(path);
}

/** Pause a real 257 MiB response after the first chunk, through the WebP encode and decode. */
async function mixedRead(page: Page, id: string, dir: string, releaseSave: () => void) {
	const session = await signedInPage(page, "resume", "/owner/resume", {}, "key");
	expect(session.status).toBe(200);
	const paused = await page.evaluateHandle(
		async ({ id, bearer }) => {
			const headers = { authorization: `Bearer ${bearer}` };
			const original = await fetch(`/gallery/${id}/media`, { headers });
			if (!original.ok || !original.body) throw new Error("Missing original");
			// WebKit can coalesce the entire file into a single default read. Bound
			// the bytes consumed by the page before preview, regardless of buffering.
			const initial = original.body.getReader({ mode: "byob" });
			const first = await initial.read(new Uint8Array(64 * 1024));
			initial.releaseLock();
			const reader = original.body.getReader();
			if (first.done) throw new Error("Empty original");
			const preview = await fetch(`/gallery/${id}/thumbnail`, { headers });
			const tile = await preview.blob();
			const bitmap = await createImageBitmap(tile);
			const dimensions = [bitmap.width, bitmap.height];
			bitmap.close();
			const started = performance.now();
			const exporting = fetch(`/gallery/${id}/export`, { method: "POST", headers }).then(
				async (copy) => {
					if (!copy.ok) throw new Error("Missing export");
					const { path } = await copy.json();
					return { path, exportMs: Math.round(performance.now() - started) };
				},
			);
			return {
				reader,
				exporting,
				first: first.value,
				tileBytes: tile.size,
				type: tile.type,
				dimensions,
			};
		},
		{ id, bearer: session.body.bearer },
	);
	// Release Save only after the export has actually started copying the original.
	const folder = `${dir}/exports`;
	await expect
		.poll(
			async () => {
				const part = (await readdir(folder).catch(() => [])).find((name) => name.endsWith(".part"));
				return part ? Bun.file(`${folder}/${part}`).size : 0;
			},
			{ intervals: [10], timeout: 5000 },
		)
		.toBeGreaterThan(0);
	releaseSave();
	return paused.evaluate(async ({ reader, first, exporting, ...tile }) => {
		const chunks = [first];
		for (;;) {
			const next = await reader.read();
			if (next.done) break;
			chunks.push(next.value);
		}
		return {
			...(await exporting),
			readAtPreview: first.byteLength,
			originalBytes: new Blob(chunks).size,
			...tile,
		};
	});
}

export async function mixedGallery(
	page: Page,
	dir: string,
	origin: string,
	clip: string,
	id: string,
	png67: GalleryFixture,
	releaseSave: PromiseWithResolvers<void>,
	playBeforeExport = false,
) {
	await page.goto(`${origin}/gallery`);
	await expect(page.locator(`a[href="/gallery/${id}"] img`)).toHaveAttribute("src", /^blob:/);
	const detail = await page.context().newPage();
	await detail.goto(origin + clip);
	await expect(detail.getByRole("button", { name: "Load video" })).toBeVisible();

	// Keep poster generation out of the Save probe.
	const probe = `${dir}/copy-at-verify`;
	const endpoint = `${origin}${clip}/poster`;
	let posterStatus: number | undefined;
	detail.on("response", (response) => {
		if (response.url() === endpoint) posterStatus = response.status();
	});
	await detail.route(endpoint, async (route) => {
		await expect
			.poll(() => Bun.file(probe).exists(), {
				timeout: process.env.SILUET_PAIR_MIXED_TEST === "1" ? 30_000 : 15_000,
			})
			.toBe(true);
		await route.continue();
	});
	const play = async () => {
		const player = await loadSavedVideo(detail);
		await expect(player).toHaveAttribute("src", `${clip}/playback`);
		if (!(await playsH264(player))) {
			await expect(
				detail.getByText("This browser can't play this video.", { exact: false }),
			).toBeVisible();
			return false;
		}
		if (playBeforeExport) {
			await watchNote(player);
			await player.evaluate((video: HTMLVideoElement) => {
				video.muted = true;
			});
			await startPlayback(player);
			const refusal = detail.getByText("This browser can't play this video.", { exact: false });
			await expect
				.poll(async () => (await framesShown(player)) > 0 || (await refusal.isVisible()), {
					timeout: 10_000,
				})
				.toBe(true);
			return (await framesShown(player)) > 0;
		}
		await player.evaluate(async (video: HTMLVideoElement) => {
			video.muted = true;
			await video.play();
		});
		return true;
	};
	// Seedream holds both bodies through a presented frame or explicit refusal.
	// G13b retains its simultaneous playback and Save start.
	const playback = playBeforeExport ? await play() : releaseSave.promise.then(play);
	const [{ path, ...overlap }, decoding] = await Promise.all([
		mixedRead(page, id, dir, releaseSave.resolve),
		playback,
	]);
	if (decoding) await expect.poll(() => posterStatus, { timeout: 15000 }).toBe(204);
	expect(await fileIdentity(path)).toEqual({ size: png67.size, sha256: png67.sha256 });
	const exportAtVerify = Number(await readFile(probe, "utf8"));
	expect(exportAtVerify).toBeGreaterThan(0);
	expect(exportAtVerify).toBeLessThan(png67.size);
	expect(overlap.readAtPreview).toBeGreaterThan(0);
	expect(overlap.readAtPreview).toBeLessThan(png67.size);
	expect(overlap.originalBytes).toBe(png67.size);
	expect(overlap.tileBytes).toBeLessThanOrEqual(256 * 1024);
	expect(overlap.type).toBe("image/webp");
	expect(overlap.dimensions).toEqual([640, 480]);
	return { detail, decoding, exportAtVerify, ...overlap };
}
