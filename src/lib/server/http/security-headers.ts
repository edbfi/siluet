/** Headers every response carries. Pages get their full policy from `kit.csp` in vite.config.ts. */
const baseline = {
	"x-frame-options": "DENY",
	"x-content-type-options": "nosniff",
	// With no-referrer, browsers send `Origin: null` on the page's own POSTs, which the exact Origin
	// check refuses. same-origin still sends nothing to other sites.
	"referrer-policy": "same-origin",
};

/** For replies that are not pages. SvelteKit's plain error page styles its body with an attribute. */
export const replyPolicy =
	"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Private files: never cached, framed or read by another site, and inert if opened on their own. */
export const mediaHeaders = {
	"cache-control": "private, no-store",
	"cross-origin-resource-policy": "same-origin",
	"content-security-policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
};

/** Add the baseline, and a policy unless the reply already has one. */
export function withSecurityHeaders(response: Response) {
	for (const [name, value] of Object.entries(baseline)) response.headers.set(name, value);
	if (!response.headers.has("content-security-policy"))
		response.headers.set("content-security-policy", replyPolicy);
	return response;
}
