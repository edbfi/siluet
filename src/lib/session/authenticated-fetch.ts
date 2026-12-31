import { automaticHeader } from "../core/contract";
import { authenticatedRequest, documentOf } from "./authenticated-request";
import type { SessionClient } from "./session-client";

type SessionInit = RequestInit & {
	__sveltekit_fetch__?: boolean;
};

/** What the tab shows its owner at this moment. */
type Shown = { readonly url: Pick<URL, "pathname" | "search">; readonly isPlaying: boolean };

/**
 * Whether the page makes this request by itself. Every read is one, so that a new one cannot keep the
 * studio open by mistake, except what opens another page or happens while something plays.
 */
function isAutomatic(method: string, url: URL, shown: Shown) {
	if ((method !== "GET" && method !== "HEAD") || shown.isPlaying) return false;
	const page = documentOf(url);
	return !page || address(page) === address(shown.url);
}
/** `?offer` and `?offer=` are the same page. */
const address = ({ pathname, search }: Shown["url"]) =>
	`${pathname}?${new URLSearchParams(search)}`;

/** `fetch` that signs same-origin requests with this tab's session and never sends cookies. */
export function authenticatedFetch(client: SessionClient, native: typeof fetch, shown: Shown) {
	return function fetchWithSession(
		input: RequestInfo | URL,
		init: SessionInit = {},
	): Promise<Response> {
		const request = input instanceof Request ? input : null;
		const url = new URL(request ? request.url : String(input), location.href);
		if (url.origin !== location.origin) return native(input, init);

		const method = (init.method ?? request?.method ?? "GET").toUpperCase();
		// SvelteKit marks its own load fetches with a non-enumerable flag the spread drops.
		const flag = Object.getOwnPropertyDescriptor(init, "__sveltekit_fetch__");
		const flagged = (options: RequestInit) =>
			flag ? Object.defineProperty(options, "__sveltekit_fetch__", flag) : options;

		return authenticatedRequest(
			client,
			{
				url,
				method,
				signal: init.signal !== undefined ? init.signal : request?.signal,
			},
			() => {
				// A body is applied once, to a request each send clones. `init.body` replaces
				// the caller's Request body, even a consumed one.
				const { body, ...bodiless } = init;
				const base = request || body != null ? new Request(request ?? url, init) : null;
				// The base includes any Content-Type its body implies, such as a form boundary.
				const headers = new Headers(base?.headers ?? init.headers ?? request?.headers);
				if (!headers.has(automaticHeader) && isAutomatic(method, url, shown))
					headers.set(automaticHeader, "true");
				return {
					headers,
					transport(headers) {
						const options = flagged({
							...(base ? bodiless : init),
							headers,
							credentials: "omit",
						});
						const outgoing = base ? new Request(base.clone(), options) : input;
						return native(outgoing, options);
					},
				};
			},
		);
	};
}
