import { expect, test } from "bun:test";
import type { Price } from "../../src/lib/core/price";
import { correctionFor, readReviewed } from "./review";

const price: Price = { currency: "USD", basis: "list", text: "$2 per image", readAt: "2026-01-01" };
const total: Price = { ...price, basis: "maximum", rule: { kind: "number", value: 2 } };

test("uses a reviewed reading only while what was reviewed stays the same", () => {
	const read = (basis: string[], print?: string, reader = () => total) => {
		const prices = print === undefined ? [] : [{ models: { "a-1": print }, note: "Reviewed." }];
		const reviewed = correctionFor({ prices }, "a-1");
		return readReviewed(price, { id: "a-1", reviewed, basis, what: "price text" }, reader);
	};
	const fail = () => {
		throw new Error("Not understood.");
	};
	expect(read(["b", "a"])).toEqual({ price: total });

	const { problem = "", ...failed } = read(["b", "a"], undefined, fail);
	const [, print = ""] = /^Not understood\. \[(\w+)\]$/.exec(problem) ?? [];
	expect(print).not.toBe("");
	expect(failed).toEqual({ price });

	expect(read(["a", "b"], print)).toEqual({ price: total });
	expect(read(["a", "b"], print, fail)).toEqual({ price, problem });

	let isRead = false;
	const stale = read(["a", "c"], print, () => {
		isRead = true;
		return total;
	});
	expect(isRead).toBeFalse();
	expect(stale).toEqual({
		price,
		problem: expect.stringMatching(
			/^The price text changed since it was reviewed\. It is now (\w+)\. \[\1\]$/,
		),
		needsReview: true,
	});
	expect(stale.problem).not.toContain(print);
});

test("finds the reviewed reading of a model by its ID", () => {
	const reviewed = { models: { "a-1": "print" }, note: "Reviewed." };
	expect(correctionFor({ prices: [reviewed] }, "a-1")).toBe(reviewed);
	expect(correctionFor({ prices: [reviewed] }, "a-2")).toBeUndefined();
	expect(correctionFor({}, "a-1")).toBeUndefined();
});
