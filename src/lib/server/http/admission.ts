import type { RequestEvent } from "@sveltejs/kit";
import type { ResolveOptions } from "@sveltejs/kit/hooks";
import { automaticHeader } from "../../core/contract";
import type { ClosedReason } from "../../core/key-message";
import type { Door } from "../door";
import { closed } from "../owner/errors";

/** Every route with a `+page.svelte`. Anything not listed needs a bearer. */
export const pageRoutes: ReadonlySet<string> = new Set([
	"/",
	"/gallery",
	"/image",
	"/jobs",
	"/jobs/[id]",
	"/recovery-key",
	"/settings/appearance",
	"/settings/diagnostics",
	"/settings/enhancer",
	"/settings/privacy",
	"/settings/providers",
	"/settings/security",
	"/settings/security/password",
	"/settings/security/recovery-key",
	"/settings/storage",
	"/setup",
	"/sign-in",
	"/video",
]);
/** These check a browser key's signature, or a download code, themselves. */
export const selfCheckedRoutes: ReadonlySet<string> = new Set([
	"/download",
	"/owner/challenge",
	"/owner/claim",
	"/owner/factor",
	"/owner/recover",
	"/owner/recover-code",
	"/owner/recover-password",
	"/owner/reopen",
	"/owner/resume",
	"/owner/sign-in",
	"/owner/sign-out",
]);

type Admission = "document" | "health" | "self-checked" | "public-data" | "private";

/** Pages are empty shells without private data. Everything else needs a bearer unless listed here. */
export function classify(method: string, route: string | null, isData: boolean): Admission {
	const read = method === "GET" || method === "HEAD";
	if (route === "/healthz") return "health";
	if (read && !isData && (route === null || pageRoutes.has(route))) return "document";
	if (read && isData && (route === "/setup" || route === "/sign-in")) return "public-data";
	if (method === "POST" && route !== null && selfCheckedRoutes.has(route)) return "self-checked";
	return "private";
}

/** Whether the request came from this studio's own address, and not from another site or port. */
export function fromOwnOrigin(event: RequestEvent, origin: URL) {
	const { request } = event;
	const { headers, method } = request;
	if (headers.get("host") !== origin.host) return false;
	const sent = headers.get("origin");
	const read = method === "GET" || method === "HEAD";
	if (sent !== origin.origin && !(read && sent === null)) return false;
	// Another site may link to a page, but may not load anything else from here.
	const site = headers.get("sec-fetch-site");
	return (
		site === null ||
		site === "same-origin" ||
		site === "none" ||
		classify(method, event.route.id, event.isDataRequest) === "document"
	);
}

const defaultBodyBytes = 512 * 1024;
/** Routes that write a body to disk instead of holding it in memory. They stop at their own limit. */
const streamedRoutes: ReadonlySet<string> = new Set(["/attachments/[id]"]);

/** Whether a body is larger than its route reads, or does not say how large it is. */
export function isTooLarge({ request, route }: RequestEvent) {
	if (!request.body || (route.id !== null && streamedRoutes.has(route.id))) return false;
	const length = request.headers.get("content-length");
	return !length || !(Number(length) <= (route.id === "/enhance" ? 192 * 1024 : defaultBodyBytes));
}

type Resolve = (event: RequestEvent, options?: ResolveOptions) => Response | Promise<Response>;
type Gate = Pick<Door, "id" | "hasOwner" | "state" | "studio" | "use"> & {
	access: Pick<NonNullable<Door["access"]>, "session"> | null;
	recovery: object | null;
};
/** All that a session can reach until its owner has saved the recovery key. */
const recoveryRoutes: ReadonlySet<string> = new Set(["/owner/session", "/recovery-key"]);

/** Let a request through to its route, with its session, or answer it here. */
export async function admit(event: RequestEvent, resolve: Resolve, door: Gate) {
	const { request, route, locals } = event;
	const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
		Response.json(body, { status, headers });
	/** Nothing was done. The tab waits, asks for the password or opens the recovery step. */
	const refuse = (reason: ClosedReason) => json({ message: closed(reason).message, reason }, 423);
	locals.session = null;
	locals.onBytes = () => {};

	const kind = classify(request.method, route.id, event.isDataRequest);
	if (door.state === "locking") {
		if (kind === "health") return json({ status: "locking" }, 503);
		return kind === "document"
			? new Response("Siluet is locking. Reload this page in a moment.", { status: 503 })
			: refuse("locking");
	}
	/** Why no browser gets anything before it gives the password. */
	const shut = () => {
		const { state } = door;
		return state === "locked" || state === "finishing" || state === "locking" ? state : null;
	};
	if (kind === "self-checked" && route.id === "/download" && (shut() || !door.studio))
		return refuse(shut() ?? "locked");
	if (kind === "self-checked") locals.onBytes = door.use;
	if (kind === "health" || kind === "self-checked") return resolve(event);
	if (route.id === "/setup" && kind !== "private" && door.hasOwner)
		return new Response("Not Found", { status: 404 });
	if (kind === "document") {
		// The browser looks up its key by the installation's ID.
		const response = await resolve(event, {
			transformPageChunk: ({ html }) => html.replace("%siluet.installation%", door.id),
		});
		response.headers.set("cross-origin-opener-policy", "same-origin");
		return response;
	}
	const header = request.headers.get("authorization");
	const bearer = header?.startsWith("Bearer ") ? header.slice(7) : null;
	const turnAway = () => {
		const reason = shut();
		return reason && (reason === "locking" || (bearer && kind === "private")) && refuse(reason);
	};
	const early = turnAway();
	if (early) return early;
	// An open tab reads by itself, which keeps neither its session nor the studio from running out.
	const peek = request.headers.get(automaticHeader) === "true";
	const session = (await door.access?.session(bearer, { peek })) ?? null;
	// Siluet can have locked meanwhile, or the owner left.
	const late = turnAway();
	if (late) return late;
	locals.session = session;
	if (session && !peek) {
		door.use();
		locals.onBytes = door.use;
	}
	if (kind === "public-data") return resolve(event);
	if (locals.session) {
		if (door.studio || (door.recovery && route.id && recoveryRoutes.has(route.id)))
			return resolve(event);
		return refuse(door.recovery ? "recovery-key" : "locked");
	}

	const location = door.hasOwner ? "/sign-in" : "/setup";
	const challenge = { "www-authenticate": `Bearer${bearer ? ' error="invalid_token"' : ""}` };
	const isAction = request.method === "POST" && route.id !== null && pageRoutes.has(route.id);
	return isAction
		? json({ type: "redirect", status: 303, location }, 401, challenge)
		: json({ message: "Sign in to open the studio.", location }, 401, challenge);
}
