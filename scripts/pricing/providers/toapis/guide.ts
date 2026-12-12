// Reads one public ToAPIs model guide: its quote data, embedded in the page's Next.js flight
// strings, checked against the price table the page shows. A guide that fails any check is not
// read at all.
import { creditUnits, isCreditRate } from "../../../../src/lib/shared/pricing/decimal.ts";
import type { GuideSpec } from "./catalog.ts";

export type GuideRate = Readonly<{ tier: Readonly<Record<string, string>>; usd: string }>;
/**
 * Per request: the number of reference images the base rate covers, and the charge for each
 * further reference when the page states one.
 */
export type GuideReferences = Readonly<{ covered: number; usdEach?: string }>;
export type GuideRates = Readonly<{ rates: readonly GuideRate[]; references?: GuideReferences }>;

export const toapisGuideUrl = (slug: string) => `https://toapis.com/model-guide/${slug}`;

type Visibility = "hidden" | "uncertain";

type Node = {
	tag: string;
	id?: string | null;
	href?: string | null;
	rel?: string | null;
	role?: string | null;
	label?: string | null;
	pressed?: string | null;
	pricingCard?: boolean;
	visibility?: Visibility;
	closedDetails?: boolean;
	children: (Node | string)[];
};

/** The page's elements with their text, so nested tables keep their own rows. */
function readTree(html: string, checkVisibility: boolean): Node {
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
				node.pricingCard = element.hasAttribute("data-single-model-pricing-card");
				if (element.tagName === "link") {
					node.rel = element.getAttribute("rel");
					node.href = element.getAttribute("href");
				} else if (element.tagName === "section") node.id = element.getAttribute("id");
				else if (element.tagName === "button") node.pressed = element.getAttribute("aria-pressed");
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
		if (/(?:^|;) *(?:display|visibility|content-visibility) *:/i.test(declarations))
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
function evidenceText(node: Node, changed: Error): string {
	const text = normalize(textOf(node));
	if (text !== normalize(textOf(node, false))) throw changed;
	return text;
}

function normalize(text: string): string {
	return text
		.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => entities[name])
		.replace(/\s+/g, " ")
		.trim();
}

/** Descendants that match, without entering a nested element that `stop` names. */
function findAll(node: Node, match: (node: Node) => boolean, stop?: string): Node[] {
	return node.children.flatMap((child) => {
		if (typeof child === "string") return [];
		const own = match(child) ? [child] : [];
		return child.tag === stop ? own : [...own, ...findAll(child, match, stop)];
	});
}

const byTag = (tag: string) => (node: Node) => node.tag === tag;

// One Next.js flight chunk: self.__next_f.push([1,"<JSON string literal>"]).
const flightChunk = /^self\.__next_f\.push\(\[\d+(?:,("(?:[^"\\]|\\.)*"))?\]\)$/;
const quoteMarker = "initialPricingRatesByModel";

/** The JSON object that starts at `start`, by bracket depth outside strings. */
function jsonObjectAt(text: string, start: number): string | undefined {
	if (text[start] !== "{") return;
	let depth = 0;
	let inString = false;
	for (let at = start; at < text.length; at++) {
		const character = text[at];
		if (inString) {
			if (character === "\\") at++;
			else if (character === '"') inString = false;
		} else if (character === '"') inString = true;
		else if (character === "{" || character === "[") depth++;
		else if (character === "}" || character === "]") {
			depth--;
			if (depth === 0) return text.slice(start, at + 1);
		}
	}
}

/** Native JSON parsing validates the syntax first. Only object keys have a colon after them. */
const jsonTokens = /("(?:[^"\\]|\\.)*")([ \t\r\n]*:[ \t\r\n]*)?|[{}]/g;

function hasDuplicateProperties(json: string): boolean {
	const objects: Set<string>[] = [];
	for (const [token, literal, property] of json.matchAll(jsonTokens)) {
		if (token === "{") objects.push(new Set());
		else if (token === "}") objects.pop();
		else if (property) {
			const name: string = JSON.parse(literal);
			const fields = objects[objects.length - 1];
			if (fields.has(name)) return true;
			fields.add(name);
		}
	}
	return false;
}

/** Flight model rows end at a newline. A T row has a hexadecimal UTF-8 byte length instead. */
function* flightModelRows(payload: string): Iterable<string> {
	const bytes = Buffer.from(payload);
	const invalid = new Error("Invalid Flight record.");
	let start = 0;
	while (start < bytes.length) {
		const colon = bytes.indexOf(":", start);
		if (colon < 0 || !/^[0-9a-f]*$/.test(bytes.toString("utf8", start, colon))) {
			throw invalid;
		}
		const body = colon + 1;
		if (bytes[body] === "T".charCodeAt(0)) {
			const comma = bytes.indexOf(",", body + 1);
			if (comma < 0) throw invalid;
			const length = bytes.toString("utf8", body + 1, comma);
			if (!/^[0-9a-f]+$/.test(length)) throw invalid;
			start = comma + 1 + Number.parseInt(length, 16);
			if (start > bytes.length) throw invalid;
		} else {
			const end = bytes.indexOf("\n", body);
			if (end < 0) throw invalid;
			const row = bytes.toString("utf8", body, end);
			if (/^[ \t\r]*[[{]/.test(row)) yield row;
			start = end + 1;
		}
	}
}

function readStandardQuoteJson(payload: string, title: string): string {
	const rateMaps: { row: string; json: string }[] = [];
	try {
		for (const row of flightModelRows(payload)) {
			// Only scan keys in valid JSON. Preserve their original spelling to detect duplicates
			// that JSON.parse would collapse in the enclosing record or in the rate map.
			JSON.parse(row);
			for (const match of row.matchAll(jsonTokens)) {
				if (match[2] && JSON.parse(match[1]) === quoteMarker) {
					rateMaps.push({ row, json: jsonObjectAt(row, match.index + match[0].length) ?? "" });
				}
			}
		}
	} catch {
		throw new Error(`Unreadable ToAPIs ${title} quote data.`);
	}
	if (rateMaps.length !== 1)
		throw new Error(`The ToAPIs ${title} quote data is ambiguous or missing.`);
	const { row, json } = rateMaps[0];
	if (hasDuplicateProperties(row)) {
		throw new Error(`The ToAPIs ${title} quote data has duplicate JSON properties.`);
	}
	return json;
}

/** The page's quote data by model, read from its flight strings in order. */
function readQuoteData(
	html: string,
	root: Node,
	title: string,
	requireUniqueProperties: boolean,
): Record<string, unknown> {
	const payload = findAll(root, byTag("script"))
		.map((script) => {
			const source = script.children.filter((child) => typeof child === "string").join("");
			const literal = flightChunk.exec(source.trim())?.[1];
			if (literal === undefined) return "";
			try {
				const chunk: unknown = JSON.parse(literal);
				return typeof chunk === "string" ? chunk : "";
			} catch {
				throw new Error(`Unreadable ToAPIs ${title} page data.`);
			}
		})
		.join("");
	let json: string;
	if (requireUniqueProperties) {
		json = readStandardQuoteJson(payload, title);
	} else {
		const key = `"${quoteMarker}":`;
		const start = payload.indexOf(key);
		if (start < 0 || payload.indexOf(key, start + 1) >= 0 || html.split(quoteMarker).length !== 2) {
			throw new Error(`The ToAPIs ${title} quote data has changed or is missing.`);
		}
		json = jsonObjectAt(payload, start + key.length) ?? "";
	}
	let data: unknown;
	try {
		data = JSON.parse(json);
	} catch {
		throw new Error(`Unreadable ToAPIs ${title} quote data.`);
	}
	if (!isRecord(data)) throw new Error(`The ToAPIs ${title} quote data has changed or is missing.`);
	return data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A rate in the page data as a bounded positive decimal string. */
function decimal(value: unknown): string | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return;
	const text = String(value);
	return /^\d+(?:\.\d+)?$/.test(text) && isCreditRate(text) ? text : undefined;
}

/** Whether `usd` rounds half up to `shown`, which the page writes to at most 4 places. */
function roundsTo(usd: string, shown: string): boolean {
	if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/.test(shown)) return false;
	return ((creditUnits(usd) + 50n) / 100n) * 100n === creditUnits(shown);
}

type PriceRow = { label: string; price: string; group: string | undefined };

/**
 * The rows of the one table headed by Item / Spec, below any group headings, and the pricing
 * section and table nodes used to locate their controls.
 */
function readPriceTable(root: Node, title: string) {
	const tables = findAll(root, byTag("table")).filter((table) => {
		const head = findAll(table, byTag("th"), "table").map((cell) => normalize(textOf(cell)));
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
			rows.push({ label: tableText(cells[0]), price: tableText(cells[2]), group });
		else throw changed;
	}
	if (!rows.length) throw changed;
	return { rows, section: sections[0], table: tables[0] };
}

/** The cost each Common Cost Examples card shows, by its spec line. */
function readCostExamples(root: Node): [string, string][] {
	const sections = findAll(root, byTag("section")).filter((section) =>
		findAll(section, byTag("h2")).some(
			(heading) => normalize(textOf(heading)) === "Common Cost Examples",
		),
	);
	const costs: [string, string][] = [];
	for (const article of sections.flatMap((section) => findAll(section, byTag("article")))) {
		const spec = findAll(article, byTag("p")).map((node) => normalize(textOf(node)));
		const shown = findAll(article, byTag("div"))
			.filter((node) => node.children.every((child) => typeof child === "string"))
			.map((node) => /^\$(\d+(?:\.\d+)?)$/.exec(normalize(textOf(node)))?.[1])
			.filter((cost) => cost !== undefined);
		if (spec.length === 1 && shown.length === 1) costs.push([spec[0].toLowerCase(), shown[0]]);
	}
	return costs;
}

/**
 * The "Reference images" toggle in the price table's card: absent, showing base rates with "No
 * reference images" alone selected, or in another state.
 */
function readReferenceToggle(card: Node): "absent" | "none" | "other" {
	const groups = labelledControls(card, "Reference images").filter(
		(node) => node.tag === "div" && node.role === "group",
	);
	if (!groups.length) return "absent";
	const states = selectorButtons(groups).map(
		(button) => `${normalize(textOf(button))}=${button.pressed}`,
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
	const states = buttons.map((button) => ({
		label: evidenceText(button, changed),
		pressed: button.pressed,
	}));
	return ordinaryTaskModes.every(([label, pressed]) =>
		states.some((state) => state.label === label && state.pressed === pressed),
	);
}

/** The Standard guide embeds ordinary, upscale and layer rows under a single pricing card. */
function ordinaryRows(
	rows: readonly unknown[],
	shown: readonly PriceRow[],
	resolutions: readonly string[],
	changed: (what: string) => Error,
) {
	const ordinary = new Map<string, Record<string, unknown>>();
	for (const row of rows) {
		if (!isRecord(row) || !isRecord(row.params)) throw changed("unreadable task parameters");
		const { resolution, task } = row.params;
		const hasTask = Object.hasOwn(row.params, "task");
		if (
			typeof resolution !== "string" ||
			!resolutions.includes(resolution) ||
			Object.keys(row.params).length !== (hasTask ? 2 : 1)
		)
			throw changed("unexpected task parameters");
		const resolutionKey = `resolution=${resolution}`;
		if (hasTask) {
			if (task !== "upscale" && task !== "layer") throw changed("unknown task mode");
			if (
				row.key !== `${resolutionKey}|task=${task}` &&
				row.key !== `task=${task}|${resolutionKey}`
			)
				throw changed("the row key and task parameters disagree");
			continue;
		}
		if (row.key !== resolutionKey) throw changed("the row key and task parameters disagree");
		if (ordinary.has(resolution)) throw changed("an ordinary tier appears twice");
		ordinary.set(resolution, row);
	}
	if (ordinary.size !== resolutions.length || shown.length !== resolutions.length)
		throw changed("missing ordinary tiers or a visible table for another mode");
	const seen = new Set<string>();
	return shown.map(({ label, group }) => {
		const tier = label.toUpperCase();
		const row = ordinary.get(tier);
		if (group || !row || seen.has(tier))
			throw changed("the visible table differs from the ordinary tiers");
		seen.add(tier);
		return row;
	});
}

const referenceNote = "Includes 1 reference image.";
const quotingPrice = /^Quoting…\s*\/\s*req\b/;

function tierParts(tier: Readonly<Record<string, string>>): string[] {
	return Object.values(tier)
		.filter((value) => value !== "true" && value !== "false")
		.map((value) => value.toLowerCase());
}

function sameParts(label: string, tier: Readonly<Record<string, string>>): boolean {
	const parts = tierParts(tier);
	if (!parts.length) return label === "Default";
	const shown = label.split("·").map((part) => part.trim().toLowerCase());
	return shown.length === parts.length && parts.every((part) => shown.includes(part));
}

/** One model's rates from its guide page, or an error naming what changed. */
export function readGuide(html: string, spec: GuideSpec): GuideRates {
	const { model, title, ordinaryTask } = spec;
	const root = readTree(html, ordinaryTask !== undefined);
	const canonical = findAll(root, (node) => node.tag === "link" && node.rel === "canonical");
	if (canonical.length !== 1 || canonical[0].href !== toapisGuideUrl(spec.slug)) {
		throw new Error(`Unexpected ToAPIs canonical URL for ${title}.`);
	}
	const main = findAll(root, byTag("main"));
	const headings = main.flatMap((node) => findAll(node, byTag("h1")));
	const changedTitle = new Error(`Unexpected ToAPIs page title for ${title}.`);
	if (
		main.length !== 1 ||
		headings.length !== 1 ||
		evidenceText(headings[0], changedTitle) !== title
	) {
		throw changedTitle;
	}

	const { rows: shown, section, table } = readPriceTable(main[0], title);
	const changed = (what: string) =>
		new Error(`The ToAPIs ${title} quote data has changed: ${what}.`);
	if (ordinaryTask) {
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
			labelledControls(card, "Reference images").length ||
			!showsOrdinaryTask(card, changedSelector)
		)
			throw changedSelector;
	}
	const data = readQuoteData(html, root, title, ordinaryTask !== undefined);
	const record = Object.hasOwn(data, model) ? data[model] : undefined;
	if (!isRecord(record) || record.model !== model) {
		throw new Error(`The ToAPIs ${title} quote data has changed or is missing.`);
	}
	if (record.sales_region !== "global") throw changed("not the global site");
	if (record.currency !== "USD") throw changed("not in USD");
	const dataRows = record.rows;
	if (!Array.isArray(dataRows)) throw changed("its quote rows are missing");
	const toggle = ordinaryTask ? "absent" : readReferenceToggle(section);
	const rows = ordinaryTask
		? ordinaryRows(dataRows, shown, ordinaryTask.resolutions, changed)
		: dataRows;
	if (rows.length !== shown.length) throw changed("its rows differ from the visible table");

	const tokens = spec.unit === "million-total-tokens";
	const costs = readCostExamples(main[0]);
	const seen = new Set<string>();
	let counted: boolean | undefined;
	let noted = 0;
	const referenceRates = new Set<string | undefined>();
	const rates = rows.map((row: unknown, index): GuideRate => {
		if (!isRecord(row) || !isRecord(row.quote)) throw changed("a row has no quote");
		const { quote } = row;
		if (quote.model !== model) throw changed("a row quotes another model");
		const params = row.params ?? {};
		if (!isRecord(params)) throw changed("unreadable parameters");
		// Standard requires per-image billing, even if a different charge type quotes the same amount.
		if (
			tokens
				? quote.charge_type !== "per_token" ||
					quote.price_basis !== "total_tokens" ||
					quote.unit !== "1m_tokens"
				: (ordinaryTask || quote.charge_type !== "per_request") &&
					!chargesForOneImage(quote, params, ordinaryTask !== undefined)
		)
			throw changed("another charge type");
		const usd = decimal(quote.unit_price);
		if (!usd) throw changed("an unreadable rate");
		// A quote whose estimate adds to its rate charges something this rate does not show.
		if (quote.estimated_price !== quote.unit_price) throw changed("an estimate above the rate");

		// The billed parameters: the spec's tier, its fixed values, and a reference count.
		const tier: Record<string, string> = {};
		const expected = new Set([...spec.tier, ...Object.keys(spec.fixed ?? {})]);
		const count = Object.hasOwn(params, "input_image_count");
		for (const [key, value] of Object.entries(params)) {
			const text =
				typeof value === "string" || typeof value === "boolean" ? String(value) : undefined;
			if (key === "input_image_count") {
				if (value !== 1) throw changed("unexpected parameters");
			} else if (!expected.has(key) || text === undefined) {
				throw changed("unexpected parameters");
			} else if (spec.fixed && Object.hasOwn(spec.fixed, key)) {
				if (spec.fixed[key] !== text) throw changed("unexpected parameters");
			} else tier[key] = text;
		}
		if (spec.tier.some((key) => !Object.hasOwn(tier, key))) throw changed("unexpected parameters");
		if (counted !== undefined && counted !== count) throw changed("unexpected parameters");
		counted = count;
		const name = spec.tier.map((key) => `${key}=${tier[key].toLowerCase()}`).join("|");
		if (seen.has(name)) throw changed(`a tier appears twice`);
		seen.add(name);
		const surcharge = quote.input_image_unit_price;
		referenceRates.add(
			surcharge === undefined || (ordinaryTask && surcharge === 0)
				? undefined
				: (decimal(surcharge) ?? "invalid"),
		);

		// The page shows each rate rounded to 4 places, or "Quoting…" with a Common Cost Example.
		const display =
			typeof quote.display_price === "string"
				? /^\$\$(\d+(?:\.\d+)?)(\/1M total tokens)?$/.exec(quote.display_price)
				: null;
		if (!display || !roundsTo(usd, display[1]) || Boolean(display[2]) !== tokens) {
			throw changed("the display price does not match the rate");
		}
		const { label, price, group } = shown[index];
		if (
			tokens &&
			!(
				(tier.has_video_input === "true" && group === "With video input") ||
				(tier.has_video_input === "false" && group === "Without video input")
			)
		)
			throw changed("a visible heading for another video input tier");
		const note = label.endsWith(referenceNote);
		if (note) noted++;
		const plain = note ? label.slice(0, -referenceNote.length).trim() : label;
		if (!sameParts(plain, tier)) throw changed(`a visible label for another tier`);
		// The table shows base rates only without references, which a per-image table must state.
		if (
			!ordinaryTask &&
			(quote.charge_type === "per_image" ? toggle !== "none" : toggle === "other")
		) {
			throw changed("a price table not shown without reference images");
		}
		// A table shown without reference images prices none.
		if (toggle === "none" && (count || note)) {
			throw changed("a reference priced in a table shown without reference images");
		}
		// The page shows each rate per unit of its charge: a request, a delivered image or tokens.
		// Only a per-request row may show "Quoting…" in place of its price.
		const unit = tokens ? "1M total tokens" : quote.charge_type === "per_image" ? "image" : "req";
		const visible = new RegExp(`^\\$(\\d+(?:\\.\\d+)?)\\s*/\\s*${unit}(?=~|$)`).exec(price);
		if (visible) {
			if (!roundsTo(usd, visible[1])) throw changed("a visible price the rate does not round to");
		} else if (unit !== "req" || !quotingPrice.test(price)) {
			throw changed("a visible price in another form");
		} else {
			const example = costs.filter(([line]) =>
				sameParts(line.split("·").slice(0, -1).join("·").trim(), tier),
			);
			if (example.length !== 1 || !roundsTo(usd, example[0][1])) {
				throw changed("no visible price or Common Cost Example for a rate");
			}
		}
		return { tier, usd };
	});
	// Rows priced for one reference say so on every row, or once under the table.
	const statusNote = findAll(main[0], (node) => node.tag === "p" && node.role === "status").some(
		(node) =>
			ordinaryTask
				? evidenceText(node, changed("the included reference disclosure is ambiguous")).includes(
						referenceNote,
					)
				: normalize(textOf(node)).startsWith(referenceNote),
	);
	if (counted ? !(noted === rows.length || (noted === 0 && statusNote)) : noted > 0 || statusNote)
		throw changed("the included reference is stated differently");
	if (tokens) {
		if (referenceRates.size !== 1 || !referenceRates.has(undefined) || counted) {
			throw changed("a reference rate on a token rate");
		}
		return { rates };
	}
	return {
		rates,
		references: readReferences(
			record,
			referenceRates,
			counted === true,
			ordinaryTask?.includedReferences,
			changed,
		),
	};
}

/**
 * Whether a delivered-image rate covers the one-result request at the quoted rate.
 * The Seedream 5.5 API page says "Billing uses the per-delivered-image mode (`per_image`)",
 * "Each output image is billed by its resolution tier", and "Ordinary generation returns one
 * image" (2026-12-09).
 * With `requireFullTier`, Nano Banana 3 Standard requires the default result conditions
 * to match every quoted tier parameter.
 */
function chargesForOneImage(
	quote: Record<string, unknown>,
	params: Record<string, unknown>,
	requireFullTier = false,
): boolean {
	if (
		quote.charge_type !== "per_image" ||
		quote.price_basis !== "results" ||
		quote.unit !== "image" ||
		quote.max_results !== 1
	)
		return false;
	const results = quote.result_rates;
	if (!isRecord(results) || Object.keys(results).join() !== "default") return false;
	const result = results.default;
	if (!isRecord(result) || Object.keys(result).sort().join() !== "conditions,unit_price")
		return false;
	const { conditions } = result;
	return (
		result.unit_price === quote.unit_price &&
		isRecord(conditions) &&
		(!requireFullTier || Object.keys(conditions).length === Object.keys(params).length) &&
		Object.entries(conditions).every(
			([key, value]) => Object.hasOwn(params, key) && params[key] === value,
		)
	);
}

/** Optional capability fields must agree with the documented ordinary-operation allowance. */
function agreesWithIncludedReferences(capability: unknown, included: number): boolean {
	if (capability === undefined) return true;
	if (!isRecord(capability)) return false;
	const reviewed: Record<string, number | boolean> = {
		enabled: true,
		min_count: 0,
		max_count: included,
		free_count: included,
		input_image_unit_price: 0,
	};
	return Object.entries(capability).every(
		([field, value]) => Object.hasOwn(reviewed, field) && reviewed[field] === value,
	);
}

/** What a request's reference images add, from the record's capability and its rows. */
function readReferences(
	record: Record<string, unknown>,
	perRow: Set<string | undefined>,
	counted: boolean,
	included: number | undefined,
	changed: (what: string) => Error,
): GuideReferences {
	const { capabilities } = record;
	const capability = isRecord(capabilities) ? capabilities.reference_image : undefined;
	const capabilityRate = isRecord(capability) ? capability.input_image_unit_price : undefined;
	if (perRow.size !== 1) throw changed("the reference rate differs by row");
	const [rowRate] = perRow;
	if (included !== undefined) {
		// The API contract supplies the allowance. The public quote must still agree that count
		// only affects routing, with no count-specific row or extra reference price.
		const count = isRecord(record.param_schema) ? record.param_schema.input_image_count : undefined;
		if (
			counted ||
			rowRate !== undefined ||
			(capabilities !== undefined && !isRecord(capabilities)) ||
			!agreesWithIncludedReferences(capability, included) ||
			!isRecord(count) ||
			count.type !== "integer" ||
			count.min !== 0 ||
			count.max !== included ||
			!Array.isArray(count.affects) ||
			count.affects.length !== 1 ||
			count.affects[0] !== "routing"
		)
			throw changed("the guide differs from the API contract for included references");
		return { covered: included };
	}
	if (rowRate === undefined) {
		if (capabilityRate !== undefined) throw changed("the reference rate differs by row");
		// Rows priced for one reference cover one; any other count is not priced.
		return { covered: counted ? 1 : 0 };
	}
	// A rate per reference on rows priced for a count would make the count's charge ambiguous.
	if (counted || !isRecord(capability) || decimal(capabilityRate) !== rowRate) {
		throw changed("the reference rate is ambiguous");
	}
	const free = capability.free_count;
	if (typeof free !== "number" || !Number.isSafeInteger(free) || free < 0) {
		throw changed("the reference allowance is unreadable");
	}
	return { covered: free, usdEach: rowRate };
}
