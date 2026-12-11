import type { CheckFetch } from "./connection-check";
import {
	lookup,
	type Pin,
	PinError,
	type Resolve,
	registerPin,
	resolvePin,
	type Send,
	transport,
} from "./file-post";

/** SPEC-upload-activity §5 "Timeouts"; see services/file-edit/upload-policy for the values. */
export type UploadPostBounds = {
	readonly connectMs: number;
	readonly stallMs: number;
	readonly receiptMs: number;
	readonly ceilingMs: number;
	readonly idleMs: number;
};

/** How an attempt ended without a complete response, for its retry-table row. */
export type UploadFailure =
	| "dns"
	| "destination"
	| "connect"
	| "stall"
	| "receipt"
	| "ceiling"
	| "reset"
	| "policy"
	| "shutdown";

type TransferTimer = Extract<UploadFailure, "connect" | "stall" | "receipt" | "ceiling">;

/**
 * What one attempt observed, filled as it happens so a failure still reports it. Only numbers,
 * phases and the kept response metadata: never the key, a URL or the request body.
 */
export type UploadFacts = {
	/** UTC epoch milliseconds when the POST was handed to the transport. */
	requestStartedAt: number | null;
	resolveMs: number | null;
	firstPullMs: number | null;
	sendMs: number | null;
	receiptMs: number | null;
	/** The transfer pulled the body at least once. */
	pulled: boolean;
	/** The whole body was produced. */
	produced: boolean;
	status: number | null;
	/** The kept metadata headers, as soon as the response headers arrive. */
	headers: Headers;
	/** The response body as read, at most 64 KiB, for the diagnostics excerpt. */
	body: Uint8Array | null;
	failure: UploadFailure | null;
	/** The transport proved that no request byte left. */
	unsent: boolean;
	/** The timer that fired and its configured duration. */
	timeoutKind: TransferTimer | "dns" | null;
	timeoutMs: number | null;
	/** Milliseconds from handoff to the end of the attempt. */
	ms: number | null;
};

export const createUploadFacts = (): UploadFacts => ({
	requestStartedAt: null,
	resolveMs: null,
	firstPullMs: null,
	sendMs: null,
	receiptMs: null,
	pulled: false,
	produced: false,
	status: null,
	headers: new Headers(),
	body: null,
	failure: null,
	unsent: false,
	timeoutKind: null,
	timeoutMs: null,
	ms: null,
});

export class UploadTransportError extends Error {
	constructor(
		readonly failure: UploadFailure,
		readonly unsent = false,
	) {
		super("Provider transfer unavailable.");
	}
}

const limit = 64 * 1024;
const kept = [
	"retry-after",
	"x-ratelimit-category",
	"x-ratelimit-limit",
	"x-ratelimit-remaining",
	"x-ratelimit-reset",
	"x-request-id",
	"x-trace-id",
	"cf-ray",
	"content-type",
];

/**
 * Failures Bun 1.4.5 reports before any request byte leaves: a refused TCP connect, and a
 * certificate the TLS handshake rejects, before the request head is encrypted. Only the codes
 * upload-connect.test.ts establishes on loopback are here. ECONNRESET is not: it also follows a
 * sent head. Any other connect failure stays uncertain.
 */
export const provenUnsentCodes: ReadonlySet<string> = new Set([
	"ECONNREFUSED",
	"DEPTH_ZERO_SELF_SIGNED_CERT",
	"CERT_HAS_EXPIRED",
	"ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** Responses whose headers arrived before the request body was fully produced. */
const earlyAnswers = new WeakSet<Response>();
/**
 * Whether the pinned transport saw this response's headers before the whole request body was
 * produced. It buffers the response body before resolving, so the caller cannot tell by then.
 */
export const answeredEarly = (response: Response) => earlyAnswers.has(response);

export type UploadPostOptions = {
	readonly resolve?: Resolve;
	readonly send?: Send;
	readonly monotonic?: () => number;
	readonly now?: () => number;
	/** The runtime's shutdown: aborts a POST in flight. */
	readonly signal?: AbortSignal;
	readonly facts?: UploadFacts;
};

/**
 * Pin one upload attempt: resolve the host once and hand back a transport that sends one POST
 * to that address under the four bounds. It rejects with an `UploadTransportError` naming the
 * failure, and fills `facts` as it goes.
 */
export async function pinUploadPost(
	endpoint: string,
	bounds: UploadPostBounds,
	{
		resolve = lookup,
		send = transport,
		monotonic = () => performance.now(),
		now = Date.now,
		signal,
		facts = createUploadFacts(),
	}: UploadPostOptions = {},
): Promise<CheckFetch> {
	const pinned = monotonic();
	const connectBy = pinned + bounds.connectMs;
	const ceilingBy = pinned + bounds.ceilingMs;
	let resolved: Awaited<ReturnType<typeof resolvePin>>;
	try {
		resolved = await resolvePin(endpoint, bounds.connectMs, resolve);
	} catch (error) {
		facts.failure = error instanceof PinError && error.stage === "dns" ? "dns" : "destination";
		if (error instanceof PinError && error.timedOut) {
			facts.timeoutKind = "dns";
			facts.timeoutMs = bounds.connectMs;
		}
		facts.unsent = true;
		throw new UploadTransportError(facts.failure, true);
	} finally {
		facts.resolveMs = Math.round(monotonic() - pinned);
	}
	const { target, hostname } = resolved;
	const pin: Pin = { expired: () => monotonic() >= connectBy, sent: false };
	let used = false;
	const read: CheckFetch = async (url, init) => {
		if (used || url !== endpoint || init.method !== "POST" || pin.expired())
			throw new UploadTransportError("policy", true);
		used = true;
		const controller = new AbortController();
		const stopped = Promise.withResolvers<never>();
		const timers = new Map<TransferTimer, ReturnType<typeof setTimeout>>();
		let started: number | null = null;
		let produced: number | undefined;
		let firstPull: number | undefined;
		const clear = (name: TransferTimer) => clearTimeout(timers.get(name));
		const fail = (failure: TransferTimer | "shutdown", timeoutMs: number | null = null) => {
			if (facts.failure) return;
			facts.failure = failure;
			if (failure !== "shutdown") {
				facts.timeoutKind = failure;
				facts.timeoutMs = timeoutMs;
			}
			for (const timer of timers.values()) clearTimeout(timer);
			controller.abort();
			stopped.reject(new UploadTransportError(failure));
		};
		const arm = (name: TransferTimer, at: number, timeoutMs: number) => {
			clear(name);
			timers.set(
				name,
				setTimeout(() => fail(name, timeoutMs), Math.max(0, at - monotonic())),
			);
		};
		arm("ceiling", ceilingBy, bounds.ceilingMs);
		arm("connect", connectBy, bounds.connectMs);
		const shutdown = () => fail("shutdown");
		if (signal?.aborted) shutdown();
		signal?.addEventListener("abort", shutdown, { once: true });
		// Observe every pull Bun makes of the caller's body without reading ahead of it.
		const source = init.body instanceof ReadableStream ? init.body.getReader() : null;
		// A cancel resolves a pending read as done: that end is not the body produced.
		let cancelled = false;
		const body = source
			? new ReadableStream<Uint8Array>(
					{
						async pull(controller) {
							const time = monotonic();
							if (firstPull === undefined) {
								firstPull = time;
								facts.pulled = true;
								if (started !== null) facts.firstPullMs = Math.round(time - started);
								clear("connect");
							}
							if (produced === undefined) arm("stall", time + bounds.stallMs, bounds.stallMs);
							const chunk = await source.read();
							if (cancelled) return;
							if (chunk.done) {
								produced = monotonic();
								facts.produced = true;
								facts.sendMs = Math.round(produced - firstPull);
								clear("stall");
								arm("receipt", produced + bounds.receiptMs, bounds.receiptMs);
								controller.close();
							} else controller.enqueue(chunk.value);
						},
						cancel(reason) {
							cancelled = true;
							return source.cancel(reason);
						},
					},
					{ highWaterMark: 0 },
				)
			: init.body;
		async function transfer() {
			const headers = new Headers(init.headers);
			headers.set("host", hostname);
			headers.set("accept-encoding", "identity");
			if (pin.expired() || pin.permitted?.() === false)
				throw new UploadTransportError("policy", true);
			// A shutdown that came first leaves the POST unsent.
			if (signal?.aborted) {
				facts.unsent = true;
				throw new UploadTransportError("shutdown", true);
			}
			let response: Response;
			try {
				const request: BunFetchRequestInit = {
					method: "POST",
					headers,
					body,
					credentials: "omit",
					keepalive: false,
					proxy: false,
					// "error" throws before the headers are read; a 3xx is judged below as row 1.
					redirect: "manual",
					decompress: false,
					tls: { serverName: hostname, rejectUnauthorized: true },
					signal: controller.signal,
					timeout: bounds.idleMs,
				};
				pin.sent = true;
				facts.requestStartedAt = now();
				started = monotonic();
				response = await send(target, request);
			} catch (error) {
				if (facts.failure) throw new UploadTransportError(facts.failure);
				const code = (error as { code?: unknown } | null)?.code;
				if (!facts.pulled) {
					const unsent = typeof code === "string" && provenUnsentCodes.has(code);
					facts.failure = "connect";
					facts.unsent = unsent;
					throw new UploadTransportError("connect", unsent);
				}
				facts.failure = "reset";
				throw new UploadTransportError("reset");
			}
			facts.status = response.status;
			for (const name of kept) {
				const value = response.headers.get(name);
				if (value !== null) facts.headers.set(name, value);
			}
			// An early answer stops the body; the receipt bound now covers reading it.
			const early = produced === undefined;
			if (early) {
				clear("stall");
				clear("connect");
				arm("receipt", monotonic() + bounds.receiptMs, bounds.receiptMs);
			}
			const reader = response.body?.getReader();
			const cancel = () => void reader?.cancel().catch(() => {});
			controller.signal.addEventListener("abort", cancel, { once: true });
			try {
				if (
					(response.status >= 300 && response.status < 400) ||
					Number(response.headers.get("content-length")) > limit
				)
					throw new UploadTransportError("policy");
				const sink = new Bun.ArrayBufferSink();
				sink.start();
				let size = 0;
				if (reader)
					for (;;) {
						const chunk = await reader.read().catch(() => {
							throw new UploadTransportError(facts.failure ?? "reset");
						});
						if (chunk.done) break;
						size += chunk.value.length;
						if (size > limit) throw new UploadTransportError("policy");
						sink.write(chunk.value);
					}
				controller.signal.throwIfAborted();
				const bytes = new Uint8Array(sink.end() as ArrayBuffer);
				facts.body = bytes;
				const done = monotonic();
				if (produced !== undefined) facts.receiptMs = Math.round(done - produced);
				const answer = new Response(bytes, { status: response.status, headers: facts.headers });
				if (early) earlyAnswers.add(answer);
				return answer;
			} catch (error) {
				const failure =
					facts.failure ?? (error instanceof UploadTransportError ? error.failure : "reset");
				facts.failure = failure;
				throw new UploadTransportError(failure);
			} finally {
				controller.signal.removeEventListener("abort", cancel);
				cancel();
			}
		}
		try {
			return await Promise.race([transfer(), stopped.promise]);
		} catch (error) {
			const failure =
				facts.failure ?? (error instanceof UploadTransportError ? error.failure : "reset");
			facts.failure = failure;
			throw error instanceof UploadTransportError ? error : new UploadTransportError(failure);
		} finally {
			if (started !== null) facts.ms = Math.round(monotonic() - started);
			for (const timer of timers.values()) clearTimeout(timer);
			signal?.removeEventListener("abort", shutdown);
			controller.abort();
		}
	};
	registerPin(read, pin);
	return read;
}
