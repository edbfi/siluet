import { expect, test } from "bun:test";
import { maxWavAttachedBytes } from "./wav";
import { readWavAttachment } from "./wav-attachment";

function attachment(length: string | null, chunks: Uint8Array<ArrayBuffer>[] = [], close = true) {
	const headers = new Headers();
	if (length !== null) headers.set("content-length", length);
	const cancelled = Promise.withResolvers<void>();
	const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(chunk);
			if (close) controller.close();
		},
		cancel() {
			cancelled.resolve();
		},
	});
	return { headers, body, cancelled: cancelled.promise };
}

const beforeDeadline = () => ({ deadline: performance.now() + 1000 });

test("reads a WAV request into a buffer of exactly its declared length", async () => {
	const original = new Uint8Array([0x52, 0x49, 0x46, 0x46]);
	const request = new Request("https://studio.example/video/files/draft/audio", {
		method: "POST",
		headers: { "content-length": "4" },
		body: original,
	});
	const bytes = await readWavAttachment(request, beforeDeadline());
	expect([...bytes]).toEqual([...original]);
	expect(bytes.byteOffset).toBe(0);
	expect(bytes.buffer.byteLength).toBe(original.length);
	expect(request.body?.locked).toBeFalse();
});

test("refuses missing or invalid WAV Content-Length and cancels the body", async () => {
	for (const length of [null, "", "0", "-1", "1.5", "1e2", "1, 2"]) {
		const request = attachment(length, [], false);
		await expect(readWavAttachment(request, beforeDeadline())).rejects.toMatchObject({
			code: "attachment-length",
		});
		await request.cancelled;
		expect(request.body.locked).toBeFalse();
	}
});

test("copies consecutive chunks into the WAV buffer in order", async () => {
	const request = attachment("4", [new Uint8Array([1, 2, 3]), new Uint8Array([4])]);
	expect(await readWavAttachment(request, beforeDeadline())).toEqual(new Uint8Array([1, 2, 3, 4]));
});

test("rejects an oversized WAV declaration before waiting for bytes", async () => {
	const request = attachment(String(maxWavAttachedBytes + 1), [], false);
	await expect(readWavAttachment(request, beforeDeadline())).rejects.toMatchObject({
		code: "attached-size",
	});
	await request.cancelled;
});

test("refuses an empty, short or overlong WAV body", async () => {
	for (const chunks of [[], [new Uint8Array(2)]]) {
		const request = attachment("3", chunks);
		await expect(readWavAttachment(request, beforeDeadline())).rejects.toMatchObject({
			code: "attachment-length",
		});
		expect(request.body.locked).toBeFalse();
	}
	const long = attachment("3", [new Uint8Array(3), new Uint8Array(1)], false);
	await expect(readWavAttachment(long, beforeDeadline())).rejects.toMatchObject({
		code: "attachment-length",
	});
	await long.cancelled;
});

test("cancels a WAV stream on abort, including an already aborted request", async () => {
	for (const aborted of [false, true]) {
		const fixture = attachment("3", [], false);
		const controller = new AbortController();
		if (aborted) controller.abort();
		const request = new Request("https://studio.example/video/files/draft/audio", {
			method: "POST",
			headers: fixture.headers,
			body: fixture.body,
			signal: controller.signal,
		});
		const pending = readWavAttachment(request, beforeDeadline());
		controller.abort();
		await expect(pending).rejects.toMatchObject({ code: "cancelled" });
		await fixture.cancelled;
		expect(request.body?.locked).toBeFalse();
	}
});

test("times out and cancels a WAV stream stalled before EOF", async () => {
	const request = attachment("3", [new Uint8Array(1), new Uint8Array(2)], false);
	await expect(
		readWavAttachment(request, { deadline: performance.now() + 25 }),
	).rejects.toMatchObject({ code: "timeout" });
	await request.cancelled;
	expect(request.body.locked).toBeFalse();
});
