import { expect, test } from "bun:test";
import { temporaryStorage } from "../../../tests/fixtures/storage";
import { holdStarts, type RateKind, returnStart, takeStart } from "./rate-limits";

const rate = { count: 2, perMs: 1000 };

test("at most the allowed number of starts falls in any window, per provider and kind", async () => {
	await using opened = await temporaryStorage();
	const take = (now: number, kind: RateKind = "submit", provider = "a") =>
		opened.storage.transaction((tx) => takeStart(tx, { provider, kind }, rate, now));
	expect(await take(10_000)).toMatchObject({ taken: true });
	expect(await take(10_600)).toMatchObject({ taken: true });
	expect(await take(10_999)).toEqual({ taken: false, retryAt: 11_000 });
	expect(await take(10_999, "status")).toMatchObject({ taken: true });
	expect(await take(10_999, "submit", "b")).toMatchObject({ taken: true });
	expect(await take(11_000)).toMatchObject({ taken: true });
	expect(await take(11_000)).toEqual({ taken: false, retryAt: 11_600 });
});

test("a start that was never sent can be given back", async () => {
	await using opened = await temporaryStorage();
	const lane = { provider: "a", kind: "submit" } as const;
	const take = () => opened.storage.transaction((tx) => takeStart(tx, lane, rate, 1000));
	await take();
	const second = await take();
	expect(await take()).toMatchObject({ taken: false });
	if (second.taken) await opened.storage.transaction((tx) => returnStart(tx, second.start));
	expect(await take()).toMatchObject({ taken: true });
});

test("a provider's hold stops one kind until its latest deadline", async () => {
	await using opened = await temporaryStorage();
	const { storage } = opened;
	const lane = { provider: "a", kind: "upload" } as const;
	for (const until of [5000, 9000, 7000])
		await storage.transaction((tx) => holdStarts(tx, lane, until));
	const take = (now: number) => storage.transaction((tx) => takeStart(tx, lane, rate, now));
	expect(await take(8999)).toEqual({ taken: false, retryAt: 9000 });
	expect(await take(9000)).toMatchObject({ taken: true });
});
