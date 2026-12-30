import type { Json } from "../../src/lib/core/json";
import type { Price } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import { fingerprint } from "../fingerprint";
import { findOption, leaves } from "../schema";
import type { Corrections, PriceCorrection } from "../source";

/** A price as read. `problem` says why it has no total. */
export type PriceReading = { price: Price; problem?: string; needsReview?: true };

/** The reviewed reading of a model's price, if it has one. */
export const correctionFor = ({ prices }: Corrections, id: string): PriceCorrection | undefined =>
	prices?.find(({ models }) => Object.hasOwn(models, id));

/**
 * Completes a price with its rule, or gives it back without one. A reviewed reading holds only while
 * the fingerprint of its basis is the one that was reviewed.
 */
export function readReviewed(
	price: Omit<Price, "rule">,
	{
		id,
		reviewed,
		basis,
		what,
	}: {
		id: string;
		reviewed: PriceCorrection | undefined;
		/** Everything that a reading depends on, in any order. */
		basis: string[];
		/** What was reviewed, as notes call it. */
		what: "price table" | "price text";
	},
	read: () => Price,
): PriceReading {
	const print = fingerprint(basis.toSorted().join("\n"));
	const needsReview = reviewed && reviewed.models[id] !== print;
	try {
		if (needsReview)
			throw new Error(`The ${what} changed since it was reviewed. It is now ${print}.`);
		return { price: read() };
	} catch (error) {
		const problem = `${(error as Error).message} [${print}]`;
		return { price, problem, ...(needsReview && { needsReview }) };
	}
}

/** What can be chosen for the options that a formula names, and for two that rarely come free. */
export function usedValues(formula: string, terms: Record<string, string>, schema: JsonSchema) {
	const namesIn = (text: string) => text.match(/[A-Za-z_][\w.]*/g) ?? [];
	const names = new Set(["resolution", "quality", ...namesIn(formula)]);
	// The loop also visits the names that it adds.
	for (const name of names)
		if (Object.hasOwn(terms, name))
			for (const inner of namesIn(terms[name] ?? "")) names.add(inner);
	return [...names].flatMap((name) =>
		leaves(findOption(schema, name.split(".")) as Json | undefined)
			.filter(([path]) => !path.some((key) => /^(?:title|description|examples)$/.test(key)))
			.map(([path, value]) => `${[name, ...path].join(".")}=${value}`),
	);
}
