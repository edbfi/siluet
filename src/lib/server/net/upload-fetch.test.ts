import { afterAll, describe, expect, test } from "bun:test";
import { pinnedPostHost } from "../../../../tests/fixtures/pinned-post";
import { uploadBounds } from "../services/file-edit/upload-policy";
import { pinFilePost, type Send } from "./file-post";
import { createUploadFacts, pinUploadPost, type UploadPostBounds } from "./upload-post";

const endpoint = "https://api.toapis.com/v1/uploads/images";
const resolve = async () => "93.184.216.34";
const servers: { stop(force?: boolean): unknown }[] = [];
afterAll(() => {
	for (const server of servers) server.stop(true);
});

function body(chunks: number, size = 1000) {
	let sent = 0;
	return new ReadableStream<Uint8Array>(
		{
			pull(controller) {
				if (sent++ >= chunks) controller.close();
				else controller.enqueue(new Uint8Array(size));
			},
		},
		{ highWaterMark: 0 },
	);
}

async function attempt(bounds: Partial<UploadPostBounds>, send: Send, signal?: AbortSignal) {
	const facts = createUploadFacts();
	const read = await pinUploadPost(
		endpoint,
		{
			connectMs: 5000,
			stallMs: 5000,
			receiptMs: 5000,
			ceilingMs: 10_000,
			idleMs: 70_000,
			...bounds,
		},
		{ resolve, send, facts, signal },
	);
	const result = await read(endpoint, { method: "POST", body: body(4) }).then(
		(response) => ({ response, error: null }),
		(error: unknown) => ({ response: null, error }),
	);
	return { ...result, facts };
}

/** Pull `count` chunks of the request body, at most. */
async function pull(init: BunFetchRequestInit, count = Infinity) {
	const reader = (init.body as ReadableStream<Uint8Array>).getReader();
	for (let i = 0; i < count; i++) if ((await reader.read()).done) return true;
	return false;
}
const hang = (init: BunFetchRequestInit) =>
	new Promise<never>((_, reject) =>
		init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
	);

describe("four bounds per attempt, each firing on its own", () => {
	test("connect: no first pull within the bound", async () => {
		const { error, facts } = await attempt({ connectMs: 30 }, (_target, init) => hang(init));
		expect(error).toMatchObject({ failure: "connect", unsent: false });
		expect(facts).toMatchObject({
			failure: "connect",
			timeoutKind: "connect",
			timeoutMs: 30,
			pulled: false,
		});
	});

	test("stall: the body stops being pulled", async () => {
		const { error, facts } = await attempt({ stallMs: 30 }, async (_target, init) => {
			await pull(init, 2);
			return hang(init);
		});
		expect(error).toMatchObject({ failure: "stall" });
		expect(facts).toMatchObject({
			failure: "stall",
			timeoutKind: "stall",
			timeoutMs: 30,
			pulled: true,
			produced: false,
		});
	});

	test("receipt: the whole body is produced and no response follows", async () => {
		const { error, facts } = await attempt(
			{ receiptMs: 30, stallMs: 10 },
			async (_target, init) => {
				await pull(init);
				return hang(init);
			},
		);
		expect(error).toMatchObject({ failure: "receipt" });
		expect(facts).toMatchObject({
			failure: "receipt",
			produced: true,
			timeoutKind: "receipt",
			timeoutMs: 30,
		});
	});

	test("ceiling: a trickle that never stalls still ends", async () => {
		const { error, facts } = await attempt(
			{ ceilingMs: 60, stallMs: 40, connectMs: 40 },
			async (_target, init) => {
				const reader = (init.body as ReadableStream<Uint8Array>).getReader();
				for (;;) {
					await Bun.sleep(5);
					if ((await reader.read()).done) return hang(init);
				}
			},
		).then(async (first) => first);
		// The four-chunk body finishes in about 25 ms, so the receipt bound (5 s) is the one
		// that would otherwise wait; the ceiling ends it.
		expect(error).toMatchObject({ failure: "ceiling" });
		expect(facts).toMatchObject({ failure: "ceiling", timeoutKind: "ceiling", timeoutMs: 60 });
	});

	test("Bun's idle timer is set past the ceiling on every upload", async () => {
		const bounds = uploadBounds("toapis", 30_000_000);
		let timeout: unknown;
		const facts = createUploadFacts();
		const read = await pinUploadPost(endpoint, bounds, {
			resolve,
			facts,
			send: async (_target, init) => {
				timeout = init.timeout;
				await pull(init);
				return Response.json({ success: true });
			},
		});
		await read(endpoint, { method: "POST", body: body(1) });
		expect(timeout).toBe(bounds.ceilingMs + 60_000);
	});
});

describe("metadata and failures", () => {
	test("request IDs and pacing headers are kept as soon as headers arrive, whatever follows", async () => {
		const { error, facts } = await attempt({}, async (_target, init) => {
			await pull(init);
			return new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode('{"succ'));
						controller.error(new Error("connection lost"));
					},
				}),
				{
					status: 200,
					headers: {
						"x-request-id": "req_01HZXK4T9V",
						"cf-ray": "8f0c1b2a3d4e5f60-FRA",
						"retry-after": "30",
						"set-cookie": "private=fixture",
					},
				},
			);
		});
		expect(error).toMatchObject({ failure: "reset" });
		expect(facts.status).toBe(200);
		expect(facts.produced).toBeTrue();
		expect(Object.fromEntries(facts.headers)).toEqual({
			"x-request-id": "req_01HZXK4T9V",
			"cf-ray": "8f0c1b2a3d4e5f60-FRA",
			"retry-after": "30",
		});
	});

	test("a body cancelled while its async source is mid-read is never marked produced", async () => {
		const facts = createUploadFacts();
		const slow = new ReadableStream<Uint8Array>(
			{
				async pull(controller) {
					await new Promise((wake) => setTimeout(wake, 50));
					controller.enqueue(new Uint8Array(1000));
				},
			},
			{ highWaterMark: 0 },
		);
		// The client stops the body while the source's read is still pending, then answers.
		const send: Send = async (_target, init) => {
			const reader = (init.body as ReadableStream<Uint8Array>).getReader();
			const pending = reader.read();
			await new Promise((wake) => setTimeout(wake, 10));
			await reader.cancel();
			await pending;
			await new Promise((wake) => setTimeout(wake, 0));
			return new Response("{}", { status: 200 });
		};
		const read = await pinUploadPost(
			endpoint,
			{ connectMs: 5000, stallMs: 5000, receiptMs: 30, ceilingMs: 10_000, idleMs: 70_000 },
			{ resolve, facts, send },
		);
		const response = await read(endpoint, { method: "POST", body: slow });
		expect(response.status).toBe(200);
		expect(facts).toMatchObject({ pulled: true, produced: false, sendMs: null, failure: null });
	});

	test("a reset before the whole body was produced is not a lost acknowledgement", async () => {
		const { error, facts } = await attempt({}, async (_target, init) => {
			await pull(init, 1);
			throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
		});
		expect(error).toMatchObject({ failure: "reset", unsent: false });
		expect(facts).toMatchObject({ pulled: true, produced: false });
	});

	test("a redirect and an oversized response violate the transport policy", async () => {
		for (const response of [
			new Response(null, { status: 307, headers: { location: "https://elsewhere.example.org/" } }),
			new Response(new Uint8Array(64 * 1024 + 1)),
		]) {
			const { error } = await attempt({}, async (_target, init) => {
				await pull(init);
				return response;
			});
			expect(error).toMatchObject({ failure: "policy" });
		}
	});

	test("a real 307 on loopback stops after one POST with its headers kept", async () => {
		let posts = 0;
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				posts++;
				await request.arrayBuffer();
				return new Response(null, {
					status: 307,
					headers: { location: "/elsewhere", "x-request-id": "req_redirect", "retry-after": "5" },
				});
			},
		});
		servers.push(server);
		const { error, facts } = await attempt({}, (target, init) =>
			fetch(`http://127.0.0.1:${server.port}${target.pathname}`, { ...init, tls: undefined }),
		);
		expect(error).toMatchObject({ failure: "policy", unsent: false });
		expect(posts).toBe(1);
		expect(facts.status).toBe(307);
		expect(facts.headers.get("x-request-id")).toBe("req_redirect");
		expect(facts.headers.get("retry-after")).toBe("5");
	});

	test("a DNS failure is unsent and named apart from an unsafe destination", async () => {
		const bounds = uploadBounds("poyo", 1000);
		for (const [lookup, failure] of [
			[async () => Promise.reject(new Error("ENOTFOUND")), "dns"],
			[async () => undefined, "dns"],
			[async () => "10.0.0.8", "destination"],
		] as const) {
			const facts = createUploadFacts();
			const error = await pinUploadPost(endpoint, bounds, { resolve: lookup, facts }).catch(
				(caught: unknown) => caught,
			);
			expect(error).toMatchObject({ failure, unsent: true });
			expect(facts.failure).toBe(failure);
		}
	});

	test("only an expired DNS timer records a DNS bound", async () => {
		const bounds = { ...uploadBounds("poyo", 1000), connectMs: 20 };
		const refused = createUploadFacts();
		const timeout = createUploadFacts();
		for (const [facts, resolve] of [
			[refused, async () => undefined],
			[timeout, () => new Promise<never>(() => {})],
		] as const) {
			await expect(pinUploadPost(endpoint, bounds, { facts, resolve })).rejects.toMatchObject({
				failure: "dns",
				unsent: true,
			});
			expect(facts.requestStartedAt).toBeNull();
			expect(facts.ms).toBeNull();
		}
		expect(refused).toMatchObject({ timeoutKind: null, timeoutMs: null });
		expect(timeout).toMatchObject({ timeoutKind: "dns", timeoutMs: bounds.connectMs });
	});

	test("shutdown aborts the POST at once", async () => {
		const shutdown = new AbortController();
		let aborted = false;
		const pending = attempt(
			{},
			async (_target, init) => {
				init.signal?.addEventListener("abort", () => {
					aborted = true;
				});
				await pull(init);
				queueMicrotask(() => shutdown.abort());
				return hang(init);
			},
			shutdown.signal,
		);
		const started = performance.now();
		const { error, facts } = await pending;
		expect(performance.now() - started).toBeLessThan(5000);
		expect(error).toMatchObject({ failure: "shutdown" });
		expect(facts.failure).toBe("shutdown");
		expect(aborted).toBeTrue();
	});
});

test("a shutdown before the handoff sends nothing and proves the attempt unsent", async () => {
	const shutdown = new AbortController();
	shutdown.abort();
	let sends = 0;
	const { error, facts } = await attempt(
		{},
		async () => {
			sends++;
			return new Response("{}");
		},
		shutdown.signal,
	);
	expect(sends).toBe(0);
	expect(error).toMatchObject({ failure: "shutdown", unsent: true });
	expect(facts).toMatchObject({
		failure: "shutdown",
		unsent: true,
		pulled: false,
		requestStartedAt: null,
		ms: null,
		timeoutKind: null,
	});
});

describe("slow-reader fixture", () => {
	// A loopback server that reads slowly stands in for the provider. It answers once the whole
	// body arrived. Pulls lead the wire by Bun's and the kernel's buffering, which the receipt
	// bound's tail assumes is at most 8 MiB.
	const lead = 8 * 1024 * 1024;
	const size = 24 * 1024 * 1024;
	for (const provider of ["poyo", "toapis"] as const)
		test(`${provider}: pulls lead the reader by at most 8 MiB, and fixed plus tail fits the ceiling`, async () => {
			let received = 0;
			let receivedAtProduced = -1;
			const server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				async fetch(request) {
					const reader = request.body?.getReader();
					for (;;) {
						const chunk = await reader?.read();
						if (!chunk || chunk.done) break;
						received += chunk.value.length;
						await Bun.sleep(1);
					}
					return Response.json({ received });
				},
			});
			servers.push(server);
			const bounds = uploadBounds(provider, size);
			const facts = createUploadFacts();
			const read = await pinUploadPost(endpoint, bounds, {
				resolve,
				facts,
				send: (target, init) =>
					fetch(`http://127.0.0.1:${server.port}${target.pathname}`, { ...init, tls: undefined }),
			});
			let offset = 0;
			const chunk = new Uint8Array(65_536);
			const stream = new ReadableStream<Uint8Array>(
				{
					pull(controller) {
						if (offset >= size) {
							receivedAtProduced = received;
							controller.close();
							return;
						}
						offset += chunk.length;
						controller.enqueue(chunk);
					},
				},
				{ highWaterMark: 0 },
			);
			const response = await read(endpoint, {
				method: "POST",
				headers: { "content-length": String(size) },
				body: stream,
			});
			expect(await response.json()).toEqual({ received: size });
			expect(facts.produced).toBeTrue();
			expect(receivedAtProduced).toBeGreaterThanOrEqual(0);
			expect(size - receivedAtProduced).toBeLessThanOrEqual(lead);
			// The unread tail at 33 kB/s fits the tail the receipt bound allows, and the receipt
			// bound fits inside the ceiling.
			const fixed = provider === "poyo" ? 120_000 : 300_000;
			expect(((size - receivedAtProduced) / 33_000) * 1000).toBeLessThanOrEqual(
				bounds.receiptMs - fixed,
			);
			expect(bounds.receiptMs).toBeLessThan(bounds.ceilingMs);
			expect(facts.receiptMs).not.toBeNull();
		});
});

// The browser fixture routes a pinned POST by its transport options; one it does not recognise
// never reaches the provider fixture, so every browser upload would fail and retry.
test("the browser provider fixture recognises both pinned file POSTs", async () => {
	const seen: [URL, BunFetchRequestInit][] = [];
	const send: Send = async (target, init) => {
		seen.push([target, init]);
		if (init.body instanceof ReadableStream) await pull(init);
		return Response.json({ ok: true });
	};
	const { error } = await attempt({}, send);
	expect(error).toBeNull();
	const pinned = await pinFilePost(
		"https://api.poyo.ai/api/common/upload/stream",
		5000,
		resolve,
		send,
	);
	await pinned("https://api.poyo.ai/api/common/upload/stream", { method: "POST", body: "x" });
	expect(seen.map(([target, init]) => pinnedPostHost(target, init))).toEqual([
		"api.toapis.com",
		"api.poyo.ai",
	]);
});
