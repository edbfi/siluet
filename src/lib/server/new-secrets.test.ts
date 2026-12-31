import { expect, spyOn, test } from "bun:test";
import {
	enableFactor,
	keyOf,
	password,
	prepareFactor,
	type TestDoor,
	testDoor,
} from "../../../tests/fixtures/door";
import { first } from "../../../tests/fixtures/jobs";
import { sketchRequest } from "../../../tests/fixtures/studio";
import { proofMs } from "./owner/access";
import { idleMs } from "./owner/sessions";
import * as directories from "./storage/directory-sync";
import * as keyrings from "./storage/keyring";
import { DirectoryError } from "./storage/private-directory";

// Everything that gives the studio a new password or recovery key.

const next = "another sensible passphrase";
const minute = 60_000;

const change = ({ door }: TestDoor, session: string, code = "", given: object = {}) =>
	door.changePassword(session, { password, code, next, ...given });
/** Show a copy of the new recovery key. */
async function confirm({ door }: TestDoor, session: string) {
	const step = door.recoveryStep(session);
	if (!step) throw new Error("There is no new recovery key.");
	return door.confirmRecoveryKey(
		session,
		step.asked.map((at) => step.words[at]),
	);
}
/** Which password opens the studio in the next process. */
async function opensWith(test: TestDoor) {
	const works = [];
	for (const secret of [password, next])
		if (
			await test.door.signIn("ada", secret, keyOf("probe"), { reopen: true }).then(
				() => true,
				() => false,
			)
		)
			works.push(secret);
	return works;
}
const isLive = async ({ door }: TestDoor, digest: string) => !!(await door.access?.isLive(digest));

/** Pass a call on, but only once `goOn` is called. `reached` says that it has come. */
function gate() {
	const reached = Promise.withResolvers<void>();
	const open = Promise.withResolvers<void>();
	return {
		reached: reached.promise,
		goOn: open.resolve,
		async pass<T>(work: () => Promise<T>) {
			reached.resolve();
			await open.promise;
			return work();
		},
	};
}
/** Hold the writing of a keyring with a new password. */
function slowWrite() {
	const held = gate();
	const { changePassword } = keyrings;
	const spy = spyOn(keyrings, "changePassword").mockImplementation((...given) =>
		held.pass(() => changePassword(...given)),
	);
	return { ...held, [Symbol.dispose]: () => spy.mockRestore() };
}
/** Many turns of the database, in which whatever does not wait would have gone on. */
async function manyTurns({ door }: TestDoor) {
	for (let turn = 0; turn < 50; turn++) await door.access?.username();
}

/** The three ways to a new keyring, from a studio that `a` has open beside another browser. */
const ways = {
	password: { opens: next, run: (test: TestDoor, a: string) => change(test, a) },
	recovery: {
		opens: next,
		async run(test: TestDoor, _a: string, words: string) {
			const { proof } = await test.door.recover(words, keyOf("r"));
			await test.door.finishRecovery(proof, keyOf("r"), next);
		},
	},
	"recovery key": {
		opens: password,
		async run(test: TestDoor, a: string) {
			await test.door.renewRecoveryKey(a, { password, code: "" });
			await confirm(test, a);
		},
	},
};

test("a new password shuts the other browsers out at once, and the one that asked goes on", async () => {
	await using test = await testDoor();
	const { door } = test;
	const { digest, bearer, words } = await test.setUp();
	const other = await test.signIn("b");
	const open = door.access?.ended(other.digest);
	await change(test, digest);
	expect(open?.aborted).toBe(true);
	expect(await door.access?.session(other.bearer)).toBeNull();
	expect(await door.resume(keyOf("b"), undefined)).toBeNull();
	expect(await door.access?.session(bearer)).toMatchObject({ digest });
	expect(door.state).toBe("open");

	await using after = await test.restart();
	expect(await opensWith(after)).toEqual([next]);
	expect(await isLive(after, digest)).toBe(true);
	expect((await after.door.recover(words, keyOf("c"))).username).toBe("ada");
});

test("browsers that wait for a new password get an answer when the time runs out or a lock starts", async () => {
	for (const locks of [false, true]) {
		await using test = await testDoor();
		const { door, clock } = test;
		const { digest } = await test.setUp();
		const other = await test.signIn("b");
		using write = slowWrite();
		const changing = change(test, digest).catch((error: unknown) => error);
		await write.reached;
		const waiting = door.admit(async () => door.access?.session(other.bearer));
		if (locks) door.lock();
		else clock.now += 60 * minute;
		await door.tick();
		// The step goes first, so nobody has to give a password that is about to change.
		expect(door.state).toBe(locks ? "locking" : "open");
		write.goOn();
		expect(await waiting).toBeNull();
		if (locks) {
			expect(await changing).toMatchObject({ reason: "locking" });
			await test.locked;
		} else {
			expect(await changing).toBeUndefined();
			await door.tick();
			// The change is a use.
			expect(door.state).toBe("open");
			clock.now += 60 * minute;
			await door.tick();
			expect(door.state).toBe("locking");
		}
	}
});

test("a new password needs the current one, a code, and to be a good one", async () => {
	await using test = await testDoor();
	const { digest, code, codes } = await enableFactor(test, (await test.setUp()).digest);
	test.clock.now += minute;
	await expect(change(test, digest, code(), { password: next })).rejects.toThrow("Check your");
	await expect(change(test, digest, code(), { next: "short" })).rejects.toThrow("15 characters");
	await expect(change(test, digest, code(), { next: "password".repeat(3) })).rejects.toThrow(
		"easy to guess",
	);
	await expect(change(test, digest, code(), { next: "ada".repeat(6) })).rejects.toThrow("easy");
	await expect(change(test, digest, "")).rejects.toMatchObject({ reason: "invalid-code" });
	await expect(
		change(test, digest, (await test.door.access?.username())?.repeat(40)),
	).rejects.toMatchObject({ reason: "invalid-code" });
	expect(test.door.state).toBe("open");
	await change(test, digest, codes[0]);
	// The same code is used up, and the old password no longer works for anything.
	await expect(change(test, digest, codes[1])).rejects.toThrow("Check your username");
	const changed = test.door.changePassword(digest, {
		password: next,
		code: codes[0],
		next: password,
	});
	await expect(changed).rejects.toMatchObject({ reason: "invalid-code" });
});

test("a keyring that cannot be written changes nothing", async () => {
	for (const [name, { run }] of Object.entries(ways)) {
		await using test = await testDoor();
		const { digest, words } = await test.setUp();
		const other = await test.signIn("b");
		{
			const full = () => Promise.reject(new DirectoryError("The disk is full."));
			using _password = spyOn(keyrings, "changePassword").mockImplementation(full);
			using _words = spyOn(keyrings, "changeRecoveryWords").mockImplementation(full);
			await expect(run(test, digest, words)).rejects.toThrow("The disk is full.");
		}
		expect([name, test.door.state]).toEqual([name, "open"]);
		expect(await test.door.access?.session(other.bearer)).not.toBeNull();
		await using after = await test.restart();
		expect(await opensWith(after)).toEqual([password]);
		expect((await after.door.recover(words, keyOf("c"))).username).toBe("ada");
	}
});

test("a stop after the keyring, or a database that fails then, leaves one password and no old session", async () => {
	for (const [name, { run, opens }] of Object.entries(ways)) {
		await using test = await testDoor();
		const { digest, words } = await test.setUp();
		const other = await test.signIn("b");
		const { access } = test.door;
		if (!access) throw new Error("The studio is not open.");
		let crashed: TestDoor | undefined;
		using _failing = spyOn(access, "followKeyring").mockImplementation(async () => {
			crashed = await test.crash();
			throw new Error("The disk is full.");
		});
		const refusal = await run(test, digest, words).catch((error: Error) => error.message);
		expect(refusal).toStartWith("Siluet could not finish, and locks");
		// The one who recovers does not know the old password.
		if (name === "recovery") expect(refusal).toEndWith("start again from your recovery key.");
		expect([name, test.door.state]).toEqual([name, "locking"]);
		await test.locked;
		if (!crashed) throw new Error("Expected a crash.");
		await using stopped = crashed;
		await using after = await test.restart();
		for (const next of [stopped, after]) {
			expect([name, await opensWith(next)]).toEqual([name, [opens]]);
			expect([await isLive(next, digest), await isLive(next, other.digest)]).toEqual([
				false,
				false,
			]);
		}
	}
});

test("a sign-in with the old password that waited for the new one is refused", async () => {
	await using test = await testDoor();
	const { digest } = await test.setUp();
	using writing = slowWrite();
	const changing = change(test, digest);
	await writing.reached;
	const checked = Promise.withResolvers<void>();
	const { openKeyring } = keyrings;
	using _checking = spyOn(keyrings, "openKeyring").mockImplementation((...given) =>
		openKeyring(...given).finally(checked.resolve),
	);
	const late = test.door.signIn("ada", password, keyOf("b")).catch((error: unknown) => error);
	await checked.promise;
	writing.goOn();
	await changing;
	expect(await late).toMatchObject({ reason: "stale-proof" });
	expect(test.door.access?.present()).toEqual([digest]);
});

test("a stop while the new password is written says which password to use", async () => {
	await using test = await testDoor();
	const { digest } = await test.setUp();
	const { changePassword } = keyrings;
	let closing: Promise<void> | undefined;
	using _slow = spyOn(keyrings, "changePassword").mockImplementation(async (...given) => {
		closing = test.door.close();
		return changePassword(...given);
	});
	await expect(change(test, digest)).rejects.toThrow("Sign in with your new password first");
	await closing;
	await using after = await test.restart();
	expect(await opensWith(after)).toEqual([next]);
});

/** A studio that is sending one job while another waits. */
async function sending() {
	const test = await testDoor();
	const session = await test.setUp();
	const studio = test.studio();
	await studio.providerKeys.connect(test.provider.driver, "key-one");
	const leaving = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	test.provider.answers.push(async () => {
		leaving.resolve();
		await answered.promise;
		return { outcome: "accepted", task: "task-late" };
	});
	const send = (prompt: string) => first(studio.jobs.send(sketchRequest(studio, { prompt })));
	const id = await send("Under way");
	await leaving.promise;
	const job = async (id: string) => studio.jobs.detail(id);
	const pausing = Promise.withResolvers<void>();
	const { pauseSubmissions } = studio;
	studio.pauseSubmissions = (replyMs) => {
		const paused = pauseSubmissions(replyMs);
		pausing.resolve();
		return paused;
	};
	const answer = answered.resolve;
	return { test, studio, ...session, id, job, send, answer, pausing: pausing.promise };
}

test("a new password waits for the answer to a submission, and no other starts meanwhile", async () => {
	const { test, studio, digest, id, job, send, answer, pausing } = await sending();
	await using _test = test;
	const changing = change(test, digest);
	await pausing;
	// Nobody else has to wait for it.
	const other = await test.signIn("b");
	expect((await test.door.signOut(keyOf("b"), other.loginId)).outcome).toBe("ended");
	const waiting = await send("After it");
	await manyTurns(test);
	expect(test.provider.submissions).toHaveLength(1);
	expect(await job(waiting)).toMatchObject({ state: "waiting" });
	answer();
	await changing;
	expect(await job(id)).toMatchObject({ state: "running", task: "task-late" });
	await studio.settled();
	expect(await job(waiting)).toMatchObject({ state: "running" });
	expect(test.provider.submissions).toHaveLength(2);
});

test("without that answer the change is refused, and not even a backup code is used up", async () => {
	const { test, studio, digest, id, job, answer } = await sending();
	await using _test = test;
	const enabled = await enableFactor(test, digest);
	const { pauseSubmissions } = studio;
	{
		using _soon = spyOn(studio, "pauseSubmissions").mockImplementation(() => pauseSubmissions(20));
		await expect(change(test, enabled.digest, enabled.codes[0])).rejects.toThrow(
			"Nothing has changed",
		);
	}
	expect(test.door.state).toBe("open");
	expect(await test.door.access?.security.status(enabled.digest)).toMatchObject({ remaining: 10 });
	answer();
	await studio.settled();
	expect(await job(id)).toMatchObject({ state: "running", task: "task-late" });
	await change(test, enabled.digest, enabled.codes[0]);
});

test("a stop while a new password waits refuses it, and keeps the answer", async () => {
	const { test, digest, id, answer, pausing } = await sending();
	await using _test = test;
	const changing = change(test, digest).catch((error: unknown) => error);
	await pausing;
	const closing = test.door.close();
	expect(await changing).toMatchObject({ reason: "locking" });
	answer();
	await closing;
	await using after = await test.restart();
	expect(await opensWith(after)).toEqual([password]);
	expect(await after.studio().jobs.detail(id)).toMatchObject({ task: "task-late" });
});

test("a forgotten password is replaced with the recovery key and a code, and never without the code", async () => {
	await using test = await testDoor();
	const { digest, words } = await test.setUp();
	const enabled = await enableFactor(test, digest);
	await using locked = await test.restart();
	const { door, clock } = locked;
	clock.now += minute;
	const signingIn = await door.signIn("ada", password, keyOf("r"));
	if (signingIn.kind !== "pending") throw new Error("Expected a code to be asked for.");
	await expect(door.finishRecovery(signingIn.proof, keyOf("r"), next)).rejects.toMatchObject({
		reason: "stale-proof",
	});
	const { proof, needsCode } = await door.recover(words, keyOf("r"));
	expect([needsCode, door.state, door.studio]).toEqual([true, "opening", null]);
	const stale = { reason: "stale-proof" };
	await expect(door.finishRecovery(proof, keyOf("r"), next)).rejects.toMatchObject(stale);
	await expect(
		door.completeSignIn(proof, keyOf("r"), enabled.code(clock.now)),
	).rejects.toMatchObject(stale);
	await expect(
		door.giveRecoveryCode(proof, keyOf("other"), enabled.code(clock.now)),
	).rejects.toMatchObject(stale);
	await expect(door.giveRecoveryCode(proof, keyOf("r"), "000000")).rejects.toMatchObject({
		reason: "invalid-code",
	});
	await expect(door.giveRecoveryCode(proof, keyOf("r"), words)).rejects.toThrow(
		"replaces your password",
	);
	await expect(door.finishRecovery(proof, keyOf("r"), next)).rejects.toMatchObject(stale);
	const code = enabled.code(clock.now);
	const accepted = await door.giveRecoveryCode(proof, keyOf("r"), code);
	// The browser that lost this answer gets it again, and no other code or browser does.
	expect(await door.giveRecoveryCode(proof, keyOf("r"), code)).toEqual(accepted);
	for (const [key, given] of [
		["r", "000000"],
		["other", code],
	])
		await expect(door.giveRecoveryCode(proof, keyOf(key), given)).rejects.toMatchObject(stale);
	await expect(door.finishRecovery(proof, keyOf("r"), "short")).rejects.toThrow("15 characters");
	const issued = await door.finishRecovery(proof, keyOf("r"), next);
	expect([door.state, door.access?.present()]).toEqual(["open", [issued.digest]]);
	expect(await isLive(locked, enabled.digest)).toBe(false);
	expect(await door.access?.security.status(issued.digest)).toMatchObject({ enabled: true });

	await using after = await locked.restart();
	await expect(after.door.signIn("ada", password, keyOf("c"))).rejects.toMatchObject({
		reason: "invalid-login",
	});
	expect((await after.door.signIn("ada", next, keyOf("c"))).kind).toBe("pending");
});

test("a recovery that is given up or takes too long locks again", async () => {
	await using test = await testDoor();
	const { words } = await test.setUp();
	await using cancelled = await test.restart();
	const { proof } = await cancelled.door.recover(words, keyOf("r"));
	cancelled.door.cancelSignIn(proof, keyOf("r"));
	expect(cancelled.door.state).toBe("locking");
	await cancelled.locked;
	await using late = await cancelled.restart();
	await late.door.recover(words, keyOf("r"));
	late.clock.now += proofMs - 1;
	await late.door.tick();
	expect(late.door.state).toBe("opening");
	late.clock.now += 1;
	await late.door.tick();
	expect(late.door.state).toBe("locking");
});

test("recovering in an open studio ends every session but the browser's own", async () => {
	await using test = await testDoor();
	const own = await test.setUp();
	const other = await test.signIn("b");
	const { proof } = await test.door.recover(own.words, keyOf("a"));
	const issued = await test.door.finishRecovery(proof, keyOf("a"), next);
	expect(issued.sessionId).toBe(own.sessionId);
	expect(await test.door.access?.session(other.bearer)).toBeNull();
	expect(await test.door.access?.session(own.bearer)).toBeNull();
	expect(await test.door.access?.session(issued.bearer)).not.toBeNull();
	expect(test.door.state).toBe("open");
});

test("a recovery behind a lock keeps the session of the browser's old key only while it is live", async () => {
	await using test = await testDoor();
	const own = await test.setUp();
	let door = test;
	for (const [wait, isKept] of [
		[0, true],
		[idleMs, false],
	] as const) {
		door = await door.restart();
		door.clock.now += wait;
		const { proof } = await door.door.recover(own.words, keyOf("new"));
		const issued = await door.door.finishRecovery(proof, keyOf("new"), next, keyOf("a"));
		expect([issued.kept, issued.sessionId === own.sessionId]).toEqual([isKept, isKept]);
		expect((await door.door.resume(keyOf("new"), undefined)) === null).toBe(isKept);
	}
	await door[Symbol.asyncDispose]();
});

test("two-step sign-in that is turned on first keeps the old password, whatever was about to change it", async () => {
	for (const way of ["password", "recovery"] as const) {
		await using test = await testDoor();
		const { digest, words } = await test.setUp();
		const { proof } = await test.door.recover(words, keyOf("r"));
		const { activate } = await prepareFactor(test, digest);
		const studio = test.studio();
		const { pauseSubmissions } = studio;
		studio.pauseSubmissions = async (replyMs) => {
			await activate();
			return pauseSubmissions(replyMs);
		};
		const changing =
			way === "password" ? change(test, digest) : test.door.finishRecovery(proof, keyOf("r"), next);
		await expect(changing).rejects.toMatchObject({ reason: "stale-proof" });
		expect(test.door.state).toBe("open");
		await using after = await test.restart();
		expect((await after.door.signIn("ada", password, keyOf("b"))).kind).toBe("pending");
	}
});

test("two-step sign-in waits while a new password is written, and then its browser is signed out", async () => {
	await using test = await testDoor();
	const { digest, words } = await test.setUp();
	const { proof } = await test.door.recover(words, keyOf("r"));
	const { activate } = await prepareFactor(test, digest);
	using writing = slowWrite();
	const recovering = test.door.finishRecovery(proof, keyOf("r"), next);
	await writing.reached;
	const late = activate().catch((error: unknown) => error);
	await manyTurns(test);
	writing.goOn();
	const issued = await recovering;
	expect(await late).toMatchObject({ reason: "stale-proof" });
	expect(test.door.state).toBe("open");
	expect(await test.door.access?.security.status(issued.digest)).toMatchObject({ enabled: false });
});

test("no other session gets anything from the moment a new password is in place", async () => {
	for (const end of ["written", "unsure", "refused"]) {
		await using test = await testDoor();
		const { digest, bearer } = await test.setUp();
		const other = await test.signIn("b");
		const { access } = test.door;
		const syncing = gate();
		const { syncDirectory } = directories;
		// The new keyring has its name by then, but may not be on the disk yet.
		using _late = spyOn(directories, "syncDirectory").mockImplementation((path) =>
			syncing.pass(async () => {
				if (end === "unsure") throw new Error("EIO");
				return syncDirectory(path);
			}),
		);
		const { changePassword } = keyrings;
		using _early = spyOn(keyrings, "changePassword").mockImplementation((...given) =>
			end === "refused"
				? syncing.pass(async () => {
						throw new DirectoryError("The disk is full.");
					})
				: changePassword(...given),
		);
		const changing = change(test, digest).catch((error: Error) => error);
		await syncing.reached;
		let answers = 0;
		const asked = [
			access?.session(other.bearer),
			access?.resume(keyOf("b"), undefined).catch(() => null),
		].map((answer) => answer?.finally(() => answers++));
		await manyTurns(test);
		expect(answers).toBe(0);
		expect(await access?.session(bearer)).toMatchObject({ digest });
		syncing.goOn();
		await changing;
		const got = (await Promise.all(asked)).map((answer) => answer?.digest ?? null);
		const expected = end === "refused" ? other.digest : null;
		expect([end, ...got]).toEqual([end, expected, expected]);
	}
});

test("a change that was sent twice costs no second code", async () => {
	await using test = await testDoor();
	const { digest, codes } = await enableFactor(test, (await test.setUp()).digest);
	const sent = await Promise.allSettled([
		change(test, digest, codes[0]),
		change(test, digest, codes[0]),
	]);
	expect(sent.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
	// Five wrong ones are allowed, and none was counted yet.
	const wrong = () =>
		test.door.changePassword(digest, { password: next, code: "000000", next: password });
	for (let i = 0; i < 5; i++) await expect(wrong()).rejects.toMatchObject({ status: 403 });
	await expect(wrong()).rejects.toMatchObject({ status: 429 });
});

test("a recovery key that is mistyped, another studio's or a backup code gets its own answer", async () => {
	await using test = await testDoor();
	const { digest } = await test.setUp();
	await using another = await testDoor();
	const { words } = await another.setUp();
	const { codes } = await enableFactor(test, digest);
	const { recover } = test.door;
	await expect(recover("abandon ability", keyOf("r"))).rejects.toThrow("not the 24 words");
	await expect(recover(words, keyOf("r"))).rejects.toThrow("It may belong to another one");
	await expect(recover(codes[0], keyOf("r"))).rejects.toThrow("This is a backup code");
});

test("a studio whose setup was not finished says that no recovery key can help", async () => {
	await using test = await testDoor();
	await test.claim();
	await using next = await test.restart();
	const refusal = await next.door
		.recover("one two three", keyOf("r"))
		.catch((error: Error) => error);
	expect(refusal).toMatchObject({ status: 403 });
	expect(String(refusal)).toContain("Setup was not finished");
	expect(String(refusal)).not.toContain(test.directory);
	expect(next.door.state).toBe("locked");
});

test("nobody can hold up a recovery with wrong keys", async () => {
	await using test = await testDoor();
	const { words } = await test.setUp();
	for (let i = 0; i < 20; i++)
		await expect(test.door.recover("wrong", keyOf("r"))).rejects.toMatchObject({ status: 403 });
	await test.door.recover(words, keyOf("r"));
});

test("the old recovery key works until the new one is confirmed, and not after", async () => {
	await using test = await testDoor();
	const { door, clock } = test;
	const { digest, words } = await test.setUp();
	const other = await test.signIn("b");
	const renew = () => door.renewRecoveryKey(digest, { password, code: "" });
	await expect(door.renewRecoveryKey(digest, { password: next, code: "" })).rejects.toThrow(
		"Check your",
	);
	await renew();
	// Only the browser that asked sees them, and only for a while.
	expect([door.recoveryStep(other.digest), door.recovery]).toEqual([null, null]);
	await expect(door.confirmRecoveryKey(other.digest, [])).rejects.toMatchObject({
		reason: "stale-proof",
	});
	expect(await door.confirmRecoveryKey(digest, ["abandon", "abandon"])).toBe(false);
	clock.now += 15 * minute;
	await expect(confirm(test, digest)).rejects.toThrow();
	await test.door.tick();
	await door.keepRecoveryKey(digest);
	await renew();
	await door.keepRecoveryKey(digest);
	expect(door.recoveryStep(digest)).toBeNull();
	await renew();
	const created = door.recoveryStep(digest)?.words.join(" ") ?? "";
	expect((await door.recover(words, keyOf("r"))).username).toBe("ada");
	await confirm(test, digest);
	await expect(door.keepRecoveryKey(digest)).rejects.toThrow("is in use already");
	await expect(door.recover(words, keyOf("r"))).rejects.toThrow(
		"a newer recovery key has replaced it",
	);
	expect((await door.recover(created, keyOf("r"))).username).toBe("ada");
	expect(await door.access?.session(other.bearer)).toBeNull();
	expect(await isLive(test, digest)).toBe(true);
});
