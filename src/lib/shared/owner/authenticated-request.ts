import type { Row, SessionClient } from "./session-client";

const signedPaths = /^\/owner\/(?:challenge|claim|sign-in|factor|resume|sign-out)$/;
const dataSuffix = "/__data.json";
const fail = (message: string) => Promise.reject(new TypeError(message));
const jsonResponse = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const hookRefusal = (response: Response) =>
	response.status === 401 && (response.headers.get("www-authenticate") ?? "").startsWith("Bearer");

/** An access error that requires recovery, as data JSON or an action's error envelope. */
async function recoveryRequired(response: Response) {
	if (response.ok || !response.headers.get("content-type")?.includes("application/json"))
		return false;
	const body = await response
		.clone()
		.json()
		.catch(() => null);
	return (body?.type === "error" ? body.error : body)?.recoveryRequired === true;
}

const changedSession = () => new DOMException("The studio changed session.", "AbortError");

export function checkAbort(signal: AbortSignal | null | undefined) {
	if (!signal?.aborted) return;
	throw signal.reason instanceof DOMException && signal.reason.name === "AbortError"
		? signal.reason
		: new DOMException("The request was aborted.", "AbortError");
}

type SessionRequest = {
	url: URL;
	method: string;
	signal?: AbortSignal | null;
	siluetSession?: string;
	onRefused?: () => void;
};

type Sender = { headers: Headers; transport: (headers?: Headers) => Promise<Response> };

/** Browser-key policy for same-origin requests. Senders create a fresh body for each attempt. */
export async function authenticatedRequest(
	client: SessionClient,
	{ url, method, signal, siluetSession, onRefused }: SessionRequest,
	prepare: (signed: boolean) => Sender,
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
	const signed = method === "POST" && signedPaths.test(url.pathname);
	const { headers, transport } = prepare(signed);
	if (signed) return transport();

	const data = url.pathname.endsWith(dataSuffix);
	const page = data ? url.pathname.slice(0, -dataSuffix.length) || "/" : url.pathname;
	const action = method === "POST" && headers.get("x-sveltekit-action") === "true";
	const publicData = data && (page === "/sign-in" || page === "/setup");
	const securityPost = action && page === "/settings/security";
	// The document a data request is loading, for a full load in its place.
	const target = () => {
		const href = new URL(url);
		href.pathname = page;
		for (const key of [...href.searchParams.keys()])
			if (key.startsWith("x-sveltekit-")) href.searchParams.delete(key);
		return href.href;
	};
	// Captured now, before any renewal or wait.
	const pinned = siluetSession ?? client.bound()?.sessionId ?? null;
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
		const response = await transport(outgoing).catch((error: unknown) => {
			checkAbort(signal);
			throw error;
		});
		// A response from before a remount applies nothing. A recovery answer covers the whole
		// host, so it still reaches its caller. A Security response reaches its own settlement.
		if (client.remountKey !== sent && !securityPost && !(await recoveryRequired(response)))
			throw changedSession();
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

	/** What a pinned request does for a row other than its own session. */
	function settle(row: Row): Promise<Response> {
		switch (row.kind) {
			case "other":
				if (data) {
					client.leave(row, target());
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
			case "access":
				return Promise.resolve(
					jsonResponse(action ? { type: "error", error: row.body } : row.body, row.status),
				);
			default:
				return publicData ? send(null) : fail("The studio is unavailable. Retry.");
		}
	}

	async function renewed(): Promise<{ bearer: string } | { row: Row }> {
		checkAbort(signal);
		const renewal = await client.renew();
		// An accepted recovery answer applies to the whole tab even if its caller cancelled.
		if (renewal.kind !== "access" || !renewal.body.recoveryRequired) checkAbort(signal);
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

	async function keyed(first: string | null): Promise<Response> {
		let bearer = first;
		for (let attempt = 0; ; attempt++) {
			if (!bearer) {
				const next = await renewed();
				if (client.leaving) return pending();
				if ("row" in next) return settle(next.row);
				bearer = next.bearer;
			}
			const response = await send(bearer);
			checkAbort(signal);
			if (!hookRefusal(response) || publicData) {
				const recovery = await recoveryRequired(response);
				checkAbort(signal);
				const remounted = client.remountKey !== generation;
				// A remount while the body was read makes the answer stale, as in `send`. A
				// recovery answer still reaches its caller, but one from before a remount drops
				// no drafts.
				if (remounted && !securityPost && !recovery) throw changedSession();
				if (recovery && !remounted) client.recoveryRequired();
				else if (response.ok) client.recovered();
				return response;
			}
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

	async function keyless(): Promise<Response> {
		const response = await send(null);
		if (!hookRefusal(response) || action || publicData) return response;
		const body = await response
			.clone()
			.json()
			.catch(() => null);
		if (typeof body?.location === "string" && location.pathname !== body.location) {
			client.open(body.location);
			return pending();
		}
		return response;
	}

	// A live bearer sends synchronously, so a `pagehide` keepalive request still leaves.
	const live = client.liveBearer();
	if (client.mode === "bound" && live && (pinned === null || pinned === client.bound()?.sessionId))
		return keyed(live);
	if (client.mode === "held") return pending();
	return (async () => {
		await client.prepare();
		checkAbort(signal);
		if (client.leaving) return pending();
		if (client.mode === "keyless") return keyless();
		if (client.mode === "signed-out")
			return publicData ? send(null) : fail("Sign in to open the studio.");
		if (pinned !== null && client.bound()?.sessionId !== pinned)
			return fail("This request belongs to an earlier session.");
		return keyed(client.liveBearer());
	})();
}
