import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { type GalleryProfile, standardProfile } from "../../../shared/gallery/limits";
import { parseReferenceUrl } from "../../../shared/image-studio/references";

/** The largest image the standard profile accepts. */
export const encodedLimit = standardProfile.bytes;
const invalid = () => new Error("Could not retrieve the image.");

export class EncodedImageTooLarge extends Error {
	constructor() {
		super("Could not retrieve the image.");
	}
}

export type Transport = {
	resolve: (hostname: string) => Promise<string>;
	request: (url: URL, init: BunFetchRequestInit) => Promise<Response>;
};

export const direct: Transport = {
	resolve: async (hostname) => (await lookup(hostname)).address,
	request: (url, init) => fetch(url, init),
};

async function readImage(response: Response, limit: number, mime?: string) {
	const length = response.headers.get("content-length");
	const encoding = response.headers.get("content-encoding");
	// A delivery host may omit the type or label a file as binary. Gallery verifies the
	// encoded format and dimensions before publishing either member of a set.
	const declaredMime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
	const genericMime =
		!declaredMime ||
		declaredMime === "application/octet-stream" ||
		declaredMime === "binary/octet-stream";
	if (
		response.status !== 200 ||
		(mime !== undefined && !genericMime && declaredMime !== mime) ||
		(encoding && encoding.toLowerCase() !== "identity") ||
		(length !== null && !/^\d+$/.test(length)) ||
		!response.body
	) {
		await response.body?.cancel();
		throw invalid();
	}
	if (length !== null && Number(length) > limit) {
		await response.body.cancel();
		throw new EncodedImageTooLarge();
	}
	const reader = response.body.getReader();
	try {
		return length === null
			? await readUndeclared(reader, limit)
			: await readDeclared(reader, Number(length));
	} finally {
		await reader.cancel();
	}
}

type ByteReader = ReadableStreamDefaultReader<Uint8Array>;

function reclaimOnLargeTransfer(total: number, next: number) {
	// Two finished 8K reads can leave 514 MiB awaiting collection. Reclaim them and
	// spent chunks once on a large transfer, before both downloads reach verification.
	if (total <= encodedLimit && next > encodedLimit) Bun.gc(true);
}

/** A declared length sizes the buffer once; the body must fill it exactly. */
async function readDeclared(reader: ByteReader, declared: number) {
	const buffer = Buffer.allocUnsafe(declared);
	let total = 0;
	while (true) {
		const chunk = await reader.read();
		if (chunk.done) break;
		const next = total + chunk.value.byteLength;
		if (next > declared) throw invalid();
		reclaimOnLargeTransfer(total, next);
		buffer.set(chunk.value, total);
		total = next;
	}
	if (total === 0 || total !== declared) throw invalid();
	return buffer;
}

/** Only an undeclared body grows a sink, up to the encoded limit. */
async function readUndeclared(reader: ByteReader, limit: number) {
	const sink = new Bun.ArrayBufferSink();
	sink.start({});
	let total = 0;
	while (true) {
		const chunk = await reader.read();
		if (chunk.done) break;
		const next = total + chunk.value.byteLength;
		if (next > limit) throw new EncodedImageTooLarge();
		reclaimOnLargeTransfer(total, next);
		sink.write(chunk.value);
		total = next;
	}
	if (total === 0) throw invalid();
	const bytes = sink.end();
	return bytes instanceof ArrayBuffer
		? Buffer.from(bytes)
		: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export class DeliveryUnavailable extends Error {}
export class DeliveryStopped extends Error {}

/**
 * The provider's link failed the URL and address policy before any request: not HTTPS, or not a
 * public host or address. A later hop crossing a reserved pair destination is also
 * terminal. Other rejected redirects are ordinary transfer failures.
 */
export class DeliveryPolicyError extends Error {
	constructor() {
		super("Could not retrieve the image.");
	}
}

type OutputPolicy = {
	reserveDestination?: (url: string) => boolean;
	distinctOutput?: (url: string) => boolean;
	onInputRedirect?: (chain: readonly string[], role: "primary" | "alternate") => Promise<void>;
};

export async function mediaResponse(
	source: string,
	transport: Transport,
	signal: AbortSignal,
	stopped?: () => Promise<boolean>,
	distinctOutput?: OutputPolicy["distinctOutput"],
	onInputRedirect?: (chain: readonly string[]) => Promise<void>,
	reserveDestination?: OutputPolicy["reserveDestination"],
) {
	let url: URL;
	try {
		url = new URL(source);
	} catch {
		throw new DeliveryPolicyError();
	}
	const chain: string[] = [];
	for (let redirects = 0; ; redirects++) {
		const refuse = () => (redirects === 0 ? new DeliveryPolicyError() : invalid());
		// Even an HTTP Location or a redirect beyond the hop limit reveals
		// where every preceding link in this chain sends the creator.
		if (distinctOutput && !distinctOutput(url.href)) {
			if (chain.length) await onInputRedirect?.(chain);
			throw refuse();
		}
		if (redirects > 5 || url.protocol !== "https:" || !parseReferenceUrl(url.href)) throw refuse();
		const hostname = url.hostname.replace(/^\[|\]$/g, "");
		let address = hostname;
		const lookup = !isIP(hostname);
		if (lookup || reserveDestination) {
			signal.throwIfAborted();
			if (stopped && (await stopped())) throw new DeliveryStopped();
			signal.throwIfAborted();
			if (reserveDestination && !reserveDestination(url.href)) throw new DeliveryPolicyError();
		}
		if (lookup) {
			address = await transport.resolve(hostname).catch(() => {
				throw new DeliveryUnavailable();
			});
		}
		const family = isIP(address);
		const literal = family === 6 ? `[${address}]` : address;
		if (!family || !parseReferenceUrl(`https://${literal}/`)) throw refuse();
		// A Refresh or the deadline can invalidate a result during DNS, redirects or fallback.
		signal.throwIfAborted();
		if (stopped && (await stopped())) throw new DeliveryStopped();
		signal.throwIfAborted();
		// Bun dials the numeric URL and uses serverName for SNI and certificate checks.
		// https://bun.com/docs/runtime/networking/fetch#connecting-to-a-specific-address
		const target = new URL(url);
		target.hostname = literal;
		const response = await transport
			.request(target, {
				redirect: "manual",
				credentials: "omit",
				keepalive: false,
				proxy: false,
				decompress: false,
				headers: { host: url.host, "accept-encoding": "identity" },
				tls: { serverName: hostname, rejectUnauthorized: true },
				signal,
			})
			.catch(() => {
				throw new DeliveryUnavailable();
			});
		if (![301, 302, 303, 307, 308].includes(response.status)) {
			if (response.status >= 300 && response.status < 400) {
				void response.body?.cancel().catch(() => {});
				throw invalid();
			}
			return response;
		}
		void response.body?.cancel().catch(() => {});
		const location = response.headers.get("location");
		if (!location) throw invalid();
		if (onInputRedirect) chain.push(url.href);
		url = new URL(location, url);
	}
}

/**
 * The standard profile's two deadlines, as video's: headers within 30 s, so a dead host fails
 * fast, and the whole body within 75 s, which keeps today's floor of 32 MiB in 30 s at 80 MiB.
 */
export const imageDeadlines = {
	headersMs: standardProfile.headersMs,
	totalMs: standardProfile.totalMs,
};

/**
 * Download one image within `profile`'s bytes and deadlines. A caller `signal` (shutdown) aborts
 * the transfer.
 */
export async function downloadImage(
	source: string,
	transport = direct,
	signal?: AbortSignal,
	profile: Pick<GalleryProfile, "bytes" | "headersMs" | "totalMs"> = standardProfile,
	mime?: string,
	stopped?: () => Promise<boolean>,
) {
	const controller = new AbortController();
	const deadline = Promise.withResolvers<never>();
	const stop = (error: Error) => {
		controller.abort();
		deadline.reject(error);
	};
	const total = setTimeout(() => stop(invalid()), profile.totalMs);
	const headers = setTimeout(() => stop(invalid()), profile.headersMs);
	const cancel = () => stop(signal?.reason ?? new Error("The image transfer was aborted."));
	signal?.addEventListener("abort", cancel, { once: true });
	try {
		signal?.throwIfAborted();
		return await Promise.race([
			mediaResponse(source, transport, controller.signal, stopped).then((response) => {
				clearTimeout(headers);
				return readImage(response, profile.bytes, mime);
			}),
			deadline.promise,
		]);
	} finally {
		clearTimeout(headers);
		clearTimeout(total);
		signal?.removeEventListener("abort", cancel);
	}
}

async function headers(
	url: string,
	transport: Transport,
	signal: AbortSignal,
	stopped?: () => Promise<boolean>,
	{ distinctOutput, onInputRedirect, reserveDestination }: OutputPolicy = {},
	role: "primary" | "alternate" = "primary",
) {
	const timeout = Promise.withResolvers<never>();
	// A header timeout during exclusion storage cannot turn a refusal
	// into an unavailable primary and authorize a second download.
	let refused = false;
	const abort = () => timeout.reject(refused ? invalid() : new DeliveryUnavailable());
	signal.addEventListener("abort", abort, { once: true });
	try {
		signal.throwIfAborted();
		const pending = mediaResponse(
			url,
			transport,
			signal,
			stopped,
			distinctOutput,
			onInputRedirect &&
				((chain) => {
					refused = true;
					return onInputRedirect(chain, role);
				}),
			reserveDestination,
		).then((response) => {
			if (signal.aborted) void response.body?.cancel().catch(() => {});
			signal.throwIfAborted();
			return response;
		});
		const response = await Promise.race([pending, timeout.promise]);
		if (!response.ok) {
			void response.body?.cancel().catch(() => {});
			throw new DeliveryUnavailable();
		}
		return response;
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

/** Only an unavailable primary delivery can trigger the approved second URL. */
export async function deliveryResponse(
	source: { url: string; fallback?: string | null } & OutputPolicy,
	transport: Transport,
	budget: AbortSignal,
	primaryHeadersMs = 30_000,
	stopped?: () => Promise<boolean>,
) {
	if (source.fallback) {
		const deadline = AbortSignal.timeout(primaryHeadersMs);
		const headerController = new AbortController();
		const stop = () => headerController.abort();
		deadline.addEventListener("abort", stop, { once: true });
		try {
			return await headers(
				source.url,
				transport,
				AbortSignal.any([budget, headerController.signal]),
				stopped,
				source,
			);
		} catch (error) {
			if (!(error instanceof DeliveryUnavailable)) throw error;
			budget.throwIfAborted();
			return await headers(source.fallback, transport, budget, stopped, source, "alternate");
		} finally {
			deadline.removeEventListener("abort", stop);
		}
	}
	return headers(source.url, transport, budget, stopped, source);
}
