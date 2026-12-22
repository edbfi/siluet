import { createRequire, syncBuiltinESMExports } from "node:module";
import { pinnedAddress, pinnedPostHost, pinnedUploadHosts } from "./pinned-post";

// Bun preloads this module only in the fixture launcher and its built server.
const fixtureOrigin = process.env.SILUET_TEST_PROVIDER_ORIGIN;
const endpoints = new Map([
	["https://api.poyo.ai/api/user/balance", "/poyo/balance"],
	["https://api.toapis.com/v1/models?type=video", "/toapis/video-models"],
	["https://api.toapis.com/v1/models?type=image", "/toapis/models"],
]);

if (!fixtureOrigin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(fixtureOrigin))
	throw new Error("Missing loopback provider fixture origin.");

const fixtureTime = process.env.SILUET_TEST_PROVIDER_TIME;
const fixedTime = process.env.SILUET_TEST_PROVIDER_FIXED_TIME;
if (fixedTime !== undefined) {
	Date.now = () => Number(fixedTime);
} else if (fixtureTime !== undefined) {
	const systemTime = Date.now.bind(Date);
	const offset = Number(fixtureTime) - systemTime();
	Date.now = () => systemTime() + offset;
}

// Requests to the fixture skip HTTP_PROXY, so a configured proxy never sees them.
// Record each server DNS resolution attempt as `/dns/<host>`, bypassing the proxy below.
const direct = globalThis.fetch;
const record = (hostname: string) =>
	direct(new URL(`/dns/${encodeURIComponent(hostname)}`, fixtureOrigin), {
		method: "POST",
		proxy: false,
	});

// File POSTs connect to a pinned numeric address carrying the original TLS and Host
// identity. Resolve only the two upload hosts, to a public documentation address.
Bun.dns.lookup = async (hostname) => {
	await record(hostname);
	if (!pinnedUploadHosts.has(hostname)) throw new Error("Unexpected fixture DNS lookup");
	return [{ address: pinnedAddress, family: 4, ttl: 30 }];
};

// Gallery downloads resolve through node:dns/promises; record those attempts too.
const dnsPromises = createRequire(import.meta.url)("node:dns/promises");
dnsPromises.lookup = async (hostname: string) => {
	await record(hostname);
	if (hostname !== pinnedAddress) throw new Error("Unexpected Gallery fixture DNS lookup");
	return { address: pinnedAddress, family: 4 };
};
syncBuiltinESMExports();

globalThis.fetch = new Proxy(globalThis.fetch, {
	async apply(read: typeof fetch, _receiver, [input, init]: Parameters<typeof fetch>) {
		const url = new URL(input instanceof Request ? input.url : input);
		const host = pinnedPostHost(url, init);
		if (host) url.hostname = host;
		let path = endpoints.get(url.href);
		if (url.href === "https://api.poyo.ai/api/common/upload/stream") path = "/poyo/upload";
		if (url.href === "https://api.toapis.com/v1/uploads/images") path = "/toapis/upload";
		if (url.href === "https://api.toapis.com/v1/uploads/audios") path = "/toapis/audio-upload";
		if (url.href === "https://api.toapis.com/v1/uploads/videos") path = "/toapis/video-upload";
		if (url.origin === "https://api.poyo.ai") {
			if (url.pathname === "/api/generate/submit") path = "/poyo/submit";
			if (url.pathname.startsWith("/api/generate/status/"))
				path = url.pathname.replace("/api/generate/status/", "/poyo/status/");
		}
		if (url.origin === "https://toapis.com") {
			if (url.pathname.startsWith("/v1/videos/generations/"))
				path = url.pathname.replace("/v1/videos/generations/", "/legacy-toapis/video-status/");
			if (url.pathname.startsWith("/v1/images/generations/"))
				path = url.pathname.replace("/v1/images/generations/", "/legacy-toapis/status/");
		}
		if (url.origin === "https://api.toapis.com") {
			if (url.pathname === "/v1/videos/generations") path = "/toapis/video-submit";
			if (url.pathname.startsWith("/v1/videos/generations/"))
				path = url.pathname.replace("/v1/videos/generations/", "/toapis/video-status/");
			if (url.pathname === "/v1/images/generations") path = "/toapis/submit";
			if (url.pathname.startsWith("/v1/images/generations/"))
				path = url.pathname.replace("/v1/images/generations/", "/toapis/status/");
		}
		if (url.origin === "https://93.184.216.34" && url.pathname === "/result/video")
			path = url.searchParams.has("task") ? `/media/video${url.search}` : "/media/video";
		// The query reaches the fixture, so one fixture can serve each job its own image.
		if (url.origin === "https://93.184.216.34" && url.pathname === "/result/image")
			path = `/media/image${url.search}`;
		if (
			url.origin === "https://93.184.216.34" &&
			(url.pathname.startsWith("/result/kling-set/") ||
				url.pathname.startsWith("/result/ideogram-set/") ||
				url.pathname.startsWith("/result/per-image-set/") ||
				url.pathname.startsWith("/result/gpt-set/") ||
				url.pathname.startsWith("/result/kling-images/") ||
				url.pathname.startsWith("/result/seedream-set/") ||
				url.pathname.startsWith("/result/kling-o-set/") ||
				url.pathname.startsWith("/result/wan-set/") ||
				url.pathname.startsWith("/result/toapis-set/") ||
				url.pathname.startsWith("/result/kling-series/") ||
				url.pathname.startsWith("/result/positioned/"))
		)
			path = url.pathname;
		if (url.origin === "https://93.184.216.34" && url.pathname === "/result/reference-edit.png")
			path = `/media/reference-edit.png${url.search}`;
		if (path) {
			const response = await read(new URL(path, fixtureOrigin), { ...init, proxy: false } as const);
			if (
				((process.env.SILUET_SEEDREAM_OVERLAP && path.startsWith("/media/image?")) ||
					(process.env.SILUET_H3_OVERLAP && path.startsWith("/media/"))) &&
				response.headers.has("content-length")
			)
				throw new Error("Mixed Save must exercise unknown-length transfers.");
			if (response.headers.get("x-siluet-fixture-exit") === "yes") process.exit(79);
			if (response.headers.has("x-siluet-fixture-timeout"))
				throw new DOMException(await response.text(), "TimeoutError");
			return response;
		}
		// Track every other server-side request without contacting its destination.
		await read(new URL("/unexpected", fixtureOrigin), { method: "POST", proxy: false });
		throw new Error("Unexpected outbound request in provider fixture.");
	},
});

// A disposable build can verify the actual transport before it admits held rows.
Reflect.set(globalThis, Symbol.for("siluet.fixture.fetch"), globalThis.fetch);
