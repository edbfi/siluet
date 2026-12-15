import { byTag, evidenceText, findAll, type Node, visibleText } from "./tree.ts";

export type PriceRow = { label: string; credits: string; price: string; group: string | undefined };

/**
 * The rows of the one table headed by Item / Spec, below any group headings, and the pricing
 * section and table nodes used to locate their controls.
 */
export function readPriceTable(root: Node, title: string) {
	const tables = findAll(root, byTag("table")).filter((table) => {
		const head = findAll(table, byTag("th"), "table").map(visibleText);
		return head[0] === "Item / Spec";
	});
	const changed = new Error(`Unexpected ToAPIs ${title} price table.`);
	if (tables.length !== 1) throw changed;
	const sections = findAll(
		root,
		(node) =>
			node.tag === "section" &&
			node.id === "module-pricing" &&
			findAll(node, (inner) => inner === tables[0]).length === 1,
	);
	if (sections.length !== 1) throw changed;
	const tableText = (cell: Node) => evidenceText(cell, changed);
	const head = findAll(tables[0], byTag("th"), "table").map(tableText);
	if (
		head.length !== 5 ||
		head[1] !== "Credit Price (Est.)" ||
		(head[2] !== "ToAPIs Price" && head[2] !== "Total per request") ||
		head[3] !== "Official API" ||
		head[4] !== "Savings"
	)
		throw changed;
	const rows: PriceRow[] = [];
	let group: string | undefined;
	for (const row of findAll(tables[0], byTag("tr"), "table")) {
		const cells = findAll(row, byTag("td"), "table");
		if (!cells.length) continue;
		if (cells.length === 1) group = tableText(cells[0]);
		else if (cells.length === 5)
			rows.push({
				label: tableText(cells[0]),
				credits: tableText(cells[1]),
				price: tableText(cells[2]),
				group,
			});
		else throw changed;
	}
	if (!rows.length) throw changed;
	return { rows, section: sections[0], table: tables[0], priceColumn: head[2] };
}

/** The cost each Common Cost Examples card shows, by its spec line. */
export function readCostExamples(root: Node): [string, string][] {
	const sections = findAll(root, byTag("section")).filter((section) =>
		findAll(section, byTag("h2")).some(
			(heading) => visibleText(heading) === "Common Cost Examples",
		),
	);
	const costs: [string, string][] = [];
	for (const article of sections.flatMap((section) => findAll(section, byTag("article")))) {
		const spec = findAll(article, byTag("p")).map(visibleText);
		const shown = findAll(article, byTag("div"))
			.filter((node) => node.children.every((child) => typeof child === "string"))
			.map((node) => /^\$(\d+(?:\.\d+)?)$/.exec(visibleText(node))?.[1])
			.filter((cost) => cost !== undefined);
		if (spec.length === 1 && shown.length === 1) costs.push([spec[0].toLowerCase(), shown[0]]);
	}
	return costs;
}

/**
 * The "Reference images" toggle in the price table's card: absent, showing base rates with "No
 * reference images" alone selected, or in another state.
 */
export function readReferenceToggle(card: Node): "absent" | "none" | "other" {
	const groups = labelledControls(card, "Reference images").filter(
		(node) => node.tag === "div" && node.role === "group",
	);
	if (!groups.length) return "absent";
	const states = selectorButtons(groups).map(
		(button) => `${visibleText(button)}=${button.pressed}`,
	);
	return states.join() === "No reference images=true,With reference images=false"
		? "none"
		: "other";
}

const labelledControls = (card: Node, label: string) =>
	findAll(card, (node) => node.label === label);

function selectorButtons(groups: readonly Node[]): Node[] {
	return groups.length === 1 && groups[0].role === "group"
		? findAll(groups[0], byTag("button"))
		: [];
}

const ordinaryTaskModes = [
	["Generate / Edit", "true"],
	["Image Upscale", "false"],
	["Layered Images", "false"],
] as const;

function showsOrdinaryTask(card: Node, changed: Error): boolean {
	const buttons = selectorButtons(labelledControls(card, "Task Mode"));
	if (buttons.length !== ordinaryTaskModes.length) return false;
	// Only the reviewed mode buttons may select a pricing state on this card.
	if (
		card.pressed != null ||
		findAll(card, (node) => node.pressed != null && !buttons.includes(node)).length
	)
		return false;
	const states = buttons.map((button) => ({
		label: evidenceText(button, changed),
		pressed: button.pressed,
	}));
	return ordinaryTaskModes.every(([label, pressed]) =>
		states.some((state) => state.label === label && state.pressed === pressed),
	);
}

export function checkOrdinarySelector(
	root: Node,
	section: Node,
	table: Node,
	changed: (what: string) => Error,
) {
	const cards = findAll(root, (node) => node.pricingCard === true);
	const [card] = cards;
	if (
		cards.length !== 1 ||
		!findAll(section, (node) => node === card).length ||
		!findAll(card, (node) => node === table).length
	)
		throw changed("an ambiguous or missing pricing card");
	const changedSelector = changed("an ambiguous or conflicting task selector");
	if (
		// This pricing card uses direct labels. An indirect label can override
		// aria-label or introduce a competing selector we cannot identify.
		card.indirectLabel ||
		card.label === "Reference images" ||
		card.label === "Task Mode" ||
		findAll(card, (node) => node.indirectLabel === true).length ||
		labelledControls(card, "Reference images").length ||
		!showsOrdinaryTask(card, changedSelector)
	)
		throw changedSelector;
}
