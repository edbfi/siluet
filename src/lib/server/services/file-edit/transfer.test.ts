import { expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileUploadRoutes } from "../../../shared/image-studio/file-edit";
import type { CheckFetch } from "../../providers/connection-check";
import type { Send } from "../../providers/file-post";
import { pinUploadPost } from "../../providers/upload-post";
import { openStageChunks, stageReaders } from "../media-staging/stage-readers";
import { uploadFile } from "./transfer";
import { uploadBounds } from "./upload-policy";

const file = (size: number) => ({
	draft: crypto.randomUUID(),
	handle: crypto.randomUUID(),
	digest: "a".repeat(64),
	size,
	mime: "image/png" as const,
	transform: "none" as const,
	deadline: 1,
});
const accepted = (size: number) =>
	Response.json({
		success: true,
		code: 200,
		data: {
			file_id: "id",
			file_url: "https://storage.example.org/ref",
			file_size: size,
			mime_type: "image/png",
		},
	});
const multipartFile = (body: Uint8Array) => {
	const text = Buffer.from(body).toString("latin1");
	const start = text.indexOf("\r\n\r\n") + 4;
	return [...body.subarray(start, text.lastIndexOf("\r\n--"))];
};

test("a slow upload reads its own bytes, and a later file never reaches a body still being read", async () => {
	const buffer = new Uint8Array(200_000).fill(1);
	const received: Uint8Array[] = [];
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	// The transport answers after its first chunk and keeps the stream to read later. A
	// success before the provider can have received the whole file is no receipt.
	const early: CheckFetch = async (_url, init) => {
		reader = (init?.body as ReadableStream<Uint8Array> | undefined)?.getReader();
		if (!reader) throw new Error("No body");
		const first = await reader.read();
		if (first.value) received.push(first.value);
		return accepted(200_000);
	};
	expect(await uploadFile("poyo", "key", file(200_000), buffer, early)).toMatchObject({
		kind: "unknown",
		row: 4,
	});
	// The dispatcher now reuses the buffer for a smaller second file.
	buffer.subarray(0, 3).set([7, 7, 7]);
	await expect(reader?.read()).rejects.toThrow();
	expect(received.flatMap((chunk) => [...chunk]).includes(7)).toBeFalse();

	// A slow, complete transfer receives exactly the reviewed bytes.
	const second = buffer.subarray(0, 3);
	let body: Uint8Array = new Uint8Array();
	const slow: CheckFetch = async (_url, init) => {
		const chunks: Uint8Array[] = [];
		for await (const chunk of (init?.body ?? new ReadableStream()) as ReadableStream<Uint8Array>) {
			await Bun.sleep(1);
			chunks.push(chunk);
		}
		body = Buffer.concat(chunks);
		return accepted(3);
	};
	expect(await uploadFile("poyo", "key", file(3), second, slow)).toMatchObject({ kind: "ready" });
	expect(multipartFile(body)).toEqual([7, 7, 7]);
});

test("a transport that fails before reading leaves no chunk to read later", async () => {
	const buffer = new Uint8Array([1, 2, 3]);
	let stream: ReadableStream<Uint8Array> | undefined;
	const failing: CheckFetch = async (_url, init) => {
		stream = init?.body as ReadableStream<Uint8Array>;
		throw new Error("reset");
	};
	expect(await uploadFile("toapis", "key", file(3), buffer, failing)).toMatchObject({
		kind: "unknown",
		row: 4,
		retry: true,
	});
	const reader = stream?.getReader();
	const chunks: number[] = [];
	try {
		for (;;) {
			const { done, value } = (await reader?.read()) ?? { done: true };
			if (done) break;
			chunks.push(...(value ?? []));
		}
	} catch {
		// A stopped body errors.
	}
	expect(chunks).not.toContain(2);
});

test("an early refusal keeps its meaning, and a success after the whole body is a receipt", async () => {
	const buffer = new Uint8Array(200_000).fill(1);
	const refusing: CheckFetch = async (_url, init) => {
		await (init.body as ReadableStream<Uint8Array>).getReader().read();
		return Response.json(
			{ success: false, code: 401, error: { message: "bad key" } },
			{ status: 401 },
		);
	};
	expect(await uploadFile("poyo", "key", file(200_000), buffer, refusing)).toMatchObject({
		kind: "rejected",
	});
	const complete: CheckFetch = async (_url, init) => {
		await new Response(init.body as ReadableStream<Uint8Array>).arrayBuffer();
		return accepted(200_000);
	};
	expect(await uploadFile("poyo", "key", file(200_000), buffer, complete)).toEqual({
		kind: "ready",
		url: "https://storage.example.org/ref",
	});
});

test("a success that arrived before the whole body is no receipt, even if the body ends while its JSON is read", async () => {
	const late: CheckFetch = async (_url, init) => {
		const reader = (init?.body as ReadableStream<Uint8Array> | undefined)?.getReader();
		if (!reader) throw new Error("No body");
		await reader.read();
		const answer = accepted(3);
		// The rest of the body is drained only while the response body is parsed.
		return Object.assign(answer, {
			bytes: async () => {
				while (!(await reader.read()).done);
				return Response.prototype.bytes.call(answer);
			},
		});
	};
	// Row 4: uncertain and retried, never a receipt.
	expect(await uploadFile("poyo", "key", file(3), new Uint8Array([1, 2, 3]), late)).toEqual({
		kind: "unknown",
		row: 4,
		retry: true,
		reason: "reset",
	});
});

test("through the pinned transport, a success whose headers came while the body was still produced is no receipt", async () => {
	const send: Send = async (_target, init) => {
		const reader = (init.body as ReadableStream<Uint8Array>).getReader();
		await reader.read();
		const body = new TextEncoder().encode(JSON.stringify(await accepted(3).json()));
		// Headers now; the request body finishes and only then the response body arrives.
		return new Response(
			new ReadableStream<Uint8Array>({
				async start(controller) {
					while (!(await reader.read()).done);
					controller.enqueue(body);
					controller.close();
				},
			}),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	};
	const read = await pinUploadPost(fileUploadRoutes.poyo, uploadBounds("poyo", 3), {
		resolve: async () => "93.184.216.34",
		send,
	});
	expect(await uploadFile("poyo", "key", file(3), new Uint8Array([1, 2, 3]), read)).toEqual({
		kind: "unknown",
		row: 4,
		retry: true,
		reason: "reset",
	});
});

const prefixOf = (chunk: Uint8Array) => Buffer.from(chunk).toString("latin1");

test("onSent counts only file bytes, ending at the file size; the prefix is the first pull", async () => {
	const size = 150_000;
	const sent: number[] = [];
	let produced = 0;
	const progress = {
		onSent: (bytes: number) => sent.push(bytes),
		onProduced: () => produced++,
	};
	const chunks: Uint8Array[] = [];
	const counted: number[][] = [];
	const reading: CheckFetch = async (_url, init) => {
		// Nothing is counted before the transport asks for a byte.
		expect(sent).toEqual([]);
		const reader = (init.body as ReadableStream<Uint8Array>).getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value);
			counted.push([...sent]);
		}
		return accepted(size);
	};
	const outcome = await uploadFile(
		"poyo",
		"key",
		file(size),
		new Uint8Array(size),
		reading,
		progress,
	);
	expect(outcome).toMatchObject({ kind: "ready" });
	// The first pull produces the multipart prefix alone, and counts nothing.
	expect(prefixOf(chunks[0] ?? new Uint8Array())).toMatch(
		/^--siluet-[\w-]+\r\nContent-Disposition: form-data; name="file"; filename="[^"]+"\r\nContent-Type: image\/png\r\n\r\n$/,
	);
	expect(counted[0]).toEqual([]);
	// File chunks only, cumulative, never past the file size, and the suffix adds nothing.
	expect(sent).toEqual([65_536, 131_072, 150_000]);
	expect(counted.at(-1)).toEqual([65_536, 131_072, 150_000]);
	expect(produced).toBe(1);
});

test("against a slow loopback provider, the body is produced before the receipt and figures only rise", async () => {
	const size = 1_000_000;
	const answer = Promise.withResolvers<void>();
	let received = 0;
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(request) {
			const reader = request.body?.getReader();
			for (;;) {
				const next = await reader?.read();
				if (!next || next.done) break;
				received += next.value.length;
				await Bun.sleep(1);
			}
			await answer.promise;
			return accepted(size);
		},
	});
	try {
		const sent: number[] = [];
		const produced: { at: number | null } = { at: null };
		const loopback: CheckFetch = (_url, init) => fetch(server.url, init);
		const upload = uploadFile("poyo", "key", file(size), new Uint8Array(size).fill(3), loopback, {
			onSent: (bytes) => sent.push(bytes),
			onProduced: () => {
				produced.at = sent.length;
			},
		});
		// The provider holds its answer until the whole body is produced: the bar is indeterminate.
		while (produced.at === null) await Bun.sleep(5);
		expect(sent.at(-1)).toBe(size);
		expect(produced.at).toBe(sent.length);
		expect(sent.every((value, index) => index === 0 || value > (sent[index - 1] ?? 0))).toBeTrue();
		answer.resolve();
		expect(await upload).toMatchObject({ kind: "ready" });
		expect(received).toBeGreaterThan(size);
	} finally {
		answer.resolve();
		server.stop(true);
	}
});

test.each([
	{ status: 401, expected: { kind: "rejected", reason: "authorization" } },
	{ status: 503, expected: { kind: "unknown", reason: "body-read", row: 12, retry: false } },
])(
	"a disk read failure preserves confirmed rejections and stops the upload ($status)",
	async ({ status, expected }) => {
		const disk = {
			async verify() {},
			async next(): Promise<never> {
				throw new Error("EIO");
			},
			async close() {},
		};
		const result = await uploadFile("poyo", "fixture", file(1), disk, async (_url, init) => {
			await expect(new Response(init.body).bytes()).rejects.toThrow();
			return Response.json({ success: false, code: status }, { status });
		});
		expect(result).toEqual(expected);
	},
);

test.each(["drain", "cancel"])(
	"a streamed digest mismatch withholds the final file pull and overrides the reply (%s)",
	async (mode) => {
		const directory = await mkdtemp(join(tmpdir(), "siluet-transfer-"));
		try {
			const path = join(directory, "copy");
			await Bun.write(path, new Uint8Array(65_537).fill(7));
			const info = await stat(path, { bigint: true });
			const readers = stageReaders(path, info, () => {});
			const finalRead = Promise.withResolvers<void>();
			let pulls = 0;
			const opened = await openStageChunks(readers, Number(info.size), "0".repeat(64), async () => {
				if (++pulls === 2) finalRead.resolve();
			});
			try {
				const seen: number[] = [];
				const early: CheckFetch = async (_url, init) => {
					if (!(init.body instanceof ReadableStream)) throw new Error("Missing multipart body");
					const body = init.body.getReader();
					try {
						expect((await body.read()).done).toBe(false); // multipart prefix
						seen.push((await body.read()).value?.length ?? 0);
						const last = body.read();
						if (mode === "cancel") {
							await finalRead.promise;
							await body.cancel();
							await last;
							return Response.json({}, { status: 503 });
						}
						await expect(last).rejects.toThrow("Staged file changed.");
						return accepted(Number(info.size));
					} finally {
						body.releaseLock();
					}
				};
				const result = await uploadFile("poyo", "fixture", file(Number(info.size)), opened, early);
				expect(result).toEqual({ kind: "stage-changed" });
				expect(seen).toEqual([65_536]);
			} finally {
				await readers.retire();
			}
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
);

test("a streamed ToAPIs source uses only the video route and the neutral MP4 part", async () => {
	const clip = { mime: "video/mp4", size: 65_537 } as const;
	const url = "https://storage.example.org/source";
	const requests: string[] = [];
	const sent: number[] = [];
	let verified = false;
	let closed = false;
	const result = await uploadFile(
		"toapis",
		"fixture",
		clip,
		{
			async verify() {
				verified = true;
			},
			async next(bytes) {
				if (!verified) throw new Error("Missing file check");
				return bytes.fill(7);
			},
			async close() {
				closed = true;
			},
		},
		async (endpoint, init) => {
			requests.push(endpoint);
			const form = await new Response(init.body, { headers: init.headers }).formData();
			const part = form.get("file");
			if (!(part instanceof File)) throw new Error("Expected an MP4 file part");
			expect([...form.keys()]).toEqual(["file"]);
			expect([part.name, part.type, part.size]).toEqual(["source.mp4", clip.mime, clip.size]);
			expect((await part.bytes()).every((byte) => byte === 7)).toBeTrue();
			return Response.json({
				success: true,
				data: { id: "video", url, mime_type: part.type, size: part.size },
			});
		},
		{ onSent: (n) => sent.push(n) },
	);
	expect(requests).toEqual(["https://api.toapis.com/v1/uploads/videos"]);
	expect(result).toEqual({ kind: "ready", url });
	expect(sent).toEqual([65_536, clip.size]);
	expect(closed).toBeTrue();
});

test.each(["audio/wav", "video/mp4"] as const)(
	"%s uploads cannot fall through to Poyo",
	async (mime) => {
		let requests = 0;
		const result = await uploadFile(
			"poyo",
			"fixture",
			{ mime, size: 1 },
			new Uint8Array(1),
			async () => {
				requests++;
				return accepted(1);
			},
		);
		expect(requests).toBe(0);
		expect(result).toMatchObject({ kind: "unknown", sent: false, retry: false });
	},
);

test.each(["poyo", "toapis"] as const)(
	"%s refuses the other provider's upload receipt",
	async (provider) => {
		const result = await uploadFile(
			provider,
			"fixture",
			file(1),
			new Uint8Array(1),
			async (_url, init) => {
				await new Response(init.body).bytes();
				return provider === "toapis"
					? accepted(1)
					: Response.json({
							success: true,
							code: 200,
							data: {
								id: "id",
								url: "https://storage.example.org/ref",
								size: 1,
								mime_type: "image/png",
							},
						});
			},
		);
		expect(result).toMatchObject({ kind: "unknown", reason: "contradictory", retry: false });
	},
);
