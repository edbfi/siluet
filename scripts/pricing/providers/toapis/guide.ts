// Reads one public ToAPIs model guide: its quote data, embedded in the page's Next.js flight
// strings, checked against the price table the page shows. A guide that fails any check is not
// read at all.
import type { GuideSpec } from "./catalog.ts";
import { readQuoteData } from "./guide/flight.ts";
import { isRecord, ordinaryRows } from "./guide/quotes.ts";
import { reconcileRows } from "./guide/reconcile.ts";
import { readReferences } from "./guide/references.ts";
import { checkOrdinarySelector, readPriceTable, readReferenceToggle } from "./guide/table.ts";
import { byTag, evidenceText, findAll, readTree } from "./guide/tree.ts";

export type GuideRate = Readonly<{ tier: Readonly<Record<string, string>>; usd: string }>;
/**
 * Per request: the number of reference images the base rate covers, and the charge for each
 * further reference when the page states one.
 */
export type GuideReferences = Readonly<{ covered: number; usdEach?: string }>;
export type GuideRates = Readonly<{ rates: readonly GuideRate[]; references?: GuideReferences }>;

export const toapisGuideUrl = (slug: string) => `https://toapis.com/model-guide/${slug}`;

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

	const { rows: shown, section, table, priceColumn } = readPriceTable(main[0], title);
	const changed = (what: string) =>
		new Error(`The ToAPIs ${title} quote data has changed: ${what}.`);
	if (ordinaryTask) {
		if (priceColumn !== "ToAPIs Price") throw changed("a request total column");
		checkOrdinarySelector(root, section, table, changed);
	}
	const data = readQuoteData(
		html,
		root,
		title,
		ordinaryTask !== undefined || spec.durationTier !== undefined,
	);
	const record = Object.hasOwn(data, model) ? data[model] : undefined;
	if (!isRecord(record) || record.model !== model) {
		throw new Error(`The ToAPIs ${title} quote data has changed or is missing.`);
	}
	if (record.sales_region !== "global") throw changed("not the global site");
	if (record.currency !== "USD") throw changed("not in USD");
	const dataRows = record.rows;
	if (!Array.isArray(dataRows)) throw changed("its quote rows are missing");
	if (ordinaryTask && record.default_row_key !== "resolution=1K")
		throw changed("another default tier");
	const toggle = ordinaryTask ? "absent" : readReferenceToggle(section);
	const rows = ordinaryTask
		? ordinaryRows(dataRows, shown, ordinaryTask.resolutions, changed)
		: dataRows;
	if (rows.length !== shown.length) throw changed("its rows differ from the visible table");

	const { rates, counted, referenceRates } = reconcileRows(
		spec,
		rows,
		shown,
		main[0],
		toggle,
		changed,
	);
	if (spec.unit === "million-total-tokens") {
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
