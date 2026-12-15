type Visibility = "hidden" | "uncertain";

export type Node = {
	tag: string;
	id?: string | null;
	href?: string | null;
	rel?: string | null;
	role?: string | null;
	label?: string | null;
	indirectLabel?: boolean;
	pressed?: string | null;
	pricingCard?: boolean;
	visibility?: Visibility;
	closedDetails?: boolean;
	children: (Node | string)[];
};

/** The page's elements with their text, so nested tables keep their own rows. */
export function readTree(html: string, checkVisibility: boolean): Node {
	const root: Node = { tag: "#root", children: [] };
	const stack = [root];
	new HTMLRewriter()
		.on("*", {
			element(element) {
				const parent = stack[stack.length - 1];
				const node: Node = { tag: element.tagName, children: [] };
				if (checkVisibility) {
					const firstSummary =
						parent.closedDetails &&
						node.tag === "summary" &&
						!parent.children.some((child) => typeof child !== "string" && child.tag === "summary");
					node.visibility =
						parent.visibility === "hidden" || (parent.closedDetails && !firstSummary)
							? "hidden"
							: (explicitVisibility(element) ?? parent.visibility);
					node.closedDetails = node.tag === "details" && !element.hasAttribute("open");
				}
				node.role = element.getAttribute("role");
				node.label = element.getAttribute("aria-label");
				node.indirectLabel = element.hasAttribute("aria-labelledby");
				node.pricingCard = element.hasAttribute("data-single-model-pricing-card");
				if (element.tagName === "link") {
					node.rel = element.getAttribute("rel");
					node.href = element.getAttribute("href");
				} else if (element.tagName === "section") node.id = element.getAttribute("id");
				node.pressed = element.getAttribute("aria-pressed");
				parent.children.push(node);
				if (!element.canHaveContent || element.selfClosing) return;
				stack.push(node);
				element.onEndTag(() => {
					const at = stack.lastIndexOf(node);
					if (at > 0) stack.length = at;
				});
			},
		})
		.onDocument({
			text(chunk) {
				const parent = stack[stack.length - 1];
				if (chunk.text && !parent.closedDetails) parent.children.push(chunk.text);
			},
		})
		.transform(html);
	return root;
}

// Read explicit hiding in the markup without resolving stylesheets.
function explicitVisibility(element: HTMLRewriterTypes.Element): Visibility | undefined {
	if (element.tagName === "template") return "hidden";
	// The reviewed table headers appear on desktop. Treat hiding utilities on
	// other evidence as ambiguous without resolving the guide's stylesheets.
	const classes = element.getAttribute("class");
	const responsiveHeader =
		element.tagName === "thead" && classes === "hidden md:table-header-group";
	if (
		!responsiveHeader &&
		classes &&
		/(?:^|[\s:])!?(?:hidden|invisible|sr-only|opacity-0)!?(?:\s|$)/.test(classes)
	)
		return "uncertain";
	const style = element.getAttribute("style");
	if (style !== null) {
		// HTMLRewriter returns raw attributes, including entities and CSS escapes.
		if (/[&\\'"{}]/.test(style)) return "uncertain";
		// CSS whitespace is ASCII. Other spaces can be part of an identifier.
		const declarations = style
			.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ")
			.replace(/[\t\n\f\r ]+/g, " ");
		if (/^ *display *: *none *(?:! *important *)?;? *$/i.test(declarations)) return "hidden";
		// An overriding declaration or a descendant can restore visibility.
		if (
			/(?:^|;) *(?:display|visibility|content-visibility|opacity|font(?:-size)?) *:/i.test(
				declarations,
			)
		)
			return "uncertain";
	}
	if (
		element.hasAttribute("hidden") ||
		(element.tagName === "dialog" && !element.hasAttribute("open"))
	)
		return style === null ? "hidden" : "uncertain";
	// aria-hidden affects accessibility. A sighted reader can still see the text.
	if (element.getAttribute("aria-hidden")?.trim().toLowerCase() === "true") return "uncertain";
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

function textOf(node: Node | string, includeUncertain = true): string {
	if (typeof node === "string") return node;
	if (
		node.visibility === "hidden" ||
		(!includeUncertain && node.visibility === "uncertain") ||
		node.tag === "script" ||
		node.tag === "style"
	)
		return "";
	return node.children.map((child) => textOf(child, includeUncertain)).join("");
}

// Require the same affirmative evidence under both readings of uncertain markup.
export function evidenceText(node: Node, changed: Error): string {
	const text = visibleText(node);
	if (text !== normalize(textOf(node, false))) throw changed;
	return text;
}

function normalize(text: string): string {
	return text
		.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => entities[name])
		.replace(/\s+/g, " ")
		.trim();
}

/** Only ordinary-task guides track hidden elements when reading the tree. */
export function visibleText(node: Node) {
	return normalize(textOf(node));
}

/** Descendants that match, without entering a nested element that `stop` names. */
export function findAll(node: Node, match: (node: Node) => boolean, stop?: string): Node[] {
	return node.children.flatMap((child) => {
		if (typeof child === "string") return [];
		const own = match(child) ? [child] : [];
		return child.tag === stop ? own : [...own, ...findAll(child, match, stop)];
	});
}

export const byTag = (tag: string) => (node: Node) => node.tag === tag;
