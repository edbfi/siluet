import type { JsonObject } from "../src/lib/core/json";
import { type ModelSpec, modelKey } from "../src/lib/core/model";
import type { Price } from "../src/lib/core/price";
import { isPrice } from "../src/lib/server/catalog/check";
import { manyOf } from "./compare";
import type { Note, PriceBook, Priced } from "./source";

/**
 * Gives every model its price. One that cannot be read keeps its last price, also when the provider's
 * model pages could not be read but its prices could.
 */
export function applyPrices(
	models: ModelSpec[],
	previous: ModelSpec[],
	book: PriceBook,
	/** What the page of each model says about its price, by model key. */
	priceData: Map<string, JsonObject | undefined>,
) {
	const notes: Note[] = [];
	const before = new Map(previous.map((spec) => [modelKey(spec), spec]));
	const read = models.map((spec) => {
		const name = modelKey(spec);
		return { spec, last: before.get(name), priced: priceOf(book, spec, priceData.get(name)) };
	});
	const gone = read.filter(({ priced, last }) => priced.state === "none" && last?.price);
	// So many at once are more likely misread, and then every last price stays.
	const isMisread = new Set(gone.map(({ spec }) => spec.id)).size > manyOf(previous);

	const priced = read.map(({ spec, last, priced: { state, price, notes: own = [] } }) => {
		const note = (text: string, urgent?: true) =>
			notes.push({
				about: "price",
				subject: `${spec.operation} ${spec.id}`,
				text,
				...(urgent && { urgent }),
			});
		// The owner sees a total disappear, so a person should know why.
		const lostTotal = !!last?.price?.rule && !!price && !price.rule;
		notes.push(
			...own.map((it) =>
				lostTotal && it.about === "price" ? { ...it, urgent: true as const } : it,
			),
		);
		if (price && !(state === "unread" && last?.price)) return { ...spec, price };
		if (!last?.price) return withPrice(spec, undefined);
		if (state === "none" && !isMisread) {
			note("The provider no longer gives it a price.");
			return withPrice(spec, undefined);
		}
		// A price that could not be read was reported where that happened.
		if (state !== "unread")
			note(`Its price disappeared, so the one of ${last.price.readAt.slice(0, 10)} stays.`, true);
		return withPrice(spec, lastPrice(spec, last, last.price));
	});
	return { models: priced, notes };
}

/** A price that the app could not read would make it refuse the whole catalog. */
function priceOf(book: PriceBook, spec: ModelSpec, data: JsonObject | undefined): Priced {
	const unread = (text: string): Priced => ({
		state: "unread",
		notes: [{ about: "price", subject: spec.id, text, urgent: true }],
	});
	try {
		const priced = book.priceOf(spec, data);
		// As the app gets it, since JSON has no infinite numbers.
		const isUsable = !priced.price || isPrice(JSON.parse(JSON.stringify(priced.price)));
		return isUsable ? priced : unread("Its price has an unexpected shape.");
	} catch (error) {
		return unread((error as Error).message);
	}
}

function withPrice({ price: _, ...spec }: ModelSpec, price: Price | undefined): ModelSpec {
	return price ? { ...spec, price } : spec;
}

/** The last price keeps its date. Its total holds only for the options that it was read for. */
function lastPrice(spec: ModelSpec, last: ModelSpec, price: Price): Price {
	if (JSON.stringify(spec.input) === JSON.stringify(last.input)) return price;
	const { rule: _, ...rates } = price;
	return rates;
}
