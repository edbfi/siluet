import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { TOTP } from "otpauth";
import { password, profile, type TestDoor, testDoor } from "../../../../tests/fixtures/door";
import { openRecovery } from "./recover";

const next = "another sensible passphrase";

/** A stopped studio with two-step sign-in, and its recovery key. */
async function stopped() {
	const test = await testDoor();
	const { digest, words } = await test.setUp();
	const security = test.door.access?.security;
	const setup = await security?.change("enable", digest, password, "");
	if (!security || setup?.kind !== "candidate") throw new Error("Expected an authenticator.");
	const code = new TOTP({ secret: setup.manual }).generate({ timestamp: test.clock.now });
	await security.activate(digest, setup.digest, code);
	await test.door.close();
	return { test, words };
}
async function recovering<T>(
	{ directory }: TestDoor,
	work: (recovery: Awaited<ReturnType<typeof openRecovery>>) => Promise<T>,
) {
	const recovery = await openRecovery(directory, profile);
	try {
		return await work(recovery);
	} finally {
		recovery.release();
	}
}
const keyringOf = async ({ directory }: TestDoor) =>
	createHash("sha256")
		.update(await readFile(join(directory, "keyring")))
		.digest("hex");

test("the recovery key sets a new password, ends every session and keeps two-step sign-in", async () => {
	const { test, words } = await stopped();
	await using _test = test;
	await recovering(test, async (recovery) => {
		const studio = await recovery.open({ words });
		expect(studio).toMatchObject({ username: "ada", hasFactor: true });
		expect(() => studio.check("short")).toThrow("at least 15");
		await studio.setPassword(next);
		await studio.close();
	});
	await using after = await test.restart();
	await expect(after.door.signIn("ada", password, "a")).rejects.toMatchObject({
		reason: "invalid-login",
	});
	// The session of this key would have needed no code.
	expect(await after.door.signIn("ada", next, "a", { reopen: true })).toMatchObject({
		kind: "pending",
	});
	await after.door.close();
	await recovering(after, async (recovery) => (await recovery.open({ words })).close());
});

test("the password or the recovery key turns off two-step sign-in", async () => {
	for (const secret of ["password", "words"] as const) {
		const { test, words } = await stopped();
		await using _test = test;
		await recovering(test, async (recovery) => {
			const studio = await recovery.open(
				secret === "words" ? { words } : { username: " ada ", password },
			);
			await studio.turnOffFactor();
			await studio.close();
		});
		await using after = await test.restart();
		expect((await after.signIn("a")).kind).toBe("session");
	}
});

test("without the password or the recovery key nothing opens or changes", async () => {
	const { test, words } = await stopped();
	await using _test = test;
	const before = await keyringOf(test);
	const swapped = words.split(" ");
	// Words can repeat, so the first one changes places with one that differs.
	const other = swapped.findIndex((word) => word !== swapped[0]);
	[swapped[0], swapped[other]] = [swapped[other], swapped[0]];
	await recovering(test, async ({ open }) => {
		await expect(open({ username: "ada", password: next })).rejects.toThrow("Check your username");
		await expect(open({ username: "eve", password })).rejects.toThrow("Check your username");
		await expect(open({ words: swapped.join(" ") })).rejects.toThrow("Check each word");
		await expect(open({ words: "one two three" })).rejects.toThrow("not the 24 words");
	});
	expect(await keyringOf(test)).toBe(before);
});

test("a studio whose setup was not finished says so before it asks for words", async () => {
	await using test = await testDoor();
	await test.claim();
	await test.door.close();
	await recovering(test, async ({ open, requireRecoveryKey }) => {
		expect(requireRecoveryKey).toThrow("Setup was not finished");
		await expect(open({ words: "one two three" })).rejects.toThrow(test.directory);
		await (await open({ username: "ada", password })).close();
	});
});
