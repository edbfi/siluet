export const toapisDocsHost = "docs.toapis.com";

/** Only the docs host is watched, including for ToAPIs video inventory pages. */
export function toapisPagePath({ host, pathname }: URL) {
	if (host === toapisDocsHost) return pathname;
}
