import type { RequestEvent } from "@sveltejs/kit";
import type { Handle, HandleServerError, ServerInit } from "@sveltejs/kit/hooks";
import { admit as admitOwner } from "#lib/server/http/admission.ts";
import { cacheControl } from "#lib/server/http/cache-control.ts";
import { foreignRead } from "#lib/server/http/foreign-read.ts";
import { movedSettings } from "#lib/server/http/legacy-settings.ts";
import { withSecurityHeaders } from "#lib/server/http/security-headers.ts";
import { requireSupportedPlatform } from "#lib/server/platform.ts";
import { requestFailed } from "#lib/server/services/diagnostics/app-events.ts";
import { localMp4Qualified } from "#lib/server/services/file-edit/mp4-qualification.ts";
import { ordinaryRequest } from "#lib/server/services/owner/request-limit.ts";
import type { StudioRuntime } from "#lib/server/services/owner/runtime.ts";
import { startupHeader } from "#lib/shared/owner/startup.ts";
import { building, dev } from "$app/env";

let studio: StudioRuntime;
export const init: ServerInit = async () => {
	if (building) return;
	// Refuse before the runtime loads its native bindings.
	requireSupportedPlatform();
	// Storage, Gallery and scratch files are the owner's alone, also under `vite dev`.
	process.umask(0o077);
	const { initializeOwner } = await import("#lib/server/services/owner/runtime.ts");
	studio = await initializeOwner(dev);
};
const failure = "The studio could not complete the request.";
/** The console line, and an `app.request.failed` event that never holds the error's message. */
function reportFailure(hook: "handleError" | "handle", event: RequestEvent, error: unknown) {
	const route = event.route.id;
	console.error("Studio request failed on route", route ?? "(unmatched)");
	// SvelteKit can call handleError before handle runs, as when a route module fails to load.
	event.locals.requestId ??= crypto.randomUUID();
	studio?.diagnostics.record(
		requestFailed({
			hook,
			route,
			method: event.request.method,
			request: event.locals.requestId,
			error,
		}),
	);
}
export const handleError: HandleServerError = ({ event, kind, error }) => {
	if (kind !== "unknown") return;
	reportFailure("handleError", event, error);
	return { message: failure };
};
// Every response from this hook, including a failure SvelteKit would otherwise render
// without hooks, carries the framing, sniffing and referrer headers.
export const handle: Handle = async (input) => {
	input.event.locals.requestId = crypto.randomUUID();
	try {
		const response = await admit(input);
		// Private requests carry the listener that admitted the bearer.
		if (input.event.locals.session) response.headers.set(startupHeader, studio.startupId);
		return withSecurityHeaders(response);
	} catch (error) {
		reportFailure("handle", input.event, error);
		return withSecurityHeaders(
			new Response(failure, { status: 500, headers: { "cache-control": "no-store" } }),
		);
	}
};
const admit: Handle = async ({ event, resolve }) => {
	const { request, route } = event;
	studio.watchServer(event.platform?.server);
	const headers: Record<string, string> = {
		"cache-control": cacheControl(route.id, event.url.searchParams.has("from")),
	};
	const deny = (status: number) =>
		new Response(`Open the studio at ${studio.origin.origin}/.`, { status, headers });
	const read = request.method === "GET" || request.method === "HEAD";
	if (
		request.headers.get("host") !== studio.origin.host ||
		(!read && request.headers.get("origin") !== studio.origin.origin)
	)
		return deny(403);
	// Old Settings addresses move before admission; the redirects hold no private data.
	const moved = movedSettings({
		method: request.method,
		url: event.url,
		isDataRequest: event.isDataRequest,
	});
	if (moved) return moved;
	const guarded = { route: route.id, isDataRequest: event.isDataRequest, headers: request.headers };
	if (foreignRead(guarded, studio.origin.origin)) return deny(403);
	// Upload handlers bound staging writes themselves. Pair poster uploads apply
	// the ordinary 512 KiB limit after checking access and the target role.
	const boundedByHandler =
		request.method === "POST" &&
		(route.id === "/gallery/[jobId]/poster/[position]/[revision]" ||
			route.id === "/image/files/[draft]" ||
			(localMp4Qualified && route.id === "/video/files/[draft]/video") ||
			route.id === "/video/files/[draft]/audio");
	const bounded = boundedByHandler ? request : await ordinaryRequest(request);
	if (!bounded) return new Response(null, { status: 413, headers });
	const boundedEvent = bounded === request ? event : { ...event, request: bounded };
	event.setHeaders(headers);
	return admitOwner(boundedEvent, resolve, studio, headers);
};
