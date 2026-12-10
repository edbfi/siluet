import { providerIds } from "../../shared/providers/connections";

type Request = { method: string; url: URL; isDataRequest: boolean };

/** The new path of a moved Settings address, built from fixed keys and never the raw query. */
function destination({ pathname, searchParams }: URL) {
	switch (pathname) {
		case "/settings":
			return "/settings/providers";
		case "/settings/files":
			return searchParams.has("offer") ? "/settings/privacy?offer" : "/settings/privacy";
		case "/settings/files/state":
			return "/settings/privacy/state";
		case "/settings/providers": {
			const provider = providerIds.find((id) => id === searchParams.get("provider"));
			return provider ? `/settings/providers/${provider}` : null;
		}
		default:
			return null;
	}
}

/**
 * A 307 for an old Settings address (docs/SPEC-settings.md "Routes and redirects"), or null.
 * Only GET and HEAD documents move; a data request reaches its route's load instead.
 */
export function movedSettings({ method, url, isDataRequest }: Request) {
	if ((method !== "GET" && method !== "HEAD") || isDataRequest) return null;
	const location = destination(url);
	return location
		? new Response(null, { status: 307, headers: { location, "cache-control": "no-store" } })
		: null;
}
