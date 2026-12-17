import { createHash } from "node:crypto";
import { type ClientRequest, get, type IncomingMessage } from "node:http";
import { expect } from "@playwright/test";

const MiB = 1024 * 1024;
type Entry = { url: string; bytes: number; sha256?: string; range?: string };

function openStream(entry: Entry, bearer: string) {
	const ready = Promise.withResolvers<IncomingMessage>();
	const sent = Promise.withResolvers<void>();
	let request: ClientRequest | undefined;
	let response: IncomingMessage | undefined;
	request = get(
		entry.url,
		{
			agent: false,
			headers: { authorization: `Bearer ${bearer}`, ...(entry.range && { range: entry.range }) },
		},
		(message) => {
			response = message;
			message.pause();
			ready.resolve(message);
		},
	);
	request.on("finish", sent.resolve);
	request.on("error", ready.reject);
	return {
		entry,
		async expectQueued() {
			await sent.promise;
			// A paused image holds its permit until completion or cancel.
			const gotHeaders = await Promise.race([
				ready.promise.then(() => true),
				Bun.sleep(1_000).then(() => false),
			]);
			expect(gotHeaders).toBe(false);
		},
		hasHeaders: () => response !== undefined,
		async reserved() {
			const message = await ready.promise;
			expect(message.statusCode).toBe(entry.range ? 206 : 200);
			expect(Number(message.headers["x-siluet-length"])).toBe(entry.bytes);
			return entry.bytes;
		},
		async complete() {
			const message = await ready.promise;
			let bytes = 0;
			const hash = createHash("sha256");
			for await (const chunk of message) {
				bytes += chunk.length;
				hash.update(chunk);
			}
			const sha256 = hash.digest("hex");
			expect(bytes).toBe(entry.bytes);
			if (entry.sha256) expect(sha256).toBe(entry.sha256);
			return { bytes, sha256 };
		},
		cancel() {
			response?.destroy();
			request?.destroy();
		},
	};
}

/** Hold real response streams at their headers so the server reaches true mixed backpressure. */
export async function deliveryLoad(
	video: Entry,
	images: readonly Entry[],
	bearer: string,
	readCap: number | undefined,
	whileReserved?: () => Promise<void>,
	afterCancel?: () => Promise<void>,
) {
	const mixed = images.length !== 0;
	const requests = mixed
		? [
				...images,
				video,
				{ ...video, sha256: undefined, bytes: 16 * MiB, range: `bytes=0-${16 * MiB - 1}` },
			]
		: Array.from({ length: 4 }, () => video);
	const started = performance.now();
	const streams = requests.map((entry) => openStream(entry, bearer));
	const replacement: ReturnType<typeof openStream>[] = [];
	let queued: ReturnType<typeof openStream> | undefined;
	try {
		const reserved = await Promise.all(streams.map((stream) => stream.reserved()));
		const reservedBytes = reserved.reduce((sum, bytes) => sum + bytes, 0);
		expect(reservedBytes).toBe(mixed ? readCap : 4 * video.bytes);
		if (whileReserved) await whileReserved();
		const first = mixed ? 0 : 1;
		// In the mixed case the next image also waits at the server's two-buffer boundary.
		const waiting = mixed ? openStream(images[0], bearer) : undefined;
		const admitted: number[] = [];
		if (waiting) {
			replacement.push(waiting);
			await waiting.expectQueued();
		}
		const completion = await streams[first].complete();
		if (waiting) {
			await expect.poll(waiting.hasHeaders, { timeout: 8_000 }).toBe(true);
			admitted.push(await waiting.reserved());
		}
		const aborted = mixed ? 1 : 2;
		const next = openStream(mixed ? images[1] : video, bearer);
		replacement.push(next);
		if (mixed) {
			await next.expectQueued();
			queued = openStream(images[0], bearer);
			await queued.expectQueued();
		}
		streams[aborted].cancel();
		if (afterCancel) await afterCancel();
		await expect.poll(next.hasHeaders, { timeout: 8_000 }).toBe(true);
		admitted.push(await next.reserved());
		if (queued) {
			await queued.expectQueued();
			queued.cancel();
		}
		const entries = streams.filter((_, index) => index !== first && index !== aborted);
		const completed = [
			completion,
			...(await Promise.all([...entries, ...replacement].map((stream) => stream.complete()))),
		];
		return {
			reserved,
			reservedBytes,
			admitted,
			abandonedReservationBytes: reserved[aborted],
			deliveredBytes: completed.reduce((sum, result) => sum + result.bytes, 0),
			delivered: completed,
			elapsedMs: performance.now() - started,
		};
	} finally {
		queued?.cancel();
		for (const stream of [...streams, ...replacement]) stream.cancel();
	}
}
