import { expect, spyOn, test } from "bun:test";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
	enableFactor,
	keyOf,
	password,
	profile,
	type TestDoor,
	testDoor,
} from "../../../tests/fixtures/door";
import { finished, first, hour, image, serve } from "../../../tests/fixtures/jobs";
import {
	attachmentId,
	publish,
	type ScriptedProvider,
	scriptedProvider,
	sketchModel,
	sketchRequest,
} from "../../../tests/fixtures/studio";
import { ProviderError } from "../core/driver";
import { withIndex } from "./catalog/catalog.fixture";
import * as slot from "./crypto/slot";
import { claimMs, type Kept } from "./door";
import * as galleries from "./gallery";
import { finishMs, lastSubmitMs } from "./jobs/timing";
import { arrivalMs, proofMs } from "./owner/access";
import { lifetimeMs } from "./owner/sessions";
import { changePassword, openKeyring, readKeyring } from "./storage/keyring";
import { DirectoryError } from "./storage/private-directory";
import * as storage from "./storage/storage";
import * as studio from "./studio";

const minute = 60_000;
const day = 24 * 60 * minute;
const commit = "c".repeat(40);
const newest = "/repos/edbfi/siluet/commits/catalog";

/** The right password of a studio with two-step sign-in. */
async function pendingSignIn({ door }: TestDoor, key: string) {
	const result = await door.signIn("ada", password, keyOf(key));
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
	await expect(door.claim(expired, "ada", password, keyOf("a"))).rejects.toMatchObject({
		reason: "invalid-claim",
	});
	const token = door.createClaimToken();
	for (const [name, secret] of [
		["ada", "short"],
		["ada", "ada".repeat(6)],
		["\u0007", password],
	])
		await expect(door.claim(token, name, secret, keyOf("a"))).rejects.toMatchObject({
			status: 400,
		});
	const results = await Promise.allSettled(
		["a", "b"].map((key) => door.claim(token, key, password, keyOf(key))),
	);
	expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
	await expect(test.claim("c")).rejects.toMatchObject({ reason: "invalid-claim" });
});

test("wrong tokens and passwords are throttled for a while", async () => {
	await using test = await testDoor();
	const { door, clock } = test;
	for (let i = 0; i < 5; i++)
		await expect(door.claim("wrong", "ada", password, keyOf("a"))).rejects.toThrow("claim token");
	await expect(test.claim()).rejects.toMatchObject({ status: 429 });
	clock.now += 5 * minute;
	await test.setUp();
	await expect(door.signIn("other", password, keyOf("b"))).rejects.toMatchObject({
		reason: "invalid-login",
	});
	for (let i = 0; i < 9; i++)
		await expect(door.signIn("ada", "x".repeat(1025), keyOf("b"))).rejects.toThrow("password");
	await expect(door.signIn("ada", password, keyOf("b"))).rejects.toThrow(
		"Try again in 300 seconds",
	);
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
	await test.door.tick();
	expect(test.door.state).toBe("opening");
	test.clock.now += 1;
	await test.door.tick();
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
	cancelled.door.cancelSignIn(proof, keyOf("b"));
	expect(cancelled.door.state).toBe("opening");
	cancelled.door.cancelSignIn(other, keyOf("c"));
	expect(cancelled.door.state).toBe("locking");
	await cancelled.locked;

	await using late = await cancelled.restart();
	await pendingSignIn(late, "b");
	late.clock.now += proofMs - 1;
	await late.door.tick();
	expect(late.door.state).toBe("opening");
	late.clock.now += 1;
	await late.door.tick();
	expect(late.door.state).toBe("locking");
});

test("a second browser that never gives its code disturbs nobody", async () => {
	await using test = await testDoor();
	await enableFactor(test, (await test.setUp()).digest);
	const proof = await pendingSignIn(test, "b");
	test.door.cancelSignIn(proof, keyOf("b"));
	await pendingSignIn(test, "c");
	test.clock.now += proofMs;
	await test.door.tick();
	expect(test.door.state).toBe("open");
});

test("the studio locks with the last browser that gave its password", async () => {
	await using test = await testDoor();
	const old = await test.setUp();
	await using next = await test.restart();
	const [b, c] = [await next.signIn("b"), await next.signIn("c")];
	// This session goes on, but its browser has not given the password since the restart.
	expect(await next.door.access?.isLive(old.digest)).toBe(true);
	expect(await next.door.signOut(keyOf("b"), b.loginId)).toEqual({
		outcome: "ended",
		locking: false,
	});
	expect(next.door.state).toBe("open");
	expect(await next.door.signOut(keyOf("c"), c.loginId)).toEqual({
		outcome: "ended",
		locking: true,
	});
	await expect(next.door.signIn("ada", password, keyOf("d"))).rejects.toMatchObject({
		reason: "locking",
	});
	await expect(next.door.resume(keyOf("a"), undefined)).rejects.toMatchObject({
		reason: "locking",
	});
	await next.locked;
	await using again = await next.restart();
	expect((await again.signIn("a", { reopen: true })).sessionId).toBe(old.sessionId);
});

test("a security change does not lock", async () => {
	await using test = await testDoor();
	await enableFactor(test, (await test.setUp()).digest);
	expect(test.door.state).toBe("open");
});

test("Lock now waits for the answer to a submission, and its file is saved after the next sign-in", async () => {
	await using test = await testDoor();
	await test.setUp();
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
	test.door.lock();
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

/** A studio with one running job, whose only browser has just signed out. */
async function leftRunning(more: Parameters<typeof testDoor>[0] = {}) {
	const test = await testDoor(more);
	const { loginId } = await test.setUp();
	await connect(test);
	const id = await send(test, "Still running");
	await test.studio().settled();
	expect(await test.door.signOut(keyOf("a"), loginId)).toEqual({
		outcome: "ended",
		locking: false,
	});
	expect(test.door.state).toBe("finishing");
	return { test, id };
}
/** Use an open studio all the time, until just before this time is over. */
async function useFor(test: TestDoor, bearer: string, ms: number) {
	await test.studio().lockAfter.set(480);
	const end = test.clock.now + ms;
	while (test.clock.now + 6 * hour < end) {
		test.clock.now += 6 * hour;
		await test.door.access?.session(bearer);
		test.door.use();
		await test.door.tick();
	}
}
/** What a request gets, as the hooks let it in. */
const arrives = ({ door }: TestDoor) => door.admit(async () => door.state);

test("a job that runs when the last browser signs out is saved before Siluet locks", async () => {
	const { test, id } = await leftRunning();
	await using _test = test;
	using _file = publish("/in-time.png", serve(image));
	test.provider.tasks.set("task-1", finished(["https://files.example.com/in-time.png"]));
	test.clock.now += 5000;
	await test.studio().settled();
	await test.door.tick();
	expect(test.door.state).toBe("locking");
	await test.locked;
	await using next = await test.restart();
	await next.signIn("b");
	expect(await next.studio().jobs.detail(id)).toMatchObject({ state: "done", files: [{}] });
});

test("a job that stays silent keeps the key for an hour at most, whatever the clock does", async () => {
	const { test } = await leftRunning();
	await using _test = test;
	test.provider.tasks.set("task-1", new Error("No answer."));
	test.clock.now += finishMs - 1;
	expect(await arrives(test)).toBe("finishing");
	// Set back, which must not give it more time.
	test.clock.now -= finishMs - minute;
	expect(await arrives(test)).toBe("finishing");
	test.clock.now += 1;
	expect(await arrives(test)).toBe("locking");
});

test("nothing is submitted in the last three minutes, until the owner comes back", async () => {
	for (const early of [1, 0]) {
		const provider = scriptedProvider();
		const perMs = finishMs - lastSubmitMs - early;
		provider.driver.limits.submit = { count: 1, perMs };
		await using test = await testDoor({ provider });
		const { loginId } = await test.setUp();
		await connect(test);
		for (const prompt of ["First", "Second"]) await send(test, prompt);
		await test.studio().settled();
		await test.door.signOut(keyOf("a"), loginId);
		// The worker can wake up before the door does.
		test.clock.now += perMs;
		await test.studio().settled();
		expect(provider.submissions).toHaveLength(1 + early);
		await test.signIn("b");
		await test.studio().settled();
		expect(provider.submissions).toHaveLength(2);
	}
});

test("only the password with its code, or the recovery key, ends finishing, and in the same process", async () => {
	await using test = await testDoor();
	const { digest, words } = await test.setUp();
	const { code, bearer } = await enableFactor(test, digest);
	await connect(test);
	await send(test, "Still running");
	await test.studio().settled();
	const running = test.door.studio;
	const leave = async () => {
		test.door.use();
		test.clock.now += hour;
		expect(await arrives(test)).toBe("finishing");
	};
	await leave();
	expect(await test.door.access?.session(bearer)).toBeNull();
	await expect(test.door.resume(keyOf("a"), bearer)).rejects.toMatchObject({ reason: "finishing" });
	await expect(test.door.signIn("ada", "not the passphrase", keyOf("a"))).rejects.toMatchObject({
		reason: "invalid-login",
	});
	const proof = await pendingSignIn(test, "b");
	expect(test.door.state).toBe("finishing");
	await test.door.completeSignIn(proof, keyOf("b"), code());
	expect(test.door.state).toBe("open");
	// The session of the first browser goes on, but it has to give its password.
	await expect(test.door.resume(keyOf("a"), bearer)).rejects.toMatchObject({ reason: "locked" });

	await leave();
	await test.signIn("a", { reopen: true });
	expect([test.door.state, test.door.studio === running]).toEqual(["open", true]);

	await leave();
	const { proof: recovery } = await test.door.recover(words, keyOf("c"));
	await test.door.giveRecoveryCode(recovery, keyOf("c"), code());
	expect(test.door.state).toBe("finishing");
	await test.door.finishRecovery(recovery, keyOf("c"), "another sensible passphrase");
	expect([test.door.state, test.door.studio === running]).toEqual(["open", true]);
});

test("a browser that comes back while jobs finish keeps its key for a live session only", async () => {
	await using test = await testDoor();
	const end = test.clock.now + lifetimeMs;
	const { bearer, sessionId } = await test.setUp();
	await connect(test);
	await useFor(test, bearer, lifetimeMs);
	await send(test, "Still running");
	await test.studio().settled();
	const running = test.door.studio;
	const comeBack = () => test.signIn("new", { base: keyOf("a"), reopen: true });
	test.door.access?.dismiss();
	expect(await arrives(test)).toBe("finishing");
	expect(await comeBack()).toMatchObject({ sessionId, kept: true });
	expect(test.door.state).toBe("open");

	test.clock.now = end;
	expect(await arrives(test)).toBe("finishing");
	const { kept, sessionId: changed } = await comeBack();
	expect([kept, changed === sessionId, test.door.studio === running]).toEqual([false, false, true]);
	expect(await test.door.resume(keyOf("a"), undefined)).toBeNull();
	expect(await test.door.resume(keyOf("new"), undefined)).toMatchObject({ sessionId: changed });
});

test("an unused studio locks before it answers, also after a sleep or with the clock set back", async () => {
	await using test = await testDoor();
	const { sessionId } = await test.setUp();
	test.clock.now += hour - 1;
	await test.door.tick();
	expect(test.door.state).toBe("open");
	test.door.use();
	test.clock.now -= 12 * hour;
	expect(await arrives(test)).toBe("open");
	test.clock.now += hour;
	expect(await arrives(test)).toBe("locking");
	await test.locked;
	await using next = await test.restart();
	expect((await next.signIn("a", { reopen: true })).sessionId).toBe(sessionId);
	await next.studio().lockAfter.set(15);
	next.clock.now += 15 * minute;
	await next.door.tick();
	expect(next.door.state).toBe("locking");
});

test("Lock now locks for every browser, and a password change that waits for it changes nothing", async () => {
	await using test = await testDoor();
	const { digest } = await test.setUp();
	await test.signIn("b");
	await connect(test);
	const leaving = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	test.provider.answers.push(async () => {
		leaving.resolve();
		await answered.promise;
		return { outcome: "accepted", task: "task-late" };
	});
	await send(test, "On its way");
	await leaving.promise;
	const next = "another sensible passphrase";
	const changing = test.door
		.changePassword(digest, { password, code: "", next })
		.catch((error: unknown) => error);
	await Bun.sleep(20);
	test.door.lock();
	expect(await changing).toMatchObject({ reason: "locking" });
	answered.resolve();
	await test.locked;
	await using again = await test.restart();
	await again.signIn("a", { reopen: true });
});

test("whoever signs in while the last look for jobs is under way keeps the studio open", async () => {
	const { test } = await leftRunning();
	await using _test = test;
	const looking = Promise.withResolvers<void>();
	const goOn = Promise.withResolvers<void>();
	using _jobs = spyOn(test.studio().jobs, "atLeaving").mockImplementation(async () => {
		looking.resolve();
		await goOn.promise;
		return { running: 0, waiting: 0, sending: 0, lost: 0, stuck: 0, later: 0 };
	});
	const look = test.door.tick();
	await looking.promise;
	await test.signIn("b");
	goOn.resolve();
	await look;
	expect(test.door.state).toBe("open");
});

test("time that passed while the computer slept counts for finishing, whoever wakes up first", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1, perMs: minute };
	const start = async () => {
		const test = await testDoor({ provider });
		await test.setUp();
		await connect(test);
		for (const prompt of ["Running", "Waiting"]) await send(test, prompt);
		await test.studio().settled();
		return test;
	};
	await using long = await start();
	long.clock.now += 9 * hour;
	await long.studio().settled();
	expect(provider.submissions).toHaveLength(1);
	expect(await arrives(long)).toBe("locking");

	await using short = await start();
	short.clock.now += hour + 20 * minute;
	expect(await arrives(short)).toBe("finishing");
	short.clock.now += 40 * minute - 1;
	expect(await arrives(short)).toBe("finishing");
	short.clock.now += 1;
	expect(await arrives(short)).toBe("locking");
});

test("a job holds the key only if it can be sent before the last three minutes", async () => {
	for (const late of [0, 1]) {
		const provider = scriptedProvider();
		await using test = await testDoor({ provider });
		const { loginId } = await test.setUp();
		await connect(test);
		const retryAfterMs = finishMs - lastSubmitMs + late;
		provider.answers.push(() => ({ outcome: "refused", message: "", retryAfterMs }));
		await send(test, "Waiting");
		await test.studio().settled();
		expect(await test.door.signOut(keyOf("a"), loginId)).toMatchObject({ locking: !!late });
		if (late) continue;
		test.clock.now += finishMs - lastSubmitMs - 1;
		expect(await arrives(test)).toBe("finishing");
		test.clock.now += 1;
		expect(await arrives(test)).toBe("locking");
	}
});

test("a running job whose provider key is gone or refused does not hold the key, and is not given up", async () => {
	for (const isRemoved of [true, false]) {
		const { test, id } = await leftRunning();
		await using _test = test;
		const { driver, tasks } = test.provider;
		if (isRemoved) await test.studio().providerKeys.remove(driver);
		else {
			tasks.set("task-1", new ProviderError("unauthorized", "No."));
			// The provider can be wrong about it once or twice, and something is paid for.
			for (let refusals = 0; refusals < 3; refusals++) {
				await test.door.tick();
				expect(test.door.state).toBe("finishing");
				test.clock.now += 30_000;
				await test.studio().settled();
			}
		}
		await test.door.tick();
		expect(test.door.state).toBe("locking");
		await test.locked;

		using _file = publish("/kept.png", serve(image));
		tasks.set("task-1", finished(["https://files.example.com/kept.png"]));
		await using next = await test.restart();
		await next.signIn("b");
		await connect(next);
		next.clock.now += 30_000;
		await next.studio().settled();
		expect(await next.studio().jobs.detail(id)).toMatchObject({ state: "done", files: [{}] });
		expect(test.provider.submissions).toHaveLength(1);
	}
});

test("a password without its code is no use, and an opening ends in time with the clock set back", async () => {
	await using test = await testDoor();
	await enableFactor(test, (await test.setUp()).digest);
	test.clock.now += hour - 1;
	await pendingSignIn(test, "b");
	test.clock.now += 1;
	// The code may still come, but the first browser has to give its password.
	expect(await arrives(test)).toBe("finishing");
	await using next = await test.restart();
	await pendingSignIn(next, "b");
	next.clock.now -= 12 * hour;
	await next.door.tick();
	expect(next.door.state).toBe("opening");
	next.clock.now += proofMs;
	await next.door.tick();
	expect(next.door.state).toBe("locking");
});

test("files that a stopped process left are finished before the lock, and so is a job they bring back", async () => {
	const { createGallery } = galleries;
	const goOn = Promise.withResolvers<void>();
	const setPaused = ({ storage }: Parameters<typeof createGallery>[0], paused: number) =>
		storage.use((db) => db.run(sql`UPDATE job SET paused=${paused}`));
	let given: Parameters<typeof createGallery>[0] | undefined;
	using _gallery = spyOn(galleries, "createGallery").mockImplementation(async (dependencies) => {
		given = dependencies;
		const finish = () => goOn.promise.then(async () => void (await setPaused(dependencies, 0)));
		return { ...(await createGallery(dependencies)), finish };
	});
	await using test = await testDoor();
	// Also when this fails, or closing would wait for ever.
	using _end = { [Symbol.dispose]: goOn.resolve };
	const { loginId } = await test.setUp();
	await connect(test);
	await send(test, "Paused");
	while (!test.provider.submissions.length) await Bun.sleep(1);
	if (given) await setPaused(given, 1);
	expect(await test.door.signOut(keyOf("a"), loginId)).toMatchObject({ locking: false });
	await test.door.tick();
	expect(test.door.state).toBe("finishing");
	// They are done just after the jobs were counted.
	const { jobs, isFinishingFiles } = test.studio();
	const { atLeaving } = jobs;
	using _jobs = spyOn(jobs, "atLeaving").mockImplementationOnce(async (ms) => {
		const left = await atLeaving(ms);
		goOn.resolve();
		while (isFinishingFiles()) await Bun.sleep(1);
		return left;
	});
	await test.door.tick();
	expect(test.door.state).toBe("finishing");
	test.provider.tasks.set("task-1", { state: "failed", message: "" });
	test.clock.now += 5000;
	await test.studio().settled();
	await test.door.tick();
	expect(test.door.state).toBe("locking");
});

test("an opening that ran out during a sleep answers nothing, not even the first request", async () => {
	await using test = await testDoor();
	const { digest } = await test.claim();
	test.clock.now += 15 * minute;
	const words = test.door.admit(async () => test.door.state === "opening" && test.door.recovery);
	expect(await words).toBe(false);
	expect(test.door.state).toBe("locking");
	await test.locked;

	// A step looks at the clock itself, also when its request came in time.
	await using next = await test.restart();
	await next.signIn("a", { reopen: true });
	await next.saveRecoveryKey(digest);
	const { code } = await enableFactor(next, digest);
	await using late = await next.restart();
	const proof = await pendingSignIn(late, "b");
	late.clock.now += minute;
	const right = code(late.clock.now + proofMs);
	late.clock.now += proofMs;
	await expect(late.door.completeSignIn(proof, keyOf("b"), right)).rejects.toMatchObject({
		reason: "locking",
	});
});

test("Siluet waits for whoever owes a code when the last browser leaves, but not for ever", async () => {
	for (const comes of [true, false]) {
		await using test = await testDoor();
		const { loginId, code } = await enableFactor(test, (await test.setUp()).digest);
		test.clock.now += minute;
		const proof = await pendingSignIn(test, "b");
		expect(await test.door.signOut(keyOf("a"), loginId)).toEqual({
			outcome: "ended",
			locking: false,
		});
		await test.door.tick();
		expect(test.door.state).toBe("finishing");
		if (comes) await test.door.completeSignIn(proof, keyOf("b"), code());
		else test.clock.now += proofMs;
		await test.door.tick();
		expect(test.door.state).toBe(comes ? "open" : "locking");
	}
});

/** Use the studio until a minute before its only session has run out, and answer when that is. */
async function useToTheEnd({ door, clock, studio }: TestDoor, bearer: string) {
	const { minutes } = studio().lockAfter;
	const end = clock.now + lifetimeMs;
	await studio().lockAfter.set(480);
	while (clock.now < end - minute) {
		clock.now = Math.min(clock.now + 6 * hour, end - minute);
		await door.access?.session(bearer);
		door.use();
	}
	await studio().lockAfter.set(minutes);
	return end;
}
test.each([
	["the worker", 60],
	["the worker", 480],
	["the door", 60],
	["the door", 480],
] as const)(
	"%s wakes up first, and the owner is away since the last session ran out, not only since %i idle minutes",
	async (first, minutes) => {
		const provider = scriptedProvider();
		provider.driver.limits.submit = { count: 1, perMs: lifetimeMs };
		await using test = await testDoor({ provider });
		const { bearer } = await test.setUp();
		await connect(test);
		await send(test, "Running");
		await test.studio().settled();
		await test.studio().lockAfter.set(minutes);
		const end = await useToTheEnd(test, bearer);
		provider.driver.limits.submit = { count: 2, perMs: 1000 };
		await send(test, "Too late");
		// The one hour is over a minute later, and nothing is sent in its last three.
		test.clock.now = end + finishMs - minute;
		if (first === "the worker") await test.studio().settled();
		expect(await arrives(test)).toBe("finishing");
		await test.studio().settled();
		expect(provider.submissions).toHaveLength(1);
		test.clock.now += minute;
		expect(await arrives(test)).toBe("locking");
	},
);

test("an owed code or new password holds the lock for five minutes, also with the clock set back", async () => {
	for (const owes of ["code", "password"]) {
		await using test = await testDoor();
		const { digest, loginId, words } = await test.setUp();
		const { loginId: login, code } =
			owes === "code" ? await enableFactor(test, digest) : { loginId, code: () => "" };
		const proof =
			owes === "code"
				? await pendingSignIn(test, "b")
				: (await test.door.recover(words, keyOf("b"))).proof;
		await test.door.signOut(keyOf("a"), login);
		await test.door.tick();
		expect(test.door.state).toBe("finishing");
		test.clock.now -= hour;
		await test.door.tick();
		test.clock.now += proofMs - 1;
		await test.door.tick();
		expect(test.door.state).toBe("finishing");
		test.clock.now += 1;
		// Not even the step itself takes it any more.
		await expect(
			owes === "code"
				? test.door.access?.completeSignIn(proof, keyOf("b"), code())
				: test.door.access?.recovery.allowed(proof, keyOf("b")),
		).rejects.toMatchObject({ reason: "stale-proof" });
		await test.door.tick();
		expect(test.door.state).toBe("locking");
	}
});

test("a stop while Siluet finishes jobs is a stop", async () => {
	const { test, id } = await leftRunning();
	await using _test = test;
	await test.door.close();
	await using next = await test.restart();
	expect(next.door.state).toBe("locked");
	await next.signIn("b");
	expect(await next.studio().jobs.detail(id)).toMatchObject({ state: "running" });
});

/** Do something just before or after a function that the door calls, for as long as this is in use. */
function around<Name extends string>(
	module: Record<Name, (...args: never[]) => unknown>,
	name: Name,
	{ before = () => {}, after = () => {} }: { before?: () => void; after?: () => void },
) {
	const real = module[name] as (...args: unknown[]) => unknown;
	return spyOn(module as Record<string, (...args: unknown[]) => unknown>, name).mockImplementation(
		async (...args) => {
			before();
			const result = await real(...args);
			after();
			return result;
		},
	);
}
type Moment = (close: () => void, provider: ScriptedProvider) => Disposable | undefined;
const moments: Record<string, Moment> = {
	"before the password is checked": (before) => around(slot, "openPasswordSlot", { before }),
	"before the database opens": (before) => around(storage, "openStorage", { before }),
	"after the database opened": (after) => around(storage, "openStorage", { after }),
	"before the studio is built": (before) => around(studio, "openStudio", { before }),
	"once its worker runs": (after) => around(studio, "openStudio", { after }),
	"while a submission waits for its answer"(close, provider) {
		provider.answers.unshift(async () => {
			close();
			await Bun.sleep(20);
			return { outcome: "accepted", task: "task-own" };
		});
	},
};
test.each(Object.entries(moments))(
	"a stop %s leaves nothing running, and no task without its ID",
	async (_name, arrange) => {
		const provider = scriptedProvider();
		provider.driver.limits.submit = { count: 1, perMs: 1000 };
		await using test = await testDoor({ provider });
		await test.setUp();
		await connect(test);
		await test.studio().preferences.set("savePrompts", true);
		await send(test, "First");
		const waiting = await send(test, "Second");
		await test.studio().settled();
		expect(await test.studio().jobs.detail(waiting)).toMatchObject({ state: "waiting" });
		test.clock.now += 5000;

		await using stopped = await test.restart();
		const { promise: reached, resolve } = Promise.withResolvers<void>();
		let closing: Promise<void> | undefined;
		{
			using _moment = arrange(() => {
				closing ??= stopped.door.close();
				resolve();
			}, provider);
			const entering = stopped.signIn("b").catch((error: unknown) => error);
			await reached;
			await closing;
			const answer = await entering;
			if (answer instanceof Error) expect(answer).toMatchObject({ reason: "locking" });
		}
		expect(stopped.door.state).toBe("locking");
		const sent = provider.submissions.length;
		await Bun.sleep(20);
		expect(provider.submissions).toHaveLength(sent);

		await using next = await stopped.restart();
		await next.signIn("c");
		await next.studio().settled();
		expect(provider.submissions).toHaveLength(2);
		const { state, task } = (await next.studio().jobs.detail(waiting)) ?? {};
		expect([state, task]).toEqual(["running", expect.stringMatching(/^task-(?:own|2)$/)]);
	},
);

test("a password that was checked before it changed does not get in after the change", async () => {
	await using test = await testDoor();
	const { digest } = await test.claim();
	const { recovery } = test.door;
	if (!recovery) throw new Error("There is no recovery step.");
	const { confirm } = recovery;
	const goOn = Promise.withResolvers<void>();
	recovery.confirm = async (...given) => {
		await goOn.promise;
		return confirm(...given);
	};
	const saving = test.saveRecoveryKey(digest);
	// Its password is right for the keyring of now, and its turn comes after the change.
	const checked = Promise.withResolvers<void>();
	using _slot = around(slot, "openPasswordSlot", { after: checked.resolve });
	const late = test.signIn("b").catch((error: unknown) => error);
	await checked.promise;
	await Bun.sleep(5);
	goOn.resolve();
	expect(await saving).toBe(true);
	expect(await late).toMatchObject({ reason: "stale-proof" });
	expect(test.door.access?.present()).toEqual([digest]);
	await test.signIn("b");
});

test("closing waits for the step under way, so the keyring and the database agree afterwards", async () => {
	await using test = await testDoor();
	const { digest } = await test.claim();
	const { recovery } = test.door;
	if (!recovery) throw new Error("There is no recovery step.");
	const { confirm } = recovery;
	const goOn = Promise.withResolvers<void>();
	recovery.confirm = async (...given) => {
		await goOn.promise;
		return confirm(...given);
	};
	const saving = test.saveRecoveryKey(digest).catch((error: unknown) => error);
	await Bun.sleep(0);
	let isClosed = false;
	const closing = test.door.close().then(() => {
		isClosed = true;
	});
	await Bun.sleep(20);
	expect(isClosed).toBe(false);
	goOn.resolve();
	await closing;
	expect(await saving).toMatchObject({ reason: "locking" });
	expect(test.door.studio).toBeNull();
	await using next = await test.restart();
	expect((await next.signIn("a", { reopen: true })).digest).toBe(digest);
	expect(next.door.state).toBe("open");
});

test("a new recovery key ends every other session at once, and the last sign-out still locks", async () => {
	await using test = await testDoor();
	const { digest, loginId } = await test.claim();
	const other = await test.signIn("b");
	await test.saveRecoveryKey(digest);
	expect(test.door.access?.present()).toEqual([digest]);
	expect(await test.door.access?.session(other.bearer)).toBeNull();
	expect(await test.door.resume(keyOf("b"), undefined)).toBeNull();
	await test.door.signOut(keyOf("a"), loginId);
	await test.locked;
});

test("once the keyring may have changed, a failure locks, and the next opening ends the old sessions", async () => {
	await using test = await testDoor();
	const { digest } = await test.claim();
	const { recovery, access } = test.door;
	if (!recovery || !access) throw new Error("There is no recovery step.");
	const { confirm } = recovery;
	recovery.confirm = () => Promise.reject(new DirectoryError("The disk is full."));
	await expect(test.saveRecoveryKey(digest)).rejects.toThrow("The disk is full.");
	expect(test.door.state).toBe("opening");
	recovery.confirm = confirm;

	using failing = spyOn(access, "followKeyring").mockRejectedValue(new Error("The disk is full."));
	await expect(test.saveRecoveryKey(digest)).rejects.toThrow("Keep this recovery key");
	expect(failing).toHaveBeenCalled();
	expect(test.door.state).toBe("locking");
	await test.locked;
	await using next = await test.restart();
	await next.signIn("b");
	expect(next.door.state).toBe("open");
	expect(await next.door.resume(keyOf("a"), undefined)).toBeNull();

	// The new file can be in place although its writing failed.
	await using late = await testDoor();
	const claimed = await late.claim();
	if (late.door.recovery) late.door.recovery.confirm = () => Promise.reject(new Error("EIO"));
	await expect(late.saveRecoveryKey(claimed.digest)).rejects.toThrow("Keep this recovery key");
	expect(late.door.state).toBe("locking");
});

test("the time for the recovery key is over by the clock, not by the next look at it", async () => {
	await using test = await testDoor();
	const { digest } = await test.claim();
	test.clock.now += 15 * minute;
	await expect(test.saveRecoveryKey(digest)).rejects.toMatchObject({ reason: "locking" });
	expect(test.door.state).toBe("locking");
});

test("a browser that never got its answer, or whose session ran out, does not keep the studio open", async () => {
	await using test = await testDoor();
	await test.setUp();
	await using lost = await test.restart();
	await lost.door.signIn("ada", password, keyOf("b"));
	await lost.studio().settled();
	lost.clock.now += arrivalMs - 1;
	await lost.door.tick();
	expect(lost.door.state).toBe("open");
	lost.clock.now += 1;
	await lost.door.tick();
	expect(lost.door.state).toBe("locking");
	await lost.locked;

	// One that is used all the time still ends after 30 days.
	await using used = await lost.restart();
	const end = used.clock.now + lifetimeMs;
	await useFor(used, (await used.signIn("c")).bearer, lifetimeMs);
	expect(used.door.state).toBe("open");
	used.clock.now = end;
	await used.door.tick();
	expect(used.door.state).toBe("locking");
});

/** An open studio, and what follows it when `vite dev` loads the server again. */
async function reloadable() {
	let kept = (): Kept | null => null;
	const test = await testDoor({
		keep(next) {
			if (next) kept = next;
		},
	});
	const session = await test.setUp();
	return {
		test,
		session,
		reload: () => test.restart({ now: () => test.clock.now, kept: kept() }),
	};
}

test("a session still ends in time after a reload in development", async () => {
	const { test, session, reload } = await reloadable();
	await using _test = test;
	const end = test.clock.now + lifetimeMs;
	await test.studio().lockAfter.set(480);
	while (test.clock.now + 6 * hour < end) {
		test.clock.now += 6 * hour;
		await test.door.access?.session(session.bearer);
		test.door.use();
	}
	test.clock.now = end - 1;
	await using next = await reload();
	expect(await arrives(next)).toBe("open");
	test.clock.now = end;
	expect(await arrives(next)).toBe("locking");
});

test("an unused studio still locks in time after a reload in development", async () => {
	const { test, reload } = await reloadable();
	await using _test = test;
	test.clock.now += hour - 1;
	await using next = await reload();
	expect(await arrives(next)).toBe("open");
	test.clock.now += 1;
	expect(await arrives(next)).toBe("locking");
});

test("a part of closing that fails keeps nothing else from ending", async () => {
	const failed = Promise.withResolvers<void>();
	const test = await testDoor({
		onCatalogCheck: () => {
			failed.resolve();
			throw new Error("The launcher is gone.");
		},
	});
	const opened = await test.claim();
	await failed.promise;
	await expect(test.door.close()).rejects.toThrow("The launcher is gone.");
	const next = await testDoor({ directory: test.directory, at: test.clock.now });
	expect((await next.signIn("a", { reopen: true })).sessionId).toBe(opened.sessionId);
	await next.door.close();
	await rm(test.directory, { recursive: true, force: true });
});

test("a name that nobody can have is refused as a wrong one, without the slow hash", async () => {
	await using test = await testDoor();
	await test.setUp();
	using hash = spyOn(slot, "openPasswordSlot");
	for (const name of ["", "a".repeat(65)])
		await expect(test.door.signIn(name, password, keyOf("b"))).rejects.toMatchObject({
			reason: "invalid-login",
		});
	expect(hash).not.toHaveBeenCalled();
});

test("a stalled upload ends with the studio", async () => {
	await using test = await testDoor();
	const { loginId } = await test.setUp();
	const upload = test.door.admit(() =>
		test.studio().attachments.receive(attachmentId(), new ReadableStream(), {
			name: "slow.png",
			size: 10,
			unchanged: false,
			signal: new AbortController().signal,
		}),
	);
	await Bun.sleep(5);
	await test.door.signOut(keyOf("a"), loginId);
	await expect(upload).rejects.toThrow("Siluet is locking");
	await test.locked;
});

test("locking waits for a request that was let in", async () => {
	await using test = await testDoor();
	const { loginId } = await test.setUp();
	const answer = Promise.withResolvers<void>();
	const admitted = test.door.admit(async () => {
		await answer.promise;
		return test.studio().providerKeys.statuses();
	});
	await test.door.signOut(keyOf("a"), loginId);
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
	await after.door.signIn("ada", next.password, keyOf("b"));
	expect(await after.door.resume(keyOf("a"), undefined)).toBeNull();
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
	await expect(
		next.door.signIn("ada", "not the passphrase at all", keyOf("b")),
	).rejects.toMatchObject({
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
	using timers = spyOn(globalThis, "setTimeout");
	await using _due = await testDoor({ at, catalogCheckedAt: at - day });
	await answered.promise;
	expect(asked).toBe(1);
	const nextDay = () => timers.mock.calls.find(([, ms]) => ms === day)?.[0];
	while (!nextDay()) await Bun.sleep(1);
	nextDay()?.();
	while (asked < 2) await Bun.sleep(1);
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
