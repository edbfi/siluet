import { afterAll, expect, test } from "bun:test";
import type { Network } from "./network";
import { createProviderFetch, type Exchange, TransferError, uploadBounds } from "./provider-fetch";

let answer: (request: Request) => Response | Promise<Response> = () => new Response("ok");
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => answer(request) });
afterAll(() => server.stop(true));

/** Public addresses as Siluet sees them, all leading to the loopback server above. */
const seen: { url: string; init: BunFetchRequestInit }[] = [];
const loopback: Network = {
	resolve: async () => "93.184.216.34",
	request(url, init) {
		seen.push({ url: url.href, init });
		return fetch(new URL(url.pathname + url.search, server.url), { ...init, tls: undefined });
	},
};
const exchanges: Exchange[] = [];
const create = (options: Parameters<typeof createProviderFetch>[0] = {}) =>
	createProviderFetch({ network: loopback, onExchange: (e) => exchanges.push(e), ...options });
const failure = async (work: Promise<unknown>) => {
	const error = await work.catch((e: unknown) => e);
	if (!(error instanceof TransferError)) throw new Error("Expected a transfer error.");
	return { reason: error.reason, unsent: error.unsent };
};
const address = "https://api.example.com/v1/tasks?key=private";

test("a request goes to the checked address under the provider's own name", async () => {
	answer = async (request) =>
		Response.json(
			{ host: request.headers.get("host"), body: await request.text() },
			{ status: 201, headers: { "x-request-id": "abc-1" } },
		);
	const response = await create()(address, {
		method: "POST",
		headers: { authorization: "Bearer private" },
		body: "{}",
	});
	expect(response.status).toBe(201);
	expect(await response.json()).toEqual({ host: "api.example.com", body: "{}" });
	const { url, init } = seen.at(-1) ?? {};
	expect(url).toBe("https://93.184.216.34/v1/tasks?key=private");
	expect(init).toMatchObject({
		redirect: "manual",
		proxy: false,
		credentials: "omit",
		tls: { serverName: "api.example.com", rejectUnauthorized: true },
	});
	const exchange = exchanges.at(-1);
	expect(exchange).toMatchObject({
		method: "POST",
		host: "api.example.com",
		path: "/v1/tasks",
		status: 201,
		requestId: "abc-1",
	});
	expect(JSON.stringify(exchange)).not.toContain("private");
});

test("private addresses, plain HTTP and failed lookups are refused before anything is sent", async () => {
	const before = seen.length;
	const local = create({ network: { ...loopback, resolve: async () => "10.0.0.1" } });
	const missing = create({
		network: {
			...loopback,
			resolve: async () => {
				throw new Error("ENOTFOUND");
			},
		},
	});
	const blocked = { reason: "address", unsent: true } as const;
	expect(await failure(local(address, {}))).toEqual(blocked);
	expect(await failure(create()("http://api.example.com/", {}))).toEqual(blocked);
	expect(await failure(create()("https://127.0.0.1/", {}))).toEqual(blocked);
	expect(await failure(create()("https://user@api.example.com/", {}))).toEqual(blocked);
	expect(await failure(missing(address, {}))).toEqual({ reason: "dns", unsent: true });
	expect(seen).toHaveLength(before);
});

test("a refused connection is known to be unsent, a dropped one is not", async () => {
	const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
	const closed = probe.url;
	await probe.stop(true);
	const refused = create({
		network: { ...loopback, request: (_url, init) => fetch(closed, { ...init, tls: undefined }) },
	});
	expect(await failure(refused(address, { method: "POST", body: "{}" }))).toEqual({
		reason: "connect",
		unsent: true,
	});

	const listener = Bun.listen({
		hostname: "127.0.0.1",
		port: 0,
		socket: { data: (socket) => void socket.terminate() },
	});
	const dropped = create({
		network: {
			...loopback,
			request: (_url, init) =>
				fetch(`http://127.0.0.1:${listener.port}/`, { ...init, tls: undefined }),
		},
	});
	expect(await failure(dropped(address, { method: "POST", body: "{}" }))).toEqual({
		reason: "reset",
		unsent: false,
	});
	listener.stop(true);
});

test("a redirect is not followed and an oversized reply is dropped", async () => {
	answer = () => Response.redirect("https://elsewhere.example.com/", 302);
	expect(await failure(create()(address, {}))).toEqual({ reason: "redirect", unsent: false });
	expect(exchanges.at(-1)).toMatchObject({ status: 302, failure: "redirect" });
	answer = () => new Response(new Uint8Array(4 * 1024 * 1024 + 1));
	expect(await failure(create()(address, {}))).toMatchObject({ reason: "too-large" });
});

const chunks = (count: number, pause = 0) =>
	new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (pause) await Bun.sleep(pause);
			if (count-- > 0) controller.enqueue(new Uint8Array(1000));
			else controller.close();
		},
	});

test("a streamed file reports what was handed over", async () => {
	answer = async (request) => Response.json((await request.arrayBuffer()).byteLength);
	const sent: number[] = [];
	const upload = create({ onSent: (bytes) => sent.push(bytes) });
	const response = await upload(address, { method: "POST", body: chunks(3) });
	expect(await response.json()).toBe(3000);
	expect(sent).toEqual([1000, 2000, 3000]);
});

test("a stalled file, a late reply and a stop each end the request", async () => {
	answer = async (request) => {
		await request.arrayBuffer().catch(() => {});
		await Bun.sleep(300);
		return new Response("late");
	};
	const bounds = { connectMs: 5000, stallMs: 40, replyMs: 40 };
	expect(
		await failure(create({ bounds })(address, { method: "POST", body: chunks(3, 200) })),
	).toEqual({ reason: "stall", unsent: false });
	expect(await failure(create({ bounds })(address, { method: "POST", body: "{}" }))).toEqual({
		reason: "reply",
		unsent: false,
	});
	const stop = new AbortController();
	const pending = failure(create({ signal: stop.signal })(address, {}));
	await Bun.sleep(20);
	stop.abort();
	expect(await pending).toEqual({ reason: "stopped", unsent: false });
	expect(await failure(create({ signal: stop.signal })(address, {}))).toEqual({
		reason: "stopped",
		unsent: true,
	});
});

test("a larger file gets more time for its reply, up to what buffers can hold", () => {
	const reply = (size: number) => uploadBounds(size).replyMs;
	expect(reply(0)).toBe(60_000);
	expect(reply(3_300_000)).toBe(160_000);
	expect(reply(8 * 1024 * 1024)).toBe(reply(500_000_000));
});
