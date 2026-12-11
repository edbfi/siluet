import type { ClientInit } from "@sveltejs/kit/hooks";
import { authenticatedFetch } from "#lib/shared/owner/authenticated-fetch.ts";
import { isInstallationId } from "#lib/shared/owner/key-store.ts";
import { createSessionClient, setSessionClient } from "#lib/shared/owner/session-client.ts";
import { observeStartup } from "#lib/shared/owner/startup.ts";
import { clearRunAgain, hasRunAgain } from "#lib/shared/prompts/run-again.ts";
import { navigating, page } from "$app/state";

function studioData(input: RequestInfo | URL) {
	if (typeof input !== "string" || !/\/(?:image|video)\/__data\.json\?/.test(input)) return input;
	// Kit keeps the underlying load URL for shallow entries. A traversal or reload of that
	// data uses the address-bar target for Run again, whose claim has already been consumed.
	const visible =
		navigating.type === "popstate" ? navigating.to?.url : !navigating.to && page.shallow?.url;
	if (!visible || hasRunAgain(visible)) return input;
	const requested = new URL(input, location.href);
	if (
		requested.origin !== visible.origin ||
		requested.pathname !== `${visible.pathname}/__data.json`
	)
		return input;
	clearRunAgain(requested);
	return requested.href;
}

/**
 * Install the browser-key session before the first load. The page shell names its
 * installation; without a valid ID the tab touches no key storage and sends no private request.
 */
export const init: ClientInit = () => {
	const meta = document.querySelector('meta[name="siluet-installation"]')?.getAttribute("content");
	const installation = isInstallationId(meta) ? meta : null;
	// SvelteKit's own wrapper, which keeps its load cache and dev checks.
	const native = window.fetch;
	const observed = installation
		? Object.assign(observeStartup(installation, native), { preconnect: native.preconnect })
		: native;
	const client = createSessionClient(installation, observed);
	setSessionClient(client);
	const authenticated = authenticatedFetch(client, observed);
	window.fetch = Object.assign(
		(input: RequestInfo | URL, init?: RequestInit) => authenticated(studioData(input), init),
		{ preconnect: native.preconnect },
	);
};
