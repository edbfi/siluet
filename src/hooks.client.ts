import type { ClientInit } from "@sveltejs/kit/hooks";
import { authenticatedFetch } from "#lib/shared/owner/authenticated-fetch.ts";
import { isInstallationId } from "#lib/shared/owner/key-store.ts";
import { createSessionClient, setSessionClient } from "#lib/shared/owner/session-client.ts";

/**
 * Install the browser-key session before the first load. The page shell names its
 * installation; without a valid ID the tab touches no key storage and sends no private request.
 */
export const init: ClientInit = () => {
	const meta = document.querySelector('meta[name="siluet-installation"]')?.getAttribute("content");
	const installation = isInstallationId(meta) ? meta : null;
	// SvelteKit's own wrapper, which keeps its load cache and dev checks.
	const native = window.fetch;
	const client = createSessionClient(installation, native);
	setSessionClient(client);
	window.fetch = Object.assign(authenticatedFetch(client, native, installation), {
		preconnect: native.preconnect,
	});
};
