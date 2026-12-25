/** A page as a tree. A string is text with its entities decoded. */
export type HtmlNode = {
	tag: string;
	attributes: Record<string, string>;
	children: (HtmlNode | string)[];
};

const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link"]);
for (const tag of ["meta", "source", "track", "wbr"]) voidTags.add(tag);
const ignoredTags = new Set(["script", "style", "svg", "button"]);

const entities: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};

function decode(text: string) {
	return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
		if (name[0] !== "#") return entities[name.toLowerCase()] ?? whole;
		const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});
}

/** Reads the tags only. Nothing in the page runs. */
export function parseHtml(source: string): HtmlNode {
	const root: HtmlNode = { tag: "#root", attributes: {}, children: [] };
	const open = [root];
	const lower = source.toLowerCase();
	const tags =
		/<!--[\s\S]*?-->|<!(?!--)[^>]*>|<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
	let end = 0;
	const text = (until: number) => {
		if (until > end) open.at(-1)?.children.push(decode(source.slice(end, until)));
	};
	for (let match = tags.exec(source); match; match = tags.exec(source)) {
		text(match.index);
		end = tags.lastIndex;
		const tag = match[2]?.toLowerCase();
		if (!tag) continue;
		if (match[1]) {
			const at = open.findLastIndex((node) => node.tag === tag);
			if (at > 0) open.length = at;
			continue;
		}
		if (ignoredTags.has(tag)) {
			const close = lower.indexOf(`</${tag}`, end);
			tags.lastIndex = end = close < 0 ? source.length : source.indexOf(">", close) + 1;
			continue;
		}
		const attributes: Record<string, string> = {};
		for (const [, name = "", a, b, c] of (match[3] ?? "").matchAll(
			/([^\s"'=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g,
		))
			attributes[name.toLowerCase()] = decode(a ?? b ?? c ?? "");
		const node: HtmlNode = { tag, attributes, children: [] };
		open.at(-1)?.children.push(node);
		if (!voidTags.has(tag) && !match[3]?.endsWith("/")) open.push(node);
	}
	text(source.length);
	return root;
}

export const hasClass = (node: HtmlNode, name: string) =>
	(node.attributes.class ?? "").split(/\s+/).includes(name);

const blocks = /^(?:p|div|li|ul|ol|table|tr|td|th|pre|h[1-6]|section|br)$/;

/** The text of an element. Blocks are set apart, so their words do not run together. */
export function textOf(node: HtmlNode | string): string {
	if (typeof node === "string") return node;
	const text = node.children.map(textOf).join("");
	return blocks.test(node.tag) ? ["", text, ""].join("\n") : text;
}

/** Matching elements in page order. The search does not look inside a match. */
export function findAll(node: HtmlNode, matches: (node: HtmlNode) => boolean): HtmlNode[] {
	return node.children.flatMap((child) => {
		if (typeof child === "string") return [];
		return matches(child) ? [child] : findAll(child, matches);
	});
}
