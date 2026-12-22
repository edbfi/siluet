import type { Transport } from "../../src/lib/server/services/gallery/download";
import { pinnedAddress } from "./pinned-post";
import { fetchSeedanceFixture } from "./seedance-preload";

const video = `https://${pinnedAddress}/result/video?signature=derived-private`;

function refuse(): never {
	throw new Error("Unexpected Seedance fixture transfer.");
}

function exact(value: unknown, fields: Record<string, unknown>) {
	return (
		!!value &&
		typeof value === "object" &&
		Object.getPrototypeOf(value) === Object.prototype &&
		Reflect.ownKeys(value).length === Object.keys(fields).length &&
		Object.entries(fields).every(
			([key, expected]) => Object.getOwnPropertyDescriptor(value, key)?.value === expected,
		)
	);
}

export function seedanceMedia(shutdown: AbortSignal): Transport {
	return {
		async resolve() {
			return refuse();
		},
		async request(url, init) {
			const { signal, headers, tls } = init;
			if (
				Object.getPrototypeOf(url) !== URL.prototype ||
				Reflect.ownKeys(url).length ||
				url.href !== video ||
				!(signal instanceof AbortSignal) ||
				!exact(init, {
					redirect: "manual",
					credentials: "omit",
					keepalive: false,
					proxy: false,
					decompress: false,
					signal,
					headers,
					tls,
				}) ||
				!exact(headers, { host: pinnedAddress, "accept-encoding": "identity" }) ||
				!exact(tls, { serverName: pinnedAddress, rejectUnauthorized: true }) ||
				shutdown.aborted ||
				signal.aborted
			)
				refuse();
			// The preload rewrites the destination. Never forward the original Host or TLS options.
			const response = await fetchSeedanceFixture(video, {
				method: "GET",
				redirect: "manual",
				credentials: "omit",
				keepalive: false,
				proxy: false,
				decompress: false,
				headers: { "accept-encoding": "identity" },
				signal,
			});
			if (
				shutdown.aborted ||
				signal.aborted ||
				response.redirected ||
				response.type === "opaqueredirect" ||
				(response.status >= 300 && response.status < 400)
			) {
				await response.body?.cancel().catch(() => {});
				refuse();
			}
			return response;
		},
	};
}
