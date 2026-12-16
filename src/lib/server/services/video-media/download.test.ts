import { expect, spyOn, test } from "bun:test";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeliveryStopped } from "../gallery/download";
import { downloadVideo } from "./download";
import { UnsupportedVideoError } from "./errors";
import { videoByteLimit } from "./limits";

const source = { url: "https://93.184.216.34/primary", fallback: "https://93.184.216.34/fallback" };
test("only pre-body availability failures can use a second delivery URL", async () => {
	const dir = await mkdtemp(join(tmpdir(), "video-download-"));
	try {
		for (const [response, allowed] of [
			[() => new Response(null, { status: 503 }), true],
			[
				() => {
					throw new Error("fixture connection closed");
				},
				true,
			],
			[() => Response.redirect("https://127.0.0.1/"), false],
			[() => new Response("part", { status: 206 }), false],
			[() => new Response("part", { headers: { "content-range": "bytes 0-3/6" } }), false],
			[() => new Response("encoded", { headers: { "content-encoding": "gzip" } }), false],
			[() => new Response("short", { headers: { "content-length": "7" } }), false],
			[
				() => new Response("large", { headers: { "content-length": String(videoByteLimit + 1) } }),
				false,
			],
			[
				() =>
					new Response(
						new ReadableStream({
							pull(c) {
								c.error(new Error("interrupted body"));
							},
						}),
					),
				false,
			],
		] as const) {
			const path = join(dir, crypto.randomUUID());
			const calls: string[] = [];
			const work = downloadVideo(source, path, {
				resolve: async () => source.url,
				request: async (url, init) => {
					calls.push(url.pathname);
					expect(init.credentials).toBe("omit");
					expect(new Headers(init.headers).get("authorization")).toBeNull();
					return url.pathname === "/primary" ? response() : new Response("fixture");
				},
			});
			if (allowed) {
				expect(await work).toMatchObject({ size: 7 });
				expect(await readFile(path, "utf8")).toBe("fixture");
				expect((await lstat(path)).mode & 0o777).toBe(0o600);
			} else await expect(work).rejects.toThrow();
			expect(calls).toEqual(allowed ? ["/primary", "/fallback"] : ["/primary"]);
		}
		let contacted = 0;
		const work = downloadVideo({ ...source, url: "https://127.0.0.1/private" }, join(dir, "none"), {
			resolve: async () => "",
			request: async () => {
				contacted++;
				return new Response("none");
			},
		});
		await expect(work).rejects.toThrow();
		expect(contacted).toBe(0);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("expiry during fallback address resolution stops the request", async () => {
	let now = 0;
	const requests: string[] = [];
	const work = downloadVideo(
		{ ...source, fallback: "https://cdn.example.net/fallback" },
		join(tmpdir(), crypto.randomUUID()),
		{
			resolve: async () => {
				now = 1000;
				return "93.184.216.34";
			},
			request: async (url) => {
				requests.push(url.pathname);
				return new Response(null, { status: 404 });
			},
		},
		undefined,
		async () => now >= 1000,
	);
	await expect(work).rejects.toThrow(DeliveryStopped);
	expect(requests).toEqual(["/primary"]);
});

test("a primary body can finish after its header deadline within the total budget", async () => {
	const dir = await mkdtemp(join(tmpdir(), "video-budget-"));
	const primary = new AbortController();
	const budget = new AbortController();
	const deadlines = spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
		ms === 30_000 ? primary.signal : budget.signal,
	);
	try {
		const ready = Promise.withResolvers<void>();
		let body!: ReadableStreamDefaultController<Uint8Array>;
		let requestSignal: AbortSignal | null | undefined;
		const file = join(dir, "video");
		const saved = downloadVideo(source, file, {
			resolve: async () => "",
			request: async (url, init) => {
				expect(url.pathname).toBe("/primary");
				requestSignal = init.signal;
				return new Response(
					new ReadableStream<Uint8Array>(
						{
							start(controller) {
								body = controller;
							},
							pull() {
								ready.resolve();
							},
						},
						{ highWaterMark: 0 },
					),
				);
			},
		});
		await ready.promise;
		primary.abort();
		body.enqueue(new Uint8Array([1, 2, 3]));
		body.close();
		expect(await saved).toMatchObject({ size: 3 });
		expect(requestSignal?.aborted).toBe(false);
	} finally {
		deadlines.mockRestore();
		await rm(dir, { recursive: true, force: true });
	}
});

test.each(["header deadline", "total budget"])(
	"a stalled primary request respects the %s",
	async (expires) => {
		const dir = await mkdtemp(join(tmpdir(), "video-deadline-"));
		const primary = new AbortController();
		const budget = new AbortController();
		const deadlines = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
			if (ms === 30_000) return primary.signal;
			expect(ms).toBe(60_000);
			return budget.signal;
		});
		const calls: string[] = [];
		const waiting = Promise.withResolvers<void>();
		const primaryResponse = Promise.withResolvers<Response>();
		let primaryAborted = false;
		try {
			const file = join(dir, "video");
			const saved = downloadVideo(source, file, {
				resolve: async () => "",
				request: async (url, init) => {
					calls.push(url.pathname);
					if (url.pathname === "/fallback") return new Response("fallback");
					init.signal?.addEventListener(
						"abort",
						() => {
							primaryAborted = true;
							primaryResponse.reject(new Error("primary request aborted"));
						},
						{ once: true },
					);
					waiting.resolve();
					return primaryResponse.promise;
				},
			});
			await waiting.promise;
			const expired = expires === "header deadline" ? primary : budget;
			expired.abort();
			// Settle a request that missed cancellation so a regression fails immediately.
			primaryResponse.resolve(new Response("late primary"));
			if (expires === "header deadline") {
				expect(await saved).toMatchObject({ size: 8 });
				expect(await readFile(file, "utf8")).toBe("fallback");
				expect(calls).toEqual(["/primary", "/fallback"]);
			} else {
				await expect(saved).rejects.toThrow();
				expect(calls).toEqual(["/primary"]);
			}
			expect(primaryAborted).toBe(true);
		} finally {
			budget.abort();
			deadlines.mockRestore();
			await rm(dir, { recursive: true, force: true });
		}
	},
);

test("a declared or observed size over the limit is an unsupported file size", async () => {
	const dir = await mkdtemp(join(tmpdir(), "video-size-"));
	const chunk = new Uint8Array(1024 * 1024);
	try {
		for (const response of [
			() => new Response("large", { headers: { "content-length": String(videoByteLimit + 1) } }),
			// A stream that already failed makes cancel() reject; the size refusal must survive it.
			() =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.error(new Error("disconnected"));
						},
					}),
					{ headers: { "content-length": String(videoByteLimit + 1) } },
				),
			() => {
				let sent = 0;
				return new Response(
					new ReadableStream<Uint8Array>({
						pull(controller) {
							if (sent++ * chunk.length > videoByteLimit) controller.close();
							else controller.enqueue(chunk);
						},
					}),
				);
			},
		]) {
			const error = await downloadVideo(
				{ url: source.url, fallback: null },
				join(dir, crypto.randomUUID()),
				{
					resolve: async () => "",
					request: async () => response(),
				},
			).catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(UnsupportedVideoError);
			expect((error as Error).message).toMatch(/file size/);
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("a single Poyo delivery URL fails closed without a second URL", async () => {
	const dir = await mkdtemp(join(tmpdir(), "video-poyo-"));
	const budget = new AbortController();
	const deadlines = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
		expect(ms).toBe(60_000);
		return budget.signal;
	});
	const single = { url: "https://93.184.216.34/h3.mp4", fallback: null };
	try {
		for (const response of [
			() => new Response(null, { status: 403 }),
			() => new Response(null, { status: 410 }),
			() => new Response(null, { status: 503 }),
			() => Response.redirect("https://10.0.0.1/h3.mp4"),
			() => new Response("encoded", { headers: { "content-encoding": "br" } }),
			() => new Response("short", { headers: { "content-length": "9" } }),
			() => new Response("large", { headers: { "content-length": String(videoByteLimit + 1) } }),
		]) {
			const calls: string[] = [];
			await expect(
				downloadVideo(single, join(dir, crypto.randomUUID()), {
					resolve: async () => "93.184.216.34",
					request: async (url) => {
						calls.push(url.href);
						return response();
					},
				}),
			).rejects.toThrow();
			expect(calls).toEqual([single.url]);
		}
		const stalled = downloadVideo(single, join(dir, "stalled"), {
			resolve: async () => "93.184.216.34",
			request: (_url, init) =>
				new Promise((_resolve, reject) =>
					init.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
						once: true,
					}),
				),
		});
		budget.abort();
		await expect(stalled).rejects.toThrow();
	} finally {
		deadlines.mockRestore();
		await rm(dir, { recursive: true, force: true });
	}
});

test("an extension chunk returned after revocation never reaches scratch", async () => {
	const dir = await mkdtemp(join(tmpdir(), "video-revoked-"));
	try {
		const path = join(dir, "partial");
		let stopped = false;
		const work = downloadVideo(
			source,
			path,
			{
				resolve: async () => "",
				request: async () =>
					new Response(
						new ReadableStream<Uint8Array>(
							{
								pull(controller) {
									stopped = true;
									controller.enqueue(Uint8Array.of(1));
									controller.close();
								},
							},
							{ highWaterMark: 0 },
						),
					),
			},
			undefined,
			async () => stopped,
			true,
		);
		await expect(work).rejects.toThrow(DeliveryStopped);
		expect((await lstat(path)).size).toBe(0);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test.each(["dns", "headers"])(
	"revoked extension stops during %s without fallback",
	async (phase) => {
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const requests: string[] = [];
		let aborted = false;
		let revoked = false;
		const dir = await mkdtemp(join(tmpdir(), "video-revoked-"));
		const path = join(dir, "clip");
		const work = downloadVideo(
			{ ...source, url: "https://cdn.example.org/primary" },
			path,
			{
				async resolve() {
					if (phase === "dns") {
						started.resolve();
						await release.promise;
					}
					return "93.184.216.34";
				},
				async request(url, init) {
					requests.push(url.pathname);
					init.signal?.addEventListener("abort", () => {
						aborted = true;
					});
					started.resolve();
					await release.promise;
					return new Response("late");
				},
			},
			undefined,
			async () => revoked,
			true,
		);
		try {
			await started.promise;
			revoked = true;
			await expect(Promise.race([work, Bun.sleep(1250)])).rejects.toThrow(DeliveryStopped);
			expect(aborted).toBe(phase === "headers");
			expect(requests).toEqual(phase === "dns" ? [] : ["/primary"]);
			expect(await Bun.file(path).exists()).toBeFalse();
		} finally {
			release.resolve();
			await work.catch(() => {});
			await rm(dir, { recursive: true, force: true });
		}
	},
);

test.each(["dns", "headers", "body"])(
	"shutdown interrupts a stalled extension during %s even with a claim check pending",
	async (phase) => {
		const dir = await mkdtemp(join(tmpdir(), "video-shutdown-"));
		const path = join(dir, "clip");
		const shutdown = new AbortController();
		const checking = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const requests: string[] = [];
		let stalled = false;
		const work = downloadVideo(
			{ ...source, url: "https://cdn.example.org/primary" },
			path,
			{
				async resolve() {
					if (phase === "dns") {
						stalled = true;
						await release.promise;
					}
					return "93.184.216.34";
				},
				async request(url) {
					requests.push(url.pathname);
					if (phase === "headers") {
						stalled = true;
						await release.promise;
					}
					return new Response(
						new ReadableStream<Uint8Array>(
							{
								pull() {
									stalled = true;
									return release.promise;
								},
								cancel() {
									return release.promise;
								},
							},
							{ highWaterMark: 0 },
						),
					);
				},
			},
			shutdown.signal,
			async () => {
				if (stalled) {
					checking.resolve();
					await release.promise;
				}
				return false;
			},
			true,
		);
		try {
			await checking.promise;
			shutdown.abort(new Error("Shutdown"));
			await expect(Promise.race([work, Bun.sleep(1250)])).rejects.toThrow("Shutdown");
			expect(requests).toEqual(phase === "dns" ? [] : ["/primary"]);
			if (phase === "body") expect((await lstat(path)).size).toBe(0);
			else expect(await Bun.file(path).exists()).toBeFalse();
		} finally {
			release.resolve();
			await work.catch(() => {});
			await rm(dir, { recursive: true, force: true });
		}
	},
);

test("the total budget interrupts an extension read even if cancellation stalls", async () => {
	const dir = await mkdtemp(join(tmpdir(), "video-budget-"));
	const path = join(dir, "clip");
	const budget = new AbortController();
	const pulling = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const response = new Response(
		new ReadableStream<Uint8Array>(
			{
				pull(controller) {
					pulling.resolve();
					return release.promise.then(() => controller.close());
				},
			},
			{ highWaterMark: 0 },
		),
	);
	// Simulate a reader whose cancellation leaves the outstanding read pending.
	const cancel = spyOn(ReadableStreamDefaultReader.prototype, "cancel").mockReturnValue(
		release.promise,
	);
	const deadline = spyOn(AbortSignal, "timeout").mockReturnValue(budget.signal);
	const work = downloadVideo(
		{ ...source, fallback: null },
		path,
		{ resolve: async () => "", request: async () => response },
		undefined,
		async () => false,
		true,
	);
	try {
		await pulling.promise;
		budget.abort(new Error("Budget expired"));
		await expect(Promise.race([work, Bun.sleep(1250)])).rejects.toThrow("Budget expired");
		expect((await lstat(path)).size).toBe(0);
	} finally {
		cancel.mockRestore();
		deadline.mockRestore();
		release.resolve();
		await work.catch(() => {});
		await rm(dir, { recursive: true, force: true });
	}
});
