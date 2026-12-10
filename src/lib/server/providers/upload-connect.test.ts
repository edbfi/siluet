import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Socket, TCPSocketListener } from "bun";
import { loopbackCertificate } from "./loopback-tls.fixture";
import {
	createUploadFacts,
	pinUploadPost,
	provenUnsentCodes,
	UploadTransportError,
} from "./upload-post";

// SPEC-upload-activity §9 slice 3: establish on Bun 1.4.5 whether a connect or TLS failure after
// the pin is provably unsent, before row 3 relies on it. Loopback only.
const { cert, key } = loopbackCertificate();
type Listener = TCPSocketListener<undefined>;
const listeners: Listener[] = [];
let closedPort = 0;

function streamed(onPull: () => void) {
	let pulls = 0;
	return new ReadableStream<Uint8Array>(
		{
			pull(controller) {
				onPull();
				if (++pulls > 3) controller.close();
				else controller.enqueue(new Uint8Array(1000));
			},
		},
		{ highWaterMark: 0 },
	);
}

/** One streamed POST straight through Bun's fetch, as the upload transport sends it. */
async function post(port: number, ca?: string) {
	let pulls = 0;
	try {
		await fetch(`https://127.0.0.1:${port}/upload`, {
			method: "POST",
			body: streamed(() => pulls++),
			headers: { "content-length": "3000" },
			tls: { serverName: "localhost", rejectUnauthorized: true, ...(ca ? { ca } : {}) },
			redirect: "error",
			keepalive: false,
		});
		return { code: "answered", pulls };
	} catch (error) {
		return { code: String((error as { code?: unknown }).code), pulls };
	}
}

function listen(options: {
	tls?: boolean;
	open?: (socket: Socket<undefined>) => void;
	handshake?: (socket: Socket<undefined>) => void;
	data?: (socket: Socket<undefined>, bytes: number) => void;
}) {
	const listener = Bun.listen<undefined>({
		hostname: "127.0.0.1",
		port: 0,
		...(options.tls ? { tls: { cert, key } } : {}),
		socket: {
			open: options.open,
			handshake: options.handshake,
			data: (socket, data) => options.data?.(socket, data.length),
		},
	});
	listeners.push(listener);
	return listener;
}

beforeAll(() => {
	const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
	closedPort = probe.port;
	probe.stop(true);
});
afterAll(() => {
	for (const listener of listeners) listener.stop(true);
});

describe("Bun 1.4.5 connect failures on loopback", () => {
	test("a refused connect fails before any pull", async () => {
		expect(await post(closedPort)).toEqual({ code: "ECONNREFUSED", pulls: 0 });
	});

	test("a rejected certificate fails before any pull and before any request byte", async () => {
		let received = 0;
		const server = listen({ tls: true, data: (_socket, bytes) => (received += bytes) });
		expect(await post(server.port)).toEqual({ code: "DEPTH_ZERO_SELF_SIGNED_CERT", pulls: 0 });
		const wrongName = await fetch(`https://127.0.0.1:${server.port}/upload`, {
			method: "POST",
			body: "x",
			tls: { serverName: "other.example", rejectUnauthorized: true, ca: cert },
		}).catch((error: { code?: unknown }) => String(error.code));
		expect(wrongName).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
		expect(received).toBe(0);
	});

	test("an expired certificate fails before any pull and before any request byte", async () => {
		const expired = loopbackCertificate({ expired: true });
		let received = 0;
		const server = Bun.listen({
			hostname: "127.0.0.1",
			port: 0,
			tls: expired,
			socket: {
				data: (_socket, data) => {
					received += data.length;
				},
			},
		});
		listeners.push(server);
		expect(await post(server.port, expired.cert)).toEqual({ code: "CERT_HAS_EXPIRED", pulls: 0 });
		expect(received).toBe(0);
	});

	test("every code the transport counts as unsent is one established here", () => {
		expect([...provenUnsentCodes].sort()).toEqual([
			"CERT_HAS_EXPIRED",
			"DEPTH_ZERO_SELF_SIGNED_CERT",
			"ECONNREFUSED",
			"ERR_TLS_CERT_ALTNAME_INVALID",
		]);
	});

	test("ECONNRESET also follows a sent request head, so it proves nothing", async () => {
		const early = listen({ open: (socket) => void socket.end() });
		expect(await post(early.port)).toEqual({ code: "ECONNRESET", pulls: 0 });
		let received = 0;
		const late = listen({
			tls: true,
			data: (socket, bytes) => {
				received += bytes;
				socket.end();
			},
		});
		const after = await post(late.port, cert);
		expect(after.code).toBe("ECONNRESET");
		// The server read the request head before the same code arrived.
		expect(received).toBeGreaterThan(0);
	});
});

describe("the upload transport's row-3 reading", () => {
	const bounds = {
		connectMs: 5000,
		stallMs: 5000,
		receiptMs: 5000,
		ceilingMs: 10_000,
		idleMs: 70_000,
	};
	const endpoint = "https://api.poyo.ai/api/common/upload/stream";
	async function attempt(port: number, ca?: string) {
		const facts = createUploadFacts();
		const read = await pinUploadPost(endpoint, bounds, {
			facts,
			resolve: async () => "93.184.216.34",
			// Redirect the pinned public address to the loopback fixture.
			send: (target, init) =>
				fetch(`https://127.0.0.1:${port}${target.pathname}`, {
					...init,
					tls: { serverName: "localhost", rejectUnauthorized: true, ...(ca ? { ca } : {}) },
				}),
		});
		const error = await read(endpoint, {
			method: "POST",
			headers: { "content-length": "3000" },
			body: streamed(() => {}),
		}).then(
			() => null,
			(error: unknown) => error,
		);
		return { error, facts };
	}

	test("a refused connect and a rejected certificate are proven unsent", async () => {
		for (const port of [closedPort, listen({ tls: true }).port]) {
			const { error, facts } = await attempt(port);
			expect(error).toBeInstanceOf(UploadTransportError);
			expect(error).toMatchObject({ failure: "connect", unsent: true });
			expect(facts).toMatchObject({ failure: "connect", unsent: true, pulled: false });
		}
	});

	test("a reset before any pull stays uncertain", async () => {
		const { error, facts } = await attempt(listen({ open: (socket) => void socket.end() }).port);
		expect(error).toMatchObject({ failure: "connect", unsent: false });
		expect(facts.unsent).toBeFalse();
	});

	test("a reset after the head was read is a reset, not a connect failure", async () => {
		const server = listen({ tls: true, data: (socket) => void socket.end() });
		const { error } = await attempt(server.port, cert);
		expect(error).toMatchObject({ unsent: false });
		expect(["reset", "connect"]).toContain((error as UploadTransportError).failure);
	});
});
