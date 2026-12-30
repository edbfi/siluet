import type { RequestEvent } from "@sveltejs/kit";
import type { Handle, HandleServerError, ServerInit } from "@sveltejs/kit/hooks";
import { admit, fromOwnOrigin, isTooLarge } from "#lib/server/http/admission.ts";
import { studioOrigin } from "#lib/server/http/origin.ts";
import { withSecurityHeaders } from "#lib/server/http/security-headers.ts";
import { closeRequestlessOnStop } from "#lib/server/http/stop-connections.ts";
import { requireSupportedPlatform } from "#lib/server/platform.ts";
import type { Studio } from "#lib/server/studio.ts";
import { building, dev } from "$app/env";

let studio: Studio;
const lifecycle: NodeJS.EventEmitter = process;
let watchServer: ReturnType<typeof closeRequestlessOnStop> = () => {};

// `vite dev` runs `init` again in the same process after a change. The directory has one user at a
// time, so the studio opened before must close first.
const slot = Symbol.for("siluet.dev-studio");
const host = globalThis as typeof globalThis & { [slot]?: Promise<Studio | null> };

export const init: ServerInit = async () => {
	if (building) return;
	// Checked before the native database and image libraries load.
	requireSupportedPlatform();
	process.umask(0o077);
	const origin = studioOrigin(process.env, dev);
	if (!dev && !lifecycle.listenerCount("siluet:ready"))
		throw new Error("Start Siluet with bun run start.");
	const [{ openStudio }, { drivers }, { dataDirectory }] = await Promise.all([
		import("#lib/server/studio.ts"),
		import("#lib/server/sources.ts"),
		import("#lib/server/storage/data-directory.ts"),
	]);
	const open = () => openStudio({ directory: dataDirectory(dev), origin, drivers });
	if (dev) {
		const previous = host[slot];
		const opening = Promise.resolve(previous)
			.then((earlier) => earlier?.close())
			.then(open);
		host[slot] = opening.catch(() => null);
		studio = await opening;
		await studio.announceSetup();
		return;
	}
	studio = await open();
	watchServer = closeRequestlessOnStop(lifecycle);
	lifecycle.once("siluet:stopping", studio.stop);
	// The launcher announces setup once the server listens, and closes the studio after its last reply.
	lifecycle.emit("siluet:ready", studio.announceSetup, studio.close);
};

const failure = "The studio could not complete the request.";
/** Note which route failed and how, but never the error's own text, which may hold private values. */
function reportFailure({ request, route }: RequestEvent, error: unknown) {
	const name = error instanceof Error ? error.constructor.name : typeof error;
	const message = `${request.method} ${route.id ?? "(no route)"} failed with ${name}.`;
	console.error(message);
	studio?.diagnostics.record({ level: "error", type: "app.request", message });
}
export const handleError: HandleServerError = ({ event, kind, error }) => {
	if (kind !== "unknown") return;
	reportFailure(event, error);
	return { message: failure };
};

export const handle: Handle = async ({ event, resolve }) => {
	watchServer(event.platform?.server);
	let response: Response;
	try {
		if (!fromOwnOrigin(event, studio.origin))
			response = new Response(`Open the studio at ${studio.origin.origin}/.`, { status: 403 });
		else if (isTooLarge(event))
			response = Response.json({ message: "This is too large." }, { status: 413 });
		else {
			event.locals.studio = studio;
			response = await admit(event, resolve, studio);
		}
	} catch (error) {
		reportFailure(event, error);
		response = new Response(failure, { status: 500 });
	}
	if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
	return withSecurityHeaders(response);
};
