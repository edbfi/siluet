import { expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import { saveIntentStore } from "../../src/lib/server/db/save-intent";
import { galleryStorage } from "../../src/lib/server/services/gallery/storage";
import { largestImageBytes } from "../../src/lib/shared/gallery/limits";
import { referencePng } from "../fixtures/reference-image";

/** Add tiny saved images so real Gallery tiles can contend for the tab's read cap. */
export async function seedReservationImages(directory: string) {
	const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const;
	const db = await openRuntimeInstallation(directory);
	try {
		const store = galleryStorage(db);
		for (const id of ids) {
			await db.use((connection) =>
				connection.run(sql`INSERT INTO image_job
					(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,save_due)
					VALUES (${id},${id},'poyo',1,'{}','completed','seedream-5.5',0,120000,0)`),
			);
			const token = crypto.randomUUID();
			await saveIntentStore(db).claim(id, token, Date.now());
			expect(
				await store.publish(id, token, referencePng, { mime: "image/png", width: 1, height: 1 }),
			).toBe("saved");
		}
		return ids;
	} finally {
		await db.close();
	}
}

type Pressure = {
	reading: string[];
	probeRequested: boolean;
	releaseVideo: () => void;
	answerProbe: (size: number) => void;
};
type TestWindow = typeof window & { galleryPressure: Pressure };

/** Three paused image streams create pressure without allocating hundreds of MiB. */
export async function checkVideoReservation(
	page: Page,
	origin: string,
	galleryPath: string,
	ids: Awaited<ReturnType<typeof seedReservationImages>>,
	videoBytes: number,
	range?: { header: string; size: number },
) {
	const videoPath = `${galleryPath}/media`;
	const imagePaths = ids.map((id) => `/gallery/${id}/media`);
	const probePath = imagePaths[2];
	const shortJobId = galleryPath.split("/").at(-1)?.slice(0, 8);
	await page.setViewportSize({ width: 1200, height: 1050 });
	await page.clock.install();
	await page.addInitScript(
		({ imagePaths, videoPath, largestImageBytes, range }) => {
			const browser: Window = window;
			const ranged = range && new URLSearchParams(location.search).has("range-fixture");
			const native = browser.fetch.bind(browser);
			const videoGate = Promise.withResolvers<void>();
			const probeGate = Promise.withResolvers<number>();
			const state: Pressure = {
				reading: [],
				probeRequested: false,
				releaseVideo: videoGate.resolve,
				answerProbe: probeGate.resolve,
			};
			(window as TestWindow).galleryPressure = state;
			browser.fetch = async (input, init) => {
				const url = new URL(input instanceof Request ? input.url : String(input), location.href);
				const path = url.pathname;
				if (url.origin !== location.origin) return native(input, init);
				if (imagePaths.includes(path)) {
					const probe = path === imagePaths[2];
					if (probe) state.probeRequested = true;
					const length = probe ? await probeGate.promise : largestImageBytes;
					const body = new ReadableStream<Uint8Array>(
						{
							pull() {
								state.reading.push(path);
								return new Promise<void>(() => {});
							},
						},
						{ highWaterMark: 0 },
					);
					return new Response(body, { headers: { "x-siluet-length": String(length) } });
				}
				if (path !== videoPath) return native(input, init);
				if (ranged) {
					const headers = new Headers(
						init?.headers ?? (input instanceof Request ? input.headers : undefined),
					);
					headers.set("range", range.header);
					init = { ...init, headers };
				}
				const response = await native(input, init);
				if (!response.ok || !response.body) return response;
				const reader = response.body.getReader();
				const body = new ReadableStream<Uint8Array>(
					{
						async pull(controller) {
							if (!state.reading.includes(path)) state.reading.push(path);
							await videoGate.promise;
							const { done, value } = await reader.read();
							if (done) controller.close();
							else controller.enqueue(value);
						},
						cancel: () => reader.cancel(),
					},
					{ highWaterMark: 0 },
				);
				return new Response(body, { headers: response.headers, status: response.status });
			};
		},
		{ imagePaths, videoPath, largestImageBytes, range },
	);

	const reading = () => page.evaluate(() => (window as TestWindow).galleryPressure.reading);
	for (const { extraByte, bytes, search } of [
		...[0, 1].map((extraByte) => ({ extraByte, bytes: videoBytes, search: "" })),
		...(range
			? [0, 1].map((extraByte) => ({ extraByte, bytes: range.size, search: "?range-fixture" }))
			: []),
	]) {
		await page.goto(`${origin}/gallery${search}`);
		const cap = Number(await page.locator("[data-read-cap]").getAttribute("data-read-cap"));
		expect(cap).toBe(594 * 1024 * 1024);
		await expect.poll(reading).toEqual(expect.arrayContaining(imagePaths.slice(0, 2)));
		await expect
			.poll(() => page.evaluate(() => (window as TestWindow).galleryPressure.probeRequested))
			.toBe(true);
		const link = page.getByRole("link", { name: `Download video ${shortJobId}` });
		const download = page.waitForEvent("download");
		await link.press("Enter");
		await expect.poll(reading).toContain(videoPath);
		await page.evaluate(
			async (length) => {
				(window as TestWindow).galleryPressure.answerProbe(length);
				// Give the scheduler a task turn to handle the probe's headers.
				await new Promise<void>((done) => setTimeout(done, 0));
			},
			cap - 2 * largestImageBytes - bytes + extraByte,
		);
		if (extraByte) expect(await reading()).not.toContain(probePath);
		else await expect.poll(reading).toContain(probePath);

		await page.evaluate(() => (window as TestWindow).galleryPressure.releaseVideo());
		await (await download).path();
		await expect(link).not.toHaveAttribute("aria-busy");
		if (extraByte) {
			// The finished download pins precisely the same bytes until its blob URL expires.
			expect(await reading()).not.toContain(probePath);
			await page.clock.fastForward(60_001);
			await expect.poll(reading).toContain(probePath);
		}
	}
}
