import type { ClientInit } from "@sveltejs/kit/hooks";
import { watchPlayers } from "#lib/media/playing.ts";
import { answerMediaWorker } from "#lib/media/worker-client.ts";
import { authenticatedFetch } from "#lib/session/authenticated-fetch.ts";
import { isInstallationId } from "#lib/session/key-store.ts";
import { createSessionClient, setSessionClient } from "#lib/session/session-client.ts";
import { countUse } from "#lib/session/use.ts";
import { dev } from "$app/env";
import { page } from "$app/state";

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
	const isPlaying = watchPlayers(() => document.querySelectorAll<HTMLMediaElement>("video, audio"));
	// A short clip can start and end between two refreshes of the page.
	document.addEventListener("play", countUse, { capture: true });
	const shown = {
		get url() {
			return page.url;
		},
		get isPlaying() {
			return isPlaying();
		},
	};
	window.fetch = Object.assign(authenticatedFetch(client, native, shown), {
		preconnect: native.preconnect,
	});
	answerMediaWorker(client, dev);
};
