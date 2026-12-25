import { expect, test } from "bun:test";
import { readPriceList } from "../prices/price-list";
import type { Get, Source } from "../source";
import { pack, record, replay, unpack } from "./prices";

const account = "https://example.com/account";
const source = {
	provider: "demo",
	format: "doc-pages",
	prices: { account, public: "https://example.com/open" },
} as unknown as Source;
const page = (id: string, next_cursor: string | null) => {
	const prices = [{ unit_price: "0.05" }];
	const data = {
		items: [{ id, prices }],
		meta: { currency: "USD", region: "global" },
		next_cursor,
	};
	return JSON.stringify({ data });
};
const pages: Get = async (url, { token } = {}) => {
	if (token !== "secret") throw new Error("The token is missing.");
	return url === account ? page("one", "2") : page("two", null);
};

test("hands over every page of a price list without its token", async () => {
	const replies = await record(source, "secret", pages);
	const text = pack(replies);
	expect(Object.keys(replies)).toEqual([account, `${account}?cursor=2`]);
	expect(unpack(text)).toEqual(replies);

	const asked: unknown[] = [];
	const get = replay(unpack(text), async (...request) => {
		asked.push(request);
		return "[]";
	});
	if (source.format !== "doc-pages") throw new Error("The source changed.");
	const { notes } = await readPriceList(source.prices, get, "", "recorded");
	expect(notes.filter(({ subject }) => subject === account)).toEqual([]);
	expect(asked).toEqual([[source.prices.public]]);
});

test("reads nothing without a token, and stops when a list cannot be read", async () => {
	expect(pack(await record(source, undefined, pages))).toBe("");
	expect(unpack("")).toEqual({});
	expect(record(source, "wrong", pages)).rejects.toThrow("The token is missing.");
});
