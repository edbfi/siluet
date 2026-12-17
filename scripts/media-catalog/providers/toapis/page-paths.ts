export const toapisDocsHost = "docs.toapis.com";

/** Only the docs host is watched, including for ToAPIs video inventory pages. */
export function toapisPagePath({ host, pathname }: URL) {
	if (host === toapisDocsHost) return pathname;
}

/** Resolve links in quoted Markdown only for display. Keep the pinned source unchanged. */
export function toapisQuoteLinks(text: string) {
	return text.replaceAll(
		"](/docs/en/api-reference/",
		`](https://${toapisDocsHost}/docs/en/api-reference/`,
	);
}
