import type { ClientInit } from "@sveltejs/kit/hooks";
import { answerMediaWorker } from "#lib/media/worker-client.ts";
import { authenticatedFetch } from "#lib/session/authenticated-fetch.ts";
import { isInstallationId } from "#lib/session/key-store.ts";
import { createSessionClient, setSessionClient } from "#lib/session/session-client.ts";
import { dev } from "$app/env";

/**
 * Set up this tab's session before anything loads. The page names its installation. Without a valid
 * ID the tab reads no key and sends no private request.
 */
export const init: ClientInit = () => {
	const meta = document.querySelector('meta[name="siluet-installation"]')?.getAttribute("content");
	// SvelteKit's own wrapper, which keeps its load cache and dev checks.
	const native = window.fetch;
	const client = createSessionClient(isInstallationId(meta) ? meta : null, native);
	setSessionClient(client);
	window.fetch = Object.assign(authenticatedFetch(client, native), {
		preconnect: native.preconnect,
	});
	answerMediaWorker(client, dev);
};
