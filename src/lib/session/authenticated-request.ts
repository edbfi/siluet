import type { Refusal } from "../core/contract";
import { keyUnreadable } from "./key-store";
import { closedReason } from "./owner-requests";
import type { Row, SessionClient } from "./session-client";

const dataSuffix = "/__data.json";
const fail = (message: string) => Promise.reject(new TypeError(message));
const jsonResponse = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const hookRefusal = (response: Response) =>
	response.status === 401 && (response.headers.get("www-authenticate") ?? "").startsWith("Bearer");

const changedSession = () => new DOMException("The studio changed session.", "AbortError");

export function checkAbort(signal: AbortSignal | null | undefined) {
	if (!signal?.aborted) return;
	throw signal.reason instanceof DOMException && signal.reason.name === "AbortError"
		? signal.reason
		: new DOMException("The request was aborted.", "AbortError");
}

/** The document that a data request loads. Null for any other request. */
export function documentOf(url: URL) {
	if (!url.pathname.endsWith(dataSuffix)) return null;
	const page = new URL(url);
	page.pathname = url.pathname.slice(0, -dataSuffix.length) || "/";
	for (const key of [...page.searchParams.keys()])
		if (key.startsWith("x-sveltekit-")) page.searchParams.delete(key);
	return page;
}

type SessionRequest = {
	url: URL;
	method: string;
	signal?: AbortSignal | null;
	onRefused?: () => void;
};

type Sender = { headers: Headers; transport: (headers: Headers) => Promise<Response> };

/** Browser-key policy for same-origin requests. Senders create a fresh body for each attempt. */
export async function authenticatedRequest(
	client: SessionClient,
	{ url, method, signal, onRefused }: SessionRequest,
	prepare: () => Sender,
): Promise<Response> {
	/** The wrapper navigates or defers to the codes dialog. A departing caller can still abort. */
	const pending = () =>
		new Promise<Response>((_resolve, reject) => {
			checkAbort(signal);
			signal?.addEventListener(
				"abort",
				() => reject(new DOMException("The request was aborted.", "AbortError")),
				{ once: true },
			);
		});

	checkAbort(signal);
	if (!client.installation) throw new TypeError("Siluet could not identify this installation.");
	// The document is being replaced; nothing more goes out from this page.
	if (client.leaving) return pending();
	const { headers, transport } = prepare();

	const loaded = documentOf(url);
	const page = (loaded ?? url).pathname;
	const action = method === "POST" && headers.get("x-sveltekit-action") === "true";
	const publicData = !!loaded && (page === "/sign-in" || page === "/setup");
	/** Only reads wait for the studio to open again. Anything else is asked again by its owner. */
	const reads = method === "GET" || method === "HEAD";
	const securityPost = action && page === "/settings/security";
	// Captured now, before any renewal or wait.
	const pinned = client.bound()?.sessionId ?? null;
	const generation = client.remountKey;

	async function send(bearer: string | null) {
		checkAbort(signal);
		if (client.leaving) return pending();
		const sent = client.remountKey;
		// After sign-out, public data is intentionally loaded without the earlier session.
		const anonymousData = publicData && bearer === null;
		if (sent !== generation && !securityPost && !anonymousData) throw changedSession();
		if (pinned !== null && pinned !== client.bound()?.sessionId && !anonymousData)
			throw new TypeError("This request belongs to an earlier session.");
		const outgoing = new Headers(headers);
		if (bearer) outgoing.set("authorization", `Bearer ${bearer}`);
		else outgoing.delete("authorization");
		const response = await transport(outgoing).catch(async (error: unknown) => {
			checkAbort(signal);
			// Between two processes nothing listens. A read can be asked again, and nothing else is.
			if (!reads || client.mode !== "bound" || !(error instanceof TypeError)) throw error;
			const isThere = await client.reaches();
			checkAbort(signal);
			if (isThere) return transport(outgoing);
			return wait();
		});
		// A response from before a remount applies nothing. A Security response reaches its own
		// settlement.
		if (client.remountKey !== sent && !securityPost) throw changedSession();
		const successor = response.headers.get("x-siluet-bearer");
		if (successor === null) return response;
		client.stashSecurityBearer(successor);
		const kept = new Headers(response.headers);
		kept.delete("x-siluet-bearer");
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers: kept,
		});
	}

	/** Nothing was done with this request. A read waits until the studio opens and is sent then. */
	async function wait(): Promise<Response> {
		if (client.leaving) return pending();
		if (!reads)
			return jsonResponse(
				{ message: "Siluet is locked. Sign in, then try again.", unsent: true } satisfies Refusal,
				503,
			);
		if (!client.closed) return fail("The studio is not open.");
		await Promise.race([client.closed, pending()]);
		checkAbort(signal);
		if (client.leaving || client.mode === "held") return pending();
		return keyed(client.liveBearer());
	}

	/** What a pinned request does for a row other than its own session. */
	function settle(row: Row): Promise<Response> {
		switch (row.kind) {
			case "other":
				if (loaded) {
					// A full load takes the place of this one.
					client.leave(row, loaded.href);
					return pending();
				}
				client.leave(row, null);
				return fail("The studio's session changed.");
			case "gone":
				if (action) {
					client.leave(row, null, false);
					return Promise.resolve(
						jsonResponse({ type: "redirect", status: 303, location: row.location }),
					);
				}
				if (publicData) {
					client.leave(row, null, false);
					return send(null);
				}
				client.leave(row, null);
				return pending();
			case "closed":
				return publicData && !client.closed ? send(null) : wait();
			case "unreadable":
				// An answer, unlike a rejection, brings its message to the page.
				if (publicData) return send(null);
				return Promise.resolve(
					jsonResponse({ message: keyUnreadable, unsent: true } satisfies Refusal, 503),
				);
			default:
				return publicData ? send(null) : fail("The studio is unavailable. Retry.");
		}
	}

	async function renewed(): Promise<{ bearer: string } | { row: Row }> {
		checkAbort(signal);
		const renewal = await client.renew();
		checkAbort(signal);
		const row = await client.classify(renewal, !securityPost);
		checkAbort(signal);
		if (row.kind !== "bound") {
			// The Security POST fails at once; its settlement applies what it met.
			if (securityPost && (row.kind === "other" || row.kind === "gone"))
				return { row: { kind: "failure" } };
			return { row };
		}
		const bearer = client.liveBearer();
		if (!bearer || (pinned !== null && client.bound()?.sessionId !== pinned))
			return { row: { kind: "failure" } };
		return { bearer };
	}

	/** As `renewed`. For a read, a renewal that got no answer is one more sign that nothing listens. */
	async function renewedOrHeld() {
		const next = await renewed();
		if (!("row" in next) || next.row.kind !== "failure") return next;
		if (!reads || client.leaving || client.mode !== "bound") return next;
		const isThere = await client.reaches();
		checkAbort(signal);
		return isThere ? renewed() : { row: { kind: "closed" } satisfies Row };
	}

	async function keyed(first: string | null): Promise<Response> {
		let bearer = first;
		for (let attempt = 0; ; attempt++) {
			if (!bearer) {
				const next = await renewedOrHeld();
				if (client.leaving) return pending();
				if ("row" in next) return settle(next.row);
				bearer = next.bearer;
			}
			const response = await send(bearer);
			checkAbort(signal);
			const reason = await closedReason(response);
			if (reason) {
				client.close(reason);
				return wait();
			}
			if (!hookRefusal(response) || publicData) return response;
			// A route's own 401 is final; only the hook's invalid_token is resent, once.
			if (!(response.headers.get("www-authenticate") ?? "").includes("invalid_token"))
				return response;
			if (attempt > 0) throw new TypeError("The studio refused this session.");
			// Another request may have renewed already; resend with its bearer instead.
			client.refused(bearer);
			onRefused?.();
			const live = client.liveBearer();
			bearer = live && (pinned === null || client.bound()?.sessionId === pinned) ? live : null;
		}
	}

	/** The hook's refusal of a request without a key sends the tab to sign in. */
	async function follow(response: Response): Promise<Response> {
		const reason = await closedReason(response);
		if (reason) {
			client.close(reason);
			return wait();
		}
		if (!hookRefusal(response) || action || publicData) return response;
		const body = await response
			.clone()
			.json()
			.catch(() => null);
		checkAbort(signal);
		if (client.leaving) return pending();
		if (typeof body?.location === "string" && location.pathname !== body.location) {
			client.open(body.location);
			return pending();
		}
		return response;
	}

	// A live bearer sends synchronously, so a `pagehide` keepalive request still leaves.
	if (client.closed && !publicData && (reads || client.hidden)) return wait();
	const live = client.liveBearer();
	if (client.mode === "bound" && live && (pinned === null || pinned === client.bound()?.sessionId))
		return keyed(live);
	if (client.mode === "held") return pending();
	return begin();

	async function begin(): Promise<Response> {
		const read = await client.prepare();
		checkAbort(signal);
		if (client.leaving) return pending();
		if (!read || client.mode === "keyless") {
			const response = await send(null);
			checkAbort(signal);
			// A key that could not be read is read once more before the tab gives up its page.
			const found = !read && hookRefusal(response) && (await client.prepare());
			checkAbort(signal);
			if (client.leaving) return pending();
			if (!found || client.mode === "keyless") return follow(response);
		}
		if (client.mode === "signed-out")
			return publicData ? send(null) : fail("Sign in to open the studio.");
		if (pinned !== null && client.bound()?.sessionId !== pinned)
			return fail("This request belongs to an earlier session.");
		return keyed(client.liveBearer());
	}
}
