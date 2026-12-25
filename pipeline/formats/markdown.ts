/** The `[text](address)` links of a Markdown page. */
export function links(markdown: string) {
	return [...markdown.matchAll(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)].map(
		([, text = "", url = ""]) => ({ text, url }),
	);
}

/** First-column code values of the table rows under a second-level heading. */
export function tableCodes(markdown: string, heading: string) {
	const section = markdown.split(/^## /m).find((part) => part.startsWith(heading)) ?? "";
	return [...section.matchAll(/^\|\s*\[?`([^`]+)`/gm)].map(([, code = ""]) => code);
}
