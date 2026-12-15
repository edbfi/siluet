import { jobsDataHeader, jobsDataVersion } from "../jobs/history";
import { promptReadHeader } from "../prompts/jobs-read";
import { capturePromptRead } from "../prompts/notices";
import { authenticatedRequest } from "./authenticated-request";
import type { SessionClient } from "./session-client";

/** The same-origin browser-key fetch wrapper omits cookies, including on signed endpoints. */
export type SessionInit = RequestInit & {
	/** The session this request belongs to, captured when its draft or retry was created. */
	siluetSession?: string;
	__sveltekit_fetch__?: boolean;
};

export function authenticatedFetch(client: SessionClient, native: typeof fetch) {
	return function fetchWithSession(
		input: RequestInfo | URL,
		init: SessionInit = {},
	): Promise<Response> {
		const request = input instanceof Request ? input : null;
		const url = new URL(request ? request.url : String(input), location.href);
		if (url.origin !== location.origin) return native(input, init);

		const method = (init.method ?? request?.method ?? "GET").toUpperCase();
		const { siluetSession, ...forwarded } = init;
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
				siluetSession,
			},
			(signed) => {
				// A body is applied once, to a request each send clones. `init.body` replaces
				// the caller's Request body, even a consumed one.
				const { body, ...bodiless } = forwarded;
				const base =
					!signed && (request || body != null) ? new Request(request ?? url, forwarded) : null;
				// The base includes any Content-Type its body implies, such as a form boundary.
				const headers = new Headers(base?.headers ?? forwarded.headers ?? request?.headers);
				// Capture and start receiving notices before authentication can wait or resend.
				if (url.pathname.startsWith("/jobs/") && url.pathname.endsWith("/__data.json")) {
					headers.set(jobsDataHeader, jobsDataVersion);
					headers.set(promptReadHeader, String(capturePromptRead(client.installation)));
				}
				return {
					headers,
					transport(headers) {
						const options = flagged({
							...(base ? bodiless : forwarded),
							...(headers ? { headers } : {}),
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
