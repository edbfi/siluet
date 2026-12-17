type Request = { route: string | null; isDataRequest: boolean; headers: Headers };

/**
 * Whether another site could have sent this request to a route private to this origin: staged
 * copies, previews loaded by GET included, result links and Diagnostics data (docs/SPEC-diagnostics.md
 * "Access"). A foreign `Origin` or a cross-site `Sec-Fetch-Site` is refused.
 */
export function foreignRead({ route, isDataRequest, headers }: Request, origin: string) {
	if (
		!(route?.startsWith("/image/files/") || route?.startsWith("/video/files/")) &&
		route !== "/jobs/result-link" &&
		route !== "/jobs/result-link/watch" &&
		!(isDataRequest && route === "/settings/diagnostics")
	)
		return false;
	const from = headers.get("origin");
	const site = headers.get("sec-fetch-site");
	return (
		(from !== null && from !== origin) ||
		(site !== null && site !== "same-origin" && site !== "none")
	);
}
