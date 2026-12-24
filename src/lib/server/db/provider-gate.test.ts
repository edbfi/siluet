import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { type Installation, openInstallation } from "./installation";
import { nextProviderStart, recordProviderStart, submitCooldown } from "./provider-gate";

let directory: string;
let installation: Installation;
const now = 1_800_000_000_000;

beforeEach(async () => {
	directory = await createOwnerDirectory();
	installation = await openInstallation(directory);
});
afterEach(async () => {
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

test("a recorded start can be withdrawn by its row, freeing the window", async () => {
	await installation.use((db) =>
		db.transaction(async (tx) => {
			const rows = [];
			for (let i = 0; i < 5; i++) rows.push(await recordProviderStart(tx, "toapis", "submit", now));
			expect(new Set(rows).size).toBe(5);
			expect(await nextProviderStart(tx, "toapis", "submit", now)).toBe(now + 1_000);
			await tx.run(sql`DELETE FROM provider_start WHERE rowid=${rows[4]}`);
			expect(await nextProviderStart(tx, "toapis", "submit", now)).toBe(0);
		}),
	);
});

test.each(["missing", "null"])(
	"a %s submit deadline preserves the rolling window",
	async (gate) => {
		await installation.use((db) =>
			db.transaction(async (tx) => {
				await tx.run(
					gate === "missing"
						? sql`DELETE FROM provider_gate WHERE provider='toapis'`
						: sql`UPDATE provider_gate SET submit_after=NULL WHERE provider='toapis'`,
				);
				for (let i = 0; i < 5; i++) await recordProviderStart(tx, "toapis", "submit", now);
				expect(await nextProviderStart(tx, "toapis", "submit", now + 100)).toBe(now + 1_000);
			}),
		);
	},
);

test("the submit cooldown reads only the provider's own gate", async () => {
	await installation.use(async (db) => {
		await db.run(sql`UPDATE provider_gate SET submit_after=${now + 5} WHERE provider='poyo'`);
		expect(await submitCooldown(db, "poyo")).toBe(now + 5);
		expect(await submitCooldown(db, "toapis")).toBe(0);
	});
});

const stored = () =>
	installation.use((db) =>
		db.get(sql`SELECT submit_after FROM provider_gate WHERE provider='poyo'`),
	);

test("a shortened write rolls back and the next observation persists the longest cooldown", async () => {
	await installation.use(async (db) => {
		await db.run(sql`UPDATE provider_gate SET submit_after=50 WHERE provider='poyo'`);
		await db.run(sql`CREATE TRIGGER shorten AFTER UPDATE OF submit_after ON provider_gate
			WHEN NEW.submit_after=100 BEGIN
				UPDATE provider_gate SET submit_after=25 WHERE provider=NEW.provider;
			END`);
	});
	await installation.recordSubmitCooldown("poyo", 100);
	expect(await stored()).toEqual({ submit_after: 50 });
	await installation.use(async (db) => {
		expect(await nextProviderStart(db, "poyo", "submit", 60)).toBe(100);
		expect(await nextProviderStart(db, "poyo", "query", 60)).toBe(0);
		expect(await submitCooldown(db, "toapis")).toBe(0);
		await db.run(sql`DROP TRIGGER shorten`);
	});
	await installation.recordSubmitCooldown("poyo", 80);
	expect(await stored()).toEqual({ submit_after: 100 });
	await installation.recordSubmitCooldown("poyo", 90);
	expect(await stored()).toEqual({ submit_after: 100 });
});

test("committing a cooldown preserves a longer one observed during the write", async () => {
	let later: Promise<void> | undefined;
	await installation.use(async (db) => {
		const transaction = db.transaction;
		db.transaction = (work, options) => {
			db.transaction = transaction;
			return db.transaction(async (tx) => {
				const result = await work(tx);
				// Queue the longer deadline after the first update but before its commit.
				later = installation.recordSubmitCooldown("poyo", 200);
				return result;
			}, options);
		};
	});
	await installation.recordSubmitCooldown("poyo", 100);
	await later;
	expect(await stored()).toEqual({ submit_after: 200 });
});

const refuseCooldownWrites = () =>
	installation.use((db) =>
		db.run(sql`CREATE TEMP TRIGGER refuse BEFORE UPDATE OF submit_after ON provider_gate
		BEGIN SELECT RAISE(IGNORE); END`),
	);

test("an ignored cooldown retries only the local write, with backoff", async () => {
	await refuseCooldownWrites();
	jest.useFakeTimers();
	try {
		await installation.recordSubmitCooldown("poyo", 100);
		expect(await stored()).toEqual({ submit_after: 0 });
		jest.advanceTimersByTime(2000);
		await installation.use((db) => db.run(sql`DROP TRIGGER refuse`));
		jest.advanceTimersByTime(3999);
		expect(await stored()).toEqual({ submit_after: 0 });
		jest.advanceTimersByTime(1);
		expect(await stored()).toEqual({ submit_after: 100 });
	} finally {
		jest.useRealTimers();
	}
});

test("shutdown flushes a failed cooldown before releasing the installation", async () => {
	await installation.use((db) => db.run(sql`DELETE FROM provider_gate WHERE provider='poyo'`));
	await installation.recordSubmitCooldown("poyo", now + 90_000);
	await installation.use(async (db) => {
		expect(await submitCooldown(db, "poyo")).toBe(now + 90_000);
		await db.run(sql`INSERT INTO provider_gate(provider,submit_after) VALUES('poyo',NULL)`);
	});
	await installation.close();
	installation = await openInstallation(directory);
	expect(await stored()).toEqual({ submit_after: now + 90_000 });
});

test("a reopened installation enforces and retries a cooldown that failed at shutdown", async () => {
	await refuseCooldownWrites();
	jest.useFakeTimers();
	try {
		await installation.recordSubmitCooldown("poyo", now + 90_000);
		await installation.close();
		installation = await openInstallation(directory);
		expect(await stored()).toEqual({ submit_after: 0 });
		expect(await installation.use((db) => nextProviderStart(db, "poyo", "submit", now))).toBe(
			now + 90_000,
		);
		jest.advanceTimersByTime(2000);
		expect(await stored()).toEqual({ submit_after: now + 90_000 });
	} finally {
		jest.useRealTimers();
	}
});
