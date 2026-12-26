import { type ModelKey, type ModelSpec, modelKey } from "../src/lib/core/model";
import type { JsonSchema } from "../src/lib/core/schema";
import type { Draft, Reading } from "./read";
import { options } from "./schema";
import type { Note } from "./source";

export type Changes = {
	added: ModelKey[];
	changed: { model: ModelKey; what: string[] }[];
	withdrawn: ModelKey[];
	/** Not readable this time, so the last good version stays. */
	kept: ModelKey[];
};

/**
 * Combines a checked build with the last one. It throws when so many models disappear at once that a
 * misread source is more likely than a real change.
 */
export function compare(
	previous: ModelSpec[],
	{ passed, failed, excluded }: Record<"passed" | "failed" | "excluded", Draft[]>,
	{ listings, unread, isIncomplete }: Pick<Reading, "listings" | "unread" | "isIncomplete">,
) {
	const notes: Note[] = [];
	const changes: Changes = { added: [], changed: [], withdrawn: [], kept: [] };
	const before = new Map(previous.map((spec) => [modelKey(spec), spec]));
	const broken = new Set(failed.map(({ key }) => modelKey(key)));
	const unwanted = new Set(excluded.map(({ key }) => modelKey(key)));
	const models: ModelSpec[] = [];
	const complete = !unread.length && !isIncomplete;
	const limit = Math.max(5, previous.length / 10);
	const unpriced = passed.filter(
		({ key, spec, hasNoPrice }) =>
			hasNoPrice && spec && !spec.price && before.get(modelKey(key))?.price,
	);
	// So many at once are more likely misread, and then every last price stays.
	const unpricedIds = new Set(unpriced.map(({ key }) => key.id));
	const withdrawnPrices = new Set(unpricedIds.size > limit ? [] : unpriced);
	for (const draft of passed) {
		const { key, spec: read, isPriceUnread } = draft;
		if (!read) continue;
		const last = before.get(modelKey(key));
		const lostPrice = read.price ? undefined : last?.price;
		const isPriceGone = withdrawnPrices.has(draft);
		if (isPriceGone)
			notes.push({
				about: "price",
				subject: `${key.operation} ${key.id}`,
				text: "The provider no longer gives it a price.",
			});
		// A price that could not be read was reported where that happened.
		else if (lostPrice && !isPriceUnread)
			notes.push({
				about: "price",
				subject: `${key.operation} ${key.id}`,
				text: `Its price disappeared, so the one of ${lostPrice.readAt.slice(0, 10)} stays.`,
				urgent: true,
			});
		const keepsPrice = isPriceUnread || (lostPrice && !isPriceGone);
		const spec = keepsPrice && last?.price ? withLastPrice(read, last) : read;
		before.delete(modelKey(key));
		if (last && lostMostOptions(last, spec)) {
			notes.push({
				about: "model",
				subject: `${key.operation} ${key.id}`,
				text: "Most of its options disappeared, so the last version stays.",
				urgent: true,
			});
			models.push(isPriceGone ? { ...last, price: undefined } : last);
			changes.kept.push(key);
			continue;
		}
		models.push(spec);
		const what = last ? differences(last, spec) : [];
		if (!last) changes.added.push(key);
		else if (what.length) changes.changed.push({ model: key, what });
	}
	for (const [name, last] of before) {
		const { provider, operation, id } = last;
		const key = { provider, operation, id };
		const listed = listings.filter((ids) => ids.has(id)).length;
		// A model that every listing still has only lost this one operation.
		const isGone = listed === 0 || listed === listings.length;
		if (unwanted.has(name) || (complete && !broken.has(name) && isGone)) {
			changes.withdrawn.push(key);
			continue;
		}
		const isUnread = broken.has(name) || !complete;
		models.push(isUnread ? last : { ...last, possiblyWithdrawn: true });
		changes.kept.push(key);
	}
	if (changes.withdrawn.length > limit)
		throw new Error(
			`${changes.withdrawn.length} of ${previous.length} models disappeared at once. Check the source.`,
		);
	models.sort((a, b) => compareText(a.id, b.id) || compareText(a.operation, b.operation));
	return { models, changes, notes };
}

/** The last price keeps its date. Its total holds only for the options that it was read for. */
function withLastPrice(spec: ModelSpec, { price, input }: ModelSpec): ModelSpec {
	if (!price || same(input, spec.input)) return { ...spec, price };
	const { rule: _, ...rates } = price;
	return { ...spec, price: rates };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const names = (spec: ModelSpec) => new Set(options(spec.input).map(([path]) => path.join(".")));

function lostMostOptions(last: ModelSpec, next: ModelSpec) {
	const now = names(next);
	const then = [...names(last)];
	return then.length >= 4 && then.filter((name) => now.has(name)).length < then.length / 2;
}

/** An option without the options inside it, which are compared on their own. */
function withoutOptions({ properties: _, items, ...own }: JsonSchema): JsonSchema {
	return items ? { ...own, items: withoutOptions(items) } : own;
}

function differences(last: ModelSpec, next: ModelSpec): string[] {
	const [then, now] = [names(last), names(next)];
	const what = [
		...[...now].filter((name) => !then.has(name)).map((name) => `Added ${name}`),
		...[...then].filter((name) => !now.has(name)).map((name) => `Removed ${name}`),
	];
	const later = new Map(options(next.input).map(([path, option]) => [path.join("."), option]));
	for (const [path, option] of options(last.input)) {
		const other = later.get(path.join(".")) ?? option;
		if (!same(withoutOptions(option), withoutOptions(other)))
			what.push(`Changed ${path.join(".")}`);
	}
	const price = ({ price }: ModelSpec) => price && { ...price, readAt: "" };
	if (!same(price(last), price(next))) what.push("Changed the price");
	if (last.title !== next.title || last.description !== next.description)
		what.push("Changed the title or description");
	if (last.possiblyWithdrawn !== next.possiblyWithdrawn)
		what.push(next.possiblyWithdrawn ? "Dropped from one listing" : "Back in every listing");
	return what;
}
