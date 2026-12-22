import {
	isTaskId,
	statusTimeoutMs,
	submitTimeoutMs,
} from "../../src/lib/server/providers/image-job";
import type { Transport } from "../../src/lib/server/services/gallery/download";
import { pinnedAddress } from "./pinned-post";

const route = "https://api.toapis.com/v1/videos/generations";

export function pairTransport(read: (url: string, init: BunFetchRequestInit) => Promise<Response>) {
	async function request(url: string, init: BunFetchRequestInit) {
		const signal =
			init.signal ??
			AbortSignal.timeout(init.method === "POST" ? submitTimeoutMs : statusTimeoutMs);
		return read(url, {
			...init,
			credentials: "omit",
			redirect: init.redirect === "manual" ? "manual" : "error",
			signal,
		});
	}

	// Only the disposable qualification build supplies these callbacks to the adapter.
	const callbacks = {
		respond(body: unknown) {
			return request(route, {
				method: "POST",
				headers: { Accept: "application/json", "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
		},
		async status(taskId: string) {
			if (!isTaskId(taskId)) throw new Error("Unexpected fixture task ID.");
			return request(`${route}/${taskId}`, {
				method: "GET",
				headers: { Accept: "application/json" },
			});
		},
	};

	// mediaResponse bypasses DNS for these literal addresses. Never resolve a replacement host.
	const media: Transport = {
		async resolve() {
			throw new Error("Unexpected pair fixture DNS lookup.");
		},
		async request(url, init) {
			const task = url.searchParams.get("task");
			const base = `https://${pinnedAddress}/result`;
			const headers = new Headers(init.headers);
			if (
				!isTaskId(task) ||
				(url.href !== `${base}/video?task=${task}` && url.href !== `${base}/image?task=${task}`) ||
				(init.method ?? "GET") !== "GET" ||
				init.body != null ||
				init.credentials !== "omit" ||
				init.proxy !== false ||
				headers.get("host") !== pinnedAddress ||
				headers.get("accept-encoding") !== "identity" ||
				[...headers.keys()].length !== 2
			)
				throw new Error("Unexpected pair fixture media request.");
			return request(url.href, { ...init, method: "GET", redirect: "manual" });
		},
	};

	return { callbacks, media };
}

export const { callbacks: happyWanPairCallbacks, media: happyWanPairMedia } = pairTransport(
	(url, init) => {
		const read = globalThis.fetch;
		if (Reflect.get(globalThis, Symbol.for("siluet.fixture.fetch")) !== read)
			throw new Error("Missing provider fixture transport.");
		return read(url, init);
	},
);
