import type { RequestEvent } from "@sveltejs/kit";
import type { Handle, HandleServerError, ServerInit } from "@sveltejs/kit/hooks";
import type { Door, Kept } from "#lib/server/door.ts";
import { admit, fromOwnOrigin, isTooLarge } from "#lib/server/http/admission.ts";
import { studioOrigin } from "#lib/server/http/origin.ts";
import { withSecurityHeaders } from "#lib/server/http/security-headers.ts";
import { closeRequestlessOnStop } from "#lib/server/http/stop-connections.ts";
import type { BrowserSessions } from "#lib/server/owner/browser-session.ts";
import { requireSupportedPlatform } from "#lib/server/platform.ts";
import { building, dev } from "$app/env";

let door: Door;
let browserSessions: BrowserSessions;
const lifecycle: NodeJS.EventEmitter = process;
let watchServer: ReturnType<typeof closeRequestlessOnStop> = () => {};

// `vite dev` runs `init` again in the same process after a change. The directory has one user at a
// time, so the door opened before must close first. The key stays here meanwhile, so the owner need not
// sign in after every change. Nothing of this is in the production build.
const slot = Symbol.for("siluet.dev-door");
type DevSlot = { door: Promise<Door | null>; kept: (() => Kept) | null };
const host = globalThis as typeof globalThis & { [slot]?: DevSlot };

export const init: ServerInit = async () => {
	if (building) return;
	// Checked before the native database and image libraries load.
	requireSupportedPlatform();
	process.umask(0o077);
	const origin = studioOrigin(process.env, dev);
	if (!dev && !lifecycle.listenerCount("siluet:ready"))
		throw new Error("Start Siluet with bun run start.");
	const [{ openDoor }, { createBrowserSessions }, { drivers }, { dataDirectory }] =
		await Promise.all([
			import("#lib/server/door.ts"),
			import("#lib/server/owner/browser-session.ts"),
			import("#lib/server/sources.ts"),
			import("#lib/server/storage/data-directory.ts"),
		]);
	const options = { directory: dataDirectory(dev), origin, drivers };
	if (dev) {
		const earlier = host[slot];
		const current: DevSlot = { door: Promise.resolve(null), kept: null };
		host[slot] = current;
		const open = async (kept: Kept | null) => {
			door = await openDoor({
				...options,
				kept,
				keep: (opened) => {
					current.kept = opened;
				},
				// No launcher starts another process, so a locked door takes the place of this one.
				onLocked: () => {
					current.door = open(null).catch(() => null);
				},
			});
			browserSessions = createBrowserSessions(door);
			door.announceSetup();
			return door;
		};
		const opening = Promise.resolve(earlier?.door).then(async (previous) => {
			const kept = earlier?.kept?.() ?? null;
			await previous?.close();
			return open(kept);
		});
		current.door = opening.catch(() => null);
		await opening;
		return;
	}
	door = await openDoor({
		...options,
		catalogCheckedAt: Number(process.env.SILUET_CATALOG_CHECKED_AT) || 0,
		onCatalogCheck: (at) => lifecycle.emit("siluet:catalog-checked", at),
		onLocked: () => lifecycle.emit("siluet:locked"),
	});
	browserSessions = createBrowserSessions(door);
	watchServer = closeRequestlessOnStop(lifecycle);
	// The launcher announces setup once the server listens, and closes the door before it stops listening.
	lifecycle.emit("siluet:ready", door.announceSetup, door.close);
};

const failure = "The studio could not complete the request.";
/** Note which route failed and how, but never the error's own text, which may hold private values. */
function reportFailure({ request, route }: RequestEvent, error: unknown) {
	const name = error instanceof Error ? error.constructor.name : typeof error;
	const message = `${request.method} ${route.id ?? "(no route)"} failed with ${name}.`;
	console.error(message);
	door?.studio?.diagnostics.record({ level: "error", type: "app.request", message });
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
		if (!fromOwnOrigin(event, door.origin))
			response = new Response(`Open the studio at ${door.origin.origin}/.`, { status: 403 });
		else if (isTooLarge(event))
			response = Response.json({ message: "This is too large." }, { status: 413 });
		else {
			const { locals } = event;
			response = await door.admit(() => {
				Object.assign(locals, { door, browserSessions });
				// The studio can open while admission waits, so a route gets the one that is there then.
				const enter: typeof resolve = (event, options) => {
					Object.assign(locals, { studio: door.studio });
					return resolve(event, options);
				};
				return admit(event, enter, door);
			});
		}
	} catch (error) {
		reportFailure(event, error);
		response = new Response(failure, { status: 500 });
	}
	if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
	return withSecurityHeaders(response);
};
