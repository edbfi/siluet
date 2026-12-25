import { type Network, network, pin, pinnedInit } from "./network";

const maxRedirects = 5;
const headersMs = 30_000;

export class DownloadError extends Error {
	constructor(
		readonly reason: "unreachable" | "refused" | "redirect",
		readonly status?: number,
	) {
		super(`The file could not be downloaded${status ? ` (HTTP ${status})` : ""}.`);
	}
}

/**
 * Open a result link. Every address on the way must be public. The caller reads the body, limits its
 * size and time, and compares it with `size` when the server gave one.
 */
export async function openDownload(
	link: string,
	{ signal, network: net = network }: { signal?: AbortSignal; network?: Network } = {},
) {
	const stop = new AbortController();
	const timer = setTimeout(() => stop.abort(), headersMs);
	const combined = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
	try {
		let url = new URL(link);
		for (let hop = 0; ; hop++) {
			const pinned = await pin(url, net);
			combined.throwIfAborted();
			const response = await net.request(pinned.target, {
				...pinnedInit(pinned),
				headers: { host: pinned.host, "accept-encoding": "identity" },
				signal: combined,
			});
			if (response.status === 200 && response.body) {
				const encoding = response.headers.get("content-encoding");
				const length = response.headers.get("content-length");
				if (!encoding || encoding.toLowerCase() === "identity")
					return {
						body: response.body,
						size: length && /^\d+$/.test(length) ? Number(length) : null,
					};
			}
			void response.body?.cancel().catch(() => {});
			const next = response.headers.get("location");
			if (![301, 302, 303, 307, 308].includes(response.status))
				throw new DownloadError("refused", response.status);
			if (!next || hop === maxRedirects) throw new DownloadError("redirect");
			url = new URL(next, url);
		}
	} catch (error) {
		signal?.throwIfAborted();
		if (error instanceof DownloadError) throw error;
		throw new DownloadError("unreachable");
	} finally {
		clearTimeout(timer);
	}
}
