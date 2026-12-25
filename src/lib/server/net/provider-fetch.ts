import type { DriverContext } from "../../core/driver";
import { BodyLimitError, readBounded } from "../http/read-bounded";
import { BlockedAddress, type Network, network, pin, pinnedInit } from "./network";

const maxReplyBytes = 4 * 1024 * 1024;

export type Bounds = {
	/** From the start until the provider takes the first byte. */
	connectMs: number;
	/** Between two parts of the request body. */
	stallMs: number;
	/** From the last byte sent until the whole reply is read. */
	replyMs: number;
};
export const requestBounds: Bounds = { connectMs: 30_000, stallMs: 30_000, replyMs: 60_000 };

/** Bounds for a file: the tail still in buffers when the body ends may leave at only 33 kB/s. */
export function uploadBounds(size: number): Bounds {
	const tail = Math.min(size, 8 * 1024 * 1024);
	return { ...requestBounds, stallMs: 60_000, replyMs: 60_000 + Math.ceil(tail / 33) };
}

export type FailureReason =
	| "address"
	| "dns"
	| "connect"
	| "stall"
	| "reply"
	| "reset"
	| "redirect"
	| "too-large"
	| "stopped";

export class TransferError extends Error {
	constructor(
		readonly reason: FailureReason,
		/** No part of the request left this computer. */
		readonly unsent: boolean,
	) {
		super(`The provider could not be reached (${reason}).`);
	}
}

/** One finished exchange, without its key, body or query string. */
export type Exchange = {
	method: string;
	host: string;
	path: string;
	ms: number;
	status?: number;
	/** The provider's own reference for the request. */
	requestId?: string;
	failure?: FailureReason;
	unsent?: boolean;
};

const requestIdHeaders = ["x-request-id", "x-trace-id", "cf-ray"];
function requestId(headers: Headers) {
	for (const name of requestIdHeaders) {
		const value = headers.get(name);
		if (value && /^[\w.:-]{1,128}$/.test(value)) return value;
	}
}

/**
 * The `fetch` a driver receives. It reaches only public HTTPS addresses, never follows a redirect,
 * never repeats a request, and reads the whole reply before it returns.
 */
export function createProviderFetch({
	bounds = requestBounds,
	maxBytes = maxReplyBytes,
	network: net = network,
	signal,
	onSent,
	onExchange,
}: {
	bounds?: Bounds;
	/** The largest reply that is read. */
	maxBytes?: number;
	network?: Network;
	signal?: AbortSignal;
	/** Bytes of a streamed body handed over so far. It runs a little ahead of the wire. */
	onSent?: (bytes: number) => void;
	onExchange?: (exchange: Exchange) => void;
} = {}): DriverContext["fetch"] {
	return async (address, init) => {
		const url = new URL(address);
		const started = performance.now();
		const seen: Partial<Exchange> = {};
		const stop = new AbortController();
		let reason: FailureReason | undefined;
		let handedOver = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const fail = (why: FailureReason) => {
			reason ??= why;
			stop.abort();
		};
		const limit = (why: FailureReason, ms: number) => {
			clearTimeout(timer);
			timer = setTimeout(() => fail(why), ms);
		};
		const stopped = () => fail("stopped");
		const signals = [signal, init.signal].filter((s) => s instanceof AbortSignal);
		for (const s of signals) s.addEventListener("abort", stopped, { once: true });
		if (signals.some((s) => s.aborted)) stopped();

		/** Pass the body on as the connection asks for it, and note what goes. */
		function watched(source: ReadableStream<Uint8Array>) {
			const reader = source.getReader();
			let sent = 0;
			return new ReadableStream<Uint8Array>(
				{
					async pull(controller) {
						limit("stall", bounds.stallMs);
						const chunk = await reader.read();
						if (chunk.done) {
							limit("reply", bounds.replyMs);
							controller.close();
							return;
						}
						sent += chunk.value.byteLength;
						onSent?.(sent);
						controller.enqueue(chunk.value);
					},
					cancel: (why) => reader.cancel(why),
				},
				{ highWaterMark: 0 },
			);
		}

		async function send() {
			limit("dns", bounds.connectMs);
			const aborted = new Promise<never>((_, reject) => {
				const abort = () => reject(new Error("Stopped."));
				if (stop.signal.aborted) abort();
				stop.signal.addEventListener("abort", abort, { once: true });
			});
			const pinned = await Promise.race([pin(url, net), aborted]);
			const headers = new Headers(init.headers);
			headers.set("host", pinned.host);
			headers.set("accept-encoding", "identity");
			const streamed = init.body instanceof ReadableStream;
			if (streamed) limit("connect", bounds.connectMs);
			else limit("reply", bounds.replyMs);
			stop.signal.throwIfAborted();
			handedOver = true;
			const response = await net.request(pinned.target, {
				...pinnedInit(pinned),
				method: init.method,
				headers,
				body: streamed ? watched(init.body as ReadableStream<Uint8Array>) : init.body,
				signal: stop.signal,
				// The limits above decide, not the socket's own idle timeout.
				timeout: false,
			});
			seen.status = response.status;
			seen.requestId = requestId(response.headers);
			// An early answer ends the body, so only the reply is still awaited.
			limit("reply", bounds.replyMs);
			if (response.status >= 300 && response.status < 400) {
				void response.body?.cancel().catch(() => {});
				fail("redirect");
			}
			stop.signal.throwIfAborted();
			const bytes = response.body
				? await readBounded(response.body, maxBytes, undefined, stop.signal)
				: null;
			return new Response(bytes, { status: response.status, headers: response.headers });
		}

		try {
			return await send();
		} catch (error) {
			const refused = (error as { code?: unknown } | null)?.code === "ECONNREFUSED";
			seen.failure =
				reason ??
				(error instanceof BlockedAddress
					? "address"
					: error instanceof BodyLimitError
						? "too-large"
						: !handedOver
							? "dns"
							: refused
								? "connect"
								: "reset");
			seen.unsent = !handedOver || refused;
			throw new TransferError(seen.failure, seen.unsent);
		} finally {
			clearTimeout(timer);
			for (const s of signals) s.removeEventListener("abort", stopped);
			stop.abort();
			onExchange?.({
				method: init.method ?? "GET",
				host: url.host,
				path: url.pathname,
				ms: Math.round(performance.now() - started),
				...seen,
			});
		}
	};
}
