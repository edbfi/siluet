import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { claimDirectory, findKeyring } from "./claim";
import { openKeyring } from "./keyring";
import { openStorage } from "./storage";

const profile = { memory: 64, passes: 1, lanes: 4 };
const login = { username: "ada", password: "a sensible local passphrase" };
let directory: string;
beforeEach(async () => {
	directory = await createOwnerDirectory();
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const claim = (path = directory) =>
	claimDirectory(
		{ id: "studio", path },
		login,
		(tx) =>
			tx.run(sql`INSERT INTO owner (singleton, username, created_at, keyring_revision)
				VALUES (1, 'ada', 0, 1)`),
		profile,
	);
/** Whether the directory has an owner, whose password then opens the database. */
async function isClaimed(path = directory) {
	const place = { id: "studio", path };
	const keyring = await findKeyring(place);
	if (!keyring) return false;
	const storage = await openStorage(place, await openKeyring(keyring, login, profile));
	expect(await storage.use((db) => db.get(sql`SELECT username FROM owner`))).toEqual({
		username: "ada",
	});
	await storage.close();
	return true;
}

test("a claimed directory opens with the owner's password", async () => {
	expect(await isClaimed()).toBe(false);
	await claim();
	expect(await isClaimed()).toBe(true);
	expect((await readdir(directory)).sort()).toEqual(["database", "keyring"]);
	await expect(claim()).rejects.toThrow("has an owner already");
	expect(await isClaimed()).toBe(true);
});

test("a claim that is killed at any step leaves no owner or a whole studio", async () => {
	const outcomes = await Promise.all(
		Array.from({ length: 14 }, async (_, step) => {
			const path = join(directory, String(step));
			await Bun.write(join(path, "marker"), "");
			const child = Bun.spawn(
				[process.execPath, "test", join(import.meta.dir, "claim-crash.fixture.ts")],
				{
					env: { ...process.env, CRASH_AT: String(step + 1), CRASH_DIR: path },
					stdout: "ignore",
					stderr: "ignore",
				},
			);
			await child.exited;
			const claimed = await isClaimed(path);
			// Without an owner, what the claim had written is gone and the next one works.
			if (!claimed) {
				expect(await readdir(path)).toEqual(["marker"]);
				await claim(path);
				expect(await isClaimed(path)).toBe(true);
			}
			return { claimed, killed: child.signalCode === "SIGKILL" };
		}),
	);
	const killed = outcomes.filter((outcome) => outcome.killed);
	expect(killed.length).toBeGreaterThan(8);
	expect(new Set(killed.map(({ claimed }) => claimed))).toEqual(new Set([true, false]));
	expect(outcomes.at(-1)).toEqual({ claimed: true, killed: false });
});

test("a studio that lost its keyring or its database is refused and left as it is", async () => {
	await claim();
	for (const [name, words] of [
		["keyring", "The keyring in"],
		["database", "The database in"],
	]) {
		await rename(join(directory, name), join(directory, "elsewhere"));
		const left = (await readdir(directory)).sort();
		await expect(findKeyring({ id: "studio", path: directory })).rejects.toThrow(words);
		expect((await readdir(directory)).sort()).toEqual(left);
		await rename(join(directory, "elsewhere"), join(directory, name));
	}
	expect(await isClaimed()).toBe(true);
});
