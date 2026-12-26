import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { sql } from "drizzle-orm";
import { fixtureDriver, fixtureKeys } from "../../../tests/fixtures/driver";
import { temporaryStorage } from "../../../tests/fixtures/storage";
import { createDiagnostics } from "./diagnostics";
import { createProviderKeys } from "./provider-keys";

let opened: Awaited<ReturnType<typeof temporaryStorage>>;
let time: number;
beforeEach(async () => {
	opened = await temporaryStorage();
	time = 1_000_000;
});
afterEach(() => opened[Symbol.asyncDispose]());
function create() {
	const diagnostics = createDiagnostics(opened.storage, () => time);
	return {
		diagnostics,
		keys: createProviderKeys(opened.storage, [fixtureDriver], diagnostics, { now: () => time }),
	};
}

test("a key is checked, stored encrypted, replaced and removed", async () => {
	const { keys } = create();
	expect(await keys.statuses()).toEqual([
		{ id: "fixture", name: "Fixture Provider", state: "disconnected", checkedAt: null },
	]);
	expect(await keys.credential("fixture")).toBeNull();
	expect(await keys.connect(fixtureDriver, ` ${fixtureKeys.valid}\n`)).toBe("connected");
	expect(await keys.credential("fixture")).toEqual({ key: fixtureKeys.valid, revision: 1 });
	expect(await keys.statuses()).toMatchObject([{ state: "connected", checkedAt: time }]);
	const stored = await opened.storage.use((db) => db.all(sql`SELECT * FROM provider_key`));
	expect(JSON.stringify(stored)).not.toContain(fixtureKeys.valid);

	time += 5000;
	expect(await keys.check(fixtureDriver)).toBe("valid");
	expect(await keys.statuses()).toMatchObject([{ checkedAt: time }]);
	expect(await keys.connect(fixtureDriver, fixtureKeys.valid)).toBe("connected");
	expect((await keys.credential("fixture"))?.revision).toBe(2);
	await keys.remove(fixtureDriver);
	expect(await keys.credential("fixture")).toBeNull();
	expect(await keys.check(fixtureDriver)).toBe("missing");
	await keys.connect(fixtureDriver, fixtureKeys.valid);
	expect((await keys.credential("fixture"))?.revision).toBe(4);
});

test("a key that is refused or cannot be checked is not saved, and the owner can see why", async () => {
	const { keys, diagnostics } = create();
	for (const [value, outcome] of [
		["", "malformed"],
		["two words", "malformed"],
		["k".repeat(1025), "malformed"],
		["wrong", { refused: "The key [withheld] has expired." }],
		[fixtureKeys.offline, "unreachable"],
	] as const)
		expect(await keys.connect(fixtureDriver, value)).toEqual(outcome);
	expect(await keys.credential("fixture")).toBeNull();
	expect((await diagnostics.list({})).events.map(({ message }) => message)).toEqual([
		"Siluet could not check the Fixture Provider API key.",
		"Fixture Provider did not accept the API key.",
	]);
});

test("a stored key that does not open is reported, not used", async () => {
	const { keys } = create();
	await keys.connect(fixtureDriver, fixtureKeys.valid);
	await opened.storage.use((db) => db.run(sql`UPDATE provider_key SET revision=9`));
	expect(await keys.credential("fixture")).toBeNull();
	expect(await keys.statuses()).toMatchObject([{ state: "unreadable" }]);
});

test("the balance needs a key, and a provider that does not answer only leaves it out", async () => {
	const { keys } = create();
	const balance = { amount: 12.5, currency: "credits" } as const;
	using ask = spyOn(fixtureDriver, "balance").mockResolvedValueOnce(balance);
	expect(await keys.balance(fixtureDriver)).toBeNull();
	expect(ask).not.toHaveBeenCalled();
	await keys.connect(fixtureDriver, fixtureKeys.valid);
	expect(await keys.balance(fixtureDriver)).toEqual(balance);
	ask.mockRejectedValueOnce(new Error("No answer."));
	expect(await keys.balance(fixtureDriver)).toBeNull();
	expect(ask.mock.lastCall?.[0]).toMatchObject({ key: fixtureKeys.valid });
});

test("checks run one at a time and a few each minute", async () => {
	const { keys } = create();
	const answer = Promise.withResolvers<void>();
	using check = spyOn(fixtureDriver, "checkKey").mockReturnValueOnce(answer.promise);
	const first = keys.connect(fixtureDriver, "first");
	await Bun.sleep(5);
	expect(await keys.connect(fixtureDriver, "second")).toBe("busy");
	// A key removed or replaced during the check wins.
	await opened.storage.use((db) =>
		db.run(sql`INSERT INTO provider_key VALUES ('fixture', 1, 'other', 0)`),
	);
	answer.resolve();
	expect(await first).toBe("changed");
	for (let i = 0; i < 4; i++) await keys.connect(fixtureDriver, "wrong");
	expect(await keys.connect(fixtureDriver, fixtureKeys.valid)).toBe("throttled");
	expect(check).toHaveBeenCalledTimes(5);
	time += 60_000;
	expect(await keys.connect(fixtureDriver, fixtureKeys.valid)).toBe("connected");
});
