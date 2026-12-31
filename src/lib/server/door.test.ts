import { expect, test } from "bun:test";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TOTP } from "otpauth";
import { password, profile, type TestDoor, testDoor } from "../../../tests/fixtures/door";
import { finished, first, image, serve } from "../../../tests/fixtures/jobs";
import {
	publish,
	scriptedProvider,
	sketchModel,
	sketchRequest,
} from "../../../tests/fixtures/studio";
import { withIndex } from "./catalog/catalog.fixture";
import { claimMs } from "./door";
import { proofMs } from "./owner/access";
import { changePassword, openKeyring, readKeyring } from "./storage/keyring";

const minute = 60_000;
const day = 24 * 60 * minute;
const commit = "c".repeat(40);
const newest = "/repos/edbfi/siluet/commits/catalog";

/** Turn on two-step sign-in from this session. */
async function enableFactor({ door, clock }: TestDoor, session: string) {
	const security = door.access?.security;
	const setup = await security?.change("enable", session, password, "");
	if (!security || setup?.kind !== "candidate") throw new Error("Expected an authenticator.");
	const code = new TOTP({ secret: setup.manual }).generate({ timestamp: clock.now });
	return security.activate(session, setup.digest, code);
}
/** The right password of a studio with two-step sign-in. */
async function pendingSignIn({ door }: TestDoor, key: string) {
	const result = await door.signIn("ada", password, key);
	if (result.kind !== "pending") throw new Error("Expected a pending sign-in.");
	return result.proof;
}
const connect = async (test: TestDoor) =>
	expect(await test.studio().providerKeys.connect(test.provider.driver, "key-one")).toBe(
		"connected",
	);
const send = (test: TestDoor, prompt: string) =>
	first(test.studio().jobs.send(sketchRequest(test.studio(), { prompt })));

test("a claim token works once, for 15 minutes, and only for the first owner", async () => {
	await using test = await testDoor();
	const { door, clock } = test;
	const expired = door.createClaimToken();
	clock.now += claimMs;
	await expect(door.claim(expired, "ada", password, "a")).rejects.toMatchObject({
		reason: "invalid-claim",
	});
	const token = door.createClaimToken();
	for (const [name, secret] of [
		["ada", "short"],
		["ada", "ada".repeat(6)],
		["\u0007", password],
	])
		await expect(door.claim(token, name, secret, "a")).rejects.toMatchObject({ status: 400 });
	const results = await Promise.allSettled(
		["a", "b"].map((key) => door.claim(token, key, password, key)),
	);
	expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
	await expect(test.claim("c")).rejects.toMatchObject({ reason: "invalid-claim" });
});

test("wrong tokens and passwords are throttled for a while", async () => {
	await using test = await testDoor();
	const { door, clock } = test;
	for (let i = 0; i < 5; i++)
		await expect(door.claim("wrong", "ada", password, "a")).rejects.toThrow("claim token");
	await expect(test.claim()).rejects.toMatchObject({ status: 429 });
	clock.now += 5 * minute;
	await test.setUp();
	await expect(door.signIn("other", password, "b")).rejects.toMatchObject({
		reason: "invalid-login",
	});
	for (let i = 0; i < 9; i++)
		await expect(door.signIn("ada", "x".repeat(1025), "b")).rejects.toThrow("password");
	await expect(door.signIn("ada", password, "b")).rejects.toThrow("Try again in 300 seconds");
	clock.now += 5 * minute;
	await test.signIn("b");
});

test("a new studio opens once the owner has shown a copy of the recovery key", async () => {
	await using test = await testDoor();
	const { door } = test;
	const { digest } = await test.claim();
	expect([door.state, door.studio]).toEqual(["opening", null]);
	const words = door.recovery?.words ?? [];
	expect(words).toHaveLength(24);
	expect(await door.confirmRecoveryKey(digest, ["abandon", "abandon"])).toBe(false);
	expect(door.state).toBe("opening");
	expect(await test.saveRecoveryKey(digest)).toBe(true);
	expect([door.state, door.recovery]).toEqual(["open", null]);
	expect(await door.access?.isLive(digest)).toBe(true);
	const keyring = await readKeyring(test.directory, door.id);
	if (!keyring) throw new Error("There is no keyring.");
	expect(await openKeyring(keyring, { words: words.join(" ") }, profile)).toHaveLength(32);
	expect(await readdir(test.directory)).not.toContain("claim");
});

test("a recovery key that is not saved in 15 minutes locks, and is another one next time", async () => {
	await using test = await testDoor();
	await test.claim();
	const words = test.door.recovery?.words;
	test.clock.now += 15 * minute - 1;
	test.door.judge();
	expect(test.door.state).toBe("opening");
	test.clock.now += 1;
	test.door.judge();
	expect(test.door.state).toBe("locking");
	await test.locked;

	await using next = await test.restart();
	expect(next.door.state).toBe("locked");
	const { digest } = await next.signIn("a", { reopen: true });
	expect(next.door.recovery?.words).not.toEqual(words);
	await next.saveRecoveryKey(digest);
	expect(next.door.state).toBe("open");
});

test("a password whose code is given up or never comes locks again", async () => {
	await using test = await testDoor();
	await enableFactor(test, (await test.setUp()).digest);
	await using cancelled = await test.restart();
	const proof = await pendingSignIn(cancelled, "b");
	expect([cancelled.door.state, cancelled.door.studio]).toEqual(["opening", null]);
	const other = await pendingSignIn(cancelled, "c");
	cancelled.door.cancelSignIn(proof, "b");
	expect(cancelled.door.state).toBe("opening");
	cancelled.door.cancelSignIn(other, "c");
	expect(cancelled.door.state).toBe("locking");
	await cancelled.locked;

	await using late = await cancelled.restart();
	await pendingSignIn(late, "b");
	late.clock.now += proofMs - 1;
	late.door.judge();
	expect(late.door.state).toBe("opening");
	late.clock.now += 1;
	late.door.judge();
	expect(late.door.state).toBe("locking");
});

test("a second browser that never gives its code disturbs nobody", async () => {
	await using test = await testDoor();
	await enableFactor(test, (await test.setUp()).digest);
	const proof = await pendingSignIn(test, "b");
	test.door.cancelSignIn(proof, "b");
	await pendingSignIn(test, "c");
	test.clock.now += proofMs;
	test.door.judge();
	expect(test.door.state).toBe("open");
});

test("the studio locks with the last browser that gave its password", async () => {
	await using test = await testDoor();
	const old = await test.setUp();
	await using next = await test.restart();
	const [b, c] = [await next.signIn("b"), await next.signIn("c")];
	// This session goes on, but its browser has not given the password since the restart.
	expect(await next.door.access?.isLive(old.digest)).toBe(true);
	expect(await next.door.signOut("b", b.loginId)).toEqual({ outcome: "ended", locking: false });
	expect(next.door.state).toBe("open");
	expect(await next.door.signOut("c", c.loginId)).toEqual({ outcome: "ended", locking: true });
	await expect(next.door.signIn("ada", password, "d")).rejects.toMatchObject({ reason: "locking" });
	await expect(next.door.resume("a", undefined)).rejects.toMatchObject({ reason: "locking" });
	await next.locked;
	await using again = await next.restart();
	expect((await again.signIn("a", { reopen: true })).sessionId).toBe(old.sessionId);
});

test("a security change does not lock", async () => {
	await using test = await testDoor();
	await enableFactor(test, (await test.setUp()).digest);
	expect(test.door.state).toBe("open");
});

test("locking waits for the answer to a submission, and its file is saved after the next sign-in", async () => {
	await using test = await testDoor();
	const { loginId } = await test.setUp();
	await connect(test);
	const leaving = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	test.provider.answers.push(async () => {
		leaving.resolve();
		await answered.promise;
		return { outcome: "accepted", task: "task-late" };
	});
	const id = await send(test, "Closing");
	await leaving.promise;
	await test.door.signOut("a", loginId);
	// Ctrl-C now asks for a normal stop, which must not cut the answer off either.
	const stopped = test.door.close();
	await Bun.sleep(20);
	expect(test.door.state).toBe("locking");
	answered.resolve();
	await Promise.all([test.locked, stopped]);

	using _file = publish("/late.png", serve(image));
	test.provider.tasks.set("task-late", finished(["https://files.example.com/late.png"]));
	await using next = await test.restart();
	await next.signIn("a");
	next.clock.now += 5000;
	await next.studio().settled();
	expect(await next.studio().jobs.detail(id)).toMatchObject({ state: "done", files: [{}] });
	expect(test.provider.submissions).toHaveLength(1);
});

test("locking waits for a request that was let in", async () => {
	await using test = await testDoor();
	const { loginId } = await test.setUp();
	const answer = Promise.withResolvers<void>();
	const admitted = test.door.admit(async () => {
		await answer.promise;
		return test.studio().providerKeys.statuses();
	});
	await test.door.signOut("a", loginId);
	await Bun.sleep(5);
	answer.resolve();
	expect(await admitted).toHaveLength(1);
	await test.locked;
});

test("a password change that stopped half way leaves no earlier session", async () => {
	await using test = await testDoor();
	await test.setUp();
	await test.door.close();
	const keyring = await readKeyring(test.directory, test.door.id);
	if (!keyring) throw new Error("There is no keyring.");
	const login = { username: "ada", password };
	const master = await openKeyring(keyring, login, profile);
	const next = { ...login, password: "another sensible passphrase" };
	await changePassword(test.directory, keyring, master, next, profile);

	await using after = await test.restart();
	await expect(after.signIn("b")).rejects.toMatchObject({ reason: "invalid-login" });
	await after.door.signIn("ada", next.password, "b");
	expect(await after.door.resume("a", undefined)).toBeNull();
});

test("a studio that was killed opens again with everything it had stored", async () => {
	await using test = await testDoor();
	await test.setUp();
	await connect(test);
	const id = await send(test, "Before the crash");
	await test.studio().settled();
	await using crashed = await test.crash();
	await crashed.signIn("b");
	expect(await crashed.studio().jobs.detail(id)).toMatchObject({ state: "running" });
	await crashed.door.close();
	await rm(crashed.directory, { recursive: true, force: true });
});

test("a database that does not open is reported to the owner only, and locks", async () => {
	await using test = await testDoor();
	await test.setUp();
	await test.door.close();
	await writeFile(join(test.directory, "database", "studio.db"), "damaged");
	await using next = await test.restart();
	await expect(next.door.signIn("ada", "not the passphrase at all", "b")).rejects.toMatchObject({
		reason: "invalid-login",
	});
	expect(next.door.state).toBe("locked");
	await expect(next.signIn("b")).rejects.toThrow("It may be damaged");
	await next.locked;
});

test("a newer model list is fetched while locked, noted at the opening and kept", async () => {
	const provider = scriptedProvider();
	const models = [{ ...sketchModel, title: "Sketch 1 renamed" }];
	const files = withIndex(
		{ "acme/models.json": JSON.stringify({ provider: "acme", models }) },
		"2026-01-02T00:00:00.000Z",
	);
	const pages = Object.entries(files).map(([path, body]) =>
		publish(`/edbfi/siluet/${commit}/${path}`, () => new Response(body)),
	);
	await using test = await testDoor({ provider });
	await test.setUp();
	expect(test.studio().catalog.models).toHaveLength(3);
	const checked = Promise.withResolvers<number>();
	{
		using _tip = publish(newest, () => new Response(commit));
		await using next = await test.restart({ onCatalogCheck: checked.resolve });
		expect(await checked.promise).toBe(next.clock.now);
		await next.signIn("a", { reopen: true });
		expect(next.studio().catalog.models).toHaveLength(1);
		const { events } = await next.studio().diagnostics.list({});
		expect(events.map(({ message }) => message)).toContain("Siluet has a newer model list.");
		await next.door.close();
	}
	for (const page of pages) page[Symbol.dispose]();
});

test("the model list is asked for once a day, also across a lock", async () => {
	let asked = 0;
	const answered = Promise.withResolvers<void>();
	using _tip = publish(newest, () => {
		asked++;
		answered.resolve();
		return new Response("", { status: 503 });
	});
	const at = Date.UTC(2026, 0, 2, 12);
	await using early = await testDoor({ at, catalogCheckedAt: at - day + minute });
	await Bun.sleep(20);
	expect(asked).toBe(0);
	await using _due = await testDoor({ at, catalogCheckedAt: at - day });
	await answered.promise;
	expect(asked).toBe(1);
	await early.door.close();
});

test("closing does not wait for GitHub", async () => {
	const asked = Promise.withResolvers<void>();
	using _tip = publish(newest, () => {
		asked.resolve();
		return new Promise<Response>(() => {});
	});
	await using test = await testDoor();
	await asked.promise;
	await test.door.close();
});
