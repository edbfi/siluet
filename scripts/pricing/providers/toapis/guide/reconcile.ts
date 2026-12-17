import { creditUnits, isCreditRate } from "../../../../../src/lib/shared/pricing/decimal.ts";
import { creditsPerUsd, type GuideSpec } from "../catalog.ts";
import type { GuideRate } from "../guide.ts";
import { decimal, readQuote } from "./quotes.ts";
import { type PriceRow, readCostExamples, type readReferenceToggle } from "./table.ts";
import { evidenceText, findAll, type Node, visibleText } from "./tree.ts";

/** Whether `usd` rounds half up to `shown`, which the page writes to at most 4 places. */
function roundsTo(usd: string, shown: string): boolean {
	if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/.test(shown)) return false;
	return ((creditUnits(usd) + 50n) / 100n) * 100n === creditUnits(shown);
}

const referenceNote = "Includes 1 reference image.";
const quotingPrice = /^Quoting…\s*\/\s*req\b/;
// Standard may append a budget example (e.g. "~500 image / $10") to its USD rate.
const standardPrice = /^\$(\d+(?:\.\d+)?)\s*\/\s*image(?:~\d+ image \/ \$10)?$/;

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

/** Match each quoted rate to the visible tier and price in table order. */
export function reconcileRows(
	spec: GuideSpec,
	rows: readonly unknown[],
	shown: readonly PriceRow[],
	main: Node,
	toggle: ReturnType<typeof readReferenceToggle>,
	changed: (what: string) => Error,
) {
	const { ordinaryTask } = spec;
	const tokens = spec.unit === "million-total-tokens";
	const costs = readCostExamples(main);
	const seen = new Set<string>();
	let counted: boolean | undefined;
	let noted = 0;
	const referenceRates = new Set<string | undefined>();
	const rates = rows.map((row: unknown, index): GuideRate => {
		const { quote, usd, tier, count } = readQuote(row, spec, changed);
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
		const { label, credits, price, group } = shown[index];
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
		// ordinaryRows already matched the full label, including the delivery notice.
		if (ordinaryTask) {
			const amount = /^(\d+(?:\.\d+)?) credits \/ image$/.exec(credits)?.[1];
			if (!isCreditRate(amount) || creditUnits(amount) !== creditUnits(usd) * BigInt(creditsPerUsd))
				throw changed("the estimated credits per image differ from the rate");
		} else if (!sameParts(plain, tier)) throw changed("a visible label for another tier");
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
		const visible = ordinaryTask
			? standardPrice.exec(price)
			: new RegExp(`^\\$(\\d+(?:\\.\\d+)?)\\s*/\\s*${unit}(?=~|$)`).exec(price);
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
		return { tier: spec.durationTier ? { ...tier, duration: spec.durationTier } : tier, usd };
	});

	// Rows priced for one reference say so on every row, or once under the table.
	const statusNote = findAll(main, (node) => node.tag === "p" && node.role === "status").some(
		(node) =>
			ordinaryTask
				? evidenceText(node, changed("the included reference disclosure is ambiguous")).includes(
						referenceNote,
					)
				: visibleText(node).startsWith(referenceNote),
	);
	if (counted ? !(noted === rows.length || (noted === 0 && statusNote)) : noted > 0 || statusNote)
		throw changed("the included reference is stated differently");
	return { rates, counted, referenceRates };
}
