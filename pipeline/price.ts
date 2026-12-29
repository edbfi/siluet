import { type ModelSpec, modelKey } from "../src/lib/core/model";
import type { Price } from "../src/lib/core/price";
import { isPrice } from "../src/lib/server/catalog/check";
import { manyOf } from "./compare";
import type { Draft, Note, PriceBook, Priced } from "./source";

/**
 * Gives every model its price. One that cannot be read keeps its last price, also when the provider's
 * model pages could not be read but its prices could.
 */
export function applyPrices(
	models: ModelSpec[],
	previous: ModelSpec[],
	book: PriceBook,
	/** What was read of each model this time, by model key. Without a `spec` it was not usable. */
	drafts: Map<string, Draft>,
) {
	const notes: Note[] = [];
	const before = new Map(previous.map((spec) => [modelKey(spec), spec]));
	const read = models.map((spec) => {
		const last = before.get(modelKey(spec));
		const draft = drafts.get(modelKey(spec));
		const priced = priceOf(book, spec, draft);
		const { price } = priced;
		// Only the last build saw the page that says whether a total is certain.
		if (!draft?.spec && last && !last.price?.rule && price) priced.price = withoutTotal(price);
		const isOver = priced.isNotFree && isZero(last?.price);
		return { spec, last, lastPrice: isOver ? undefined : last?.price, priced };
	});
	const gone = read.filter(({ priced, lastPrice }) => priced.state === "none" && lastPrice);
	// So many at once are more likely misread, and then every last price stays.
	const isMisread = new Set(gone.map(({ spec }) => spec.id)).size > manyOf(previous);

	const priced = read.map(
		({ spec, last, lastPrice, priced: { state, price, notes: own = [] } }) => {
			const note = (text: string, urgent?: true) =>
				notes.push({
					about: "price",
					subject: `${spec.operation} ${spec.id}`,
					text,
					...(urgent && { urgent }),
				});
			// The owner sees a total disappear, so a person should know why.
			const isNew = !!price && !(state === "unread" && lastPrice);
			const lostTotal = isNew && !!last?.price?.rule && !price.rule;
			notes.push(
				...own.map((it) =>
					lostTotal && it.about === "price" ? { ...it, urgent: true as const } : it,
				),
			);
			if (isNew) return { ...spec, price };
			if (!last || !lastPrice) return withPrice(spec, undefined);
			if (state === "none" && !isMisread) {
				note("The provider no longer gives it a price.");
				return withPrice(spec, undefined);
			}
			// A price that could not be read was reported where that happened.
			if (state !== "unread")
				note(`Its price disappeared, so the one of ${lastPrice.readAt.slice(0, 10)} stays.`, true);
			// Its total holds only for the options that it was read for.
			const isSame = JSON.stringify(spec.input) === JSON.stringify(last.input);
			return withPrice(spec, isSame ? lastPrice : withoutTotal(lastPrice));
		},
	);
	return { models: priced, notes };
}

/** A price that the app could not read would make it refuse the whole catalog. */
function priceOf(book: PriceBook, spec: ModelSpec, draft: Draft | undefined): Priced {
	const unread = (text: string): Priced => ({
		state: "unread",
		notes: [{ about: "price", subject: spec.id, text, urgent: true }],
	});
	try {
		const priced = book.priceOf(spec, draft);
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

const withoutTotal = ({ rule: _, ...rates }: Price): Price => rates;
const isZero = (price?: Price) => price?.rule?.kind === "number" && price.rule.value === 0;
