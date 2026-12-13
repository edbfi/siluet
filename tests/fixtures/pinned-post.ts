/** The upload hosts the provider fixture resolves to a public documentation address. */
export const pinnedUploadHosts = new Set(["api.poyo.ai", "api.toapis.com"]);
export const pinnedAddress = "93.184.216.34";

/**
 * The provider host a pinned file POST is for, or undefined. A pinned POST goes to the numeric
 * address and carries its host in `Host` and the TLS server name, bypasses any proxy and never
 * follows a redirect: "error" refuses one and "manual" hands the 3xx back to be judged.
 */
export function pinnedPostHost(url: URL, init: BunFetchRequestInit | undefined) {
	if (url.hostname !== pinnedAddress || init?.method !== "POST") return undefined;
	const host = new Headers(init.headers).get("host");
	if (
		host !== null &&
		pinnedUploadHosts.has(host) &&
		init.tls?.serverName === host &&
		init.proxy === false &&
		(init.redirect === "error" || init.redirect === "manual")
	)
		return host;
}
