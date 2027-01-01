import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { keyOf } from "../../../../tests/fixtures/door";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openTestStorage } from "../../../../tests/fixtures/storage";
import type { Storage } from "../storage/storage";
import { arrivalMs, createOwnerAccess, type OwnerAccess, proofMs } from "./access";
import { type Attempts, createAttempts } from "./attempts";
import { AccessError, recoverMessage } from "./errors";
import { adoptKeyring, idleMs, lifetimeMs } from "./sessions";

const password = "a sensible local passphrase";
const day = 86_400_000;
let directory: string;
let storage: Storage;
let time: number;
let access: OwnerAccess;
let attempts: Attempts;

async function open() {
	storage = await openTestStorage(directory);
	attempts = createAttempts(() => time);
	access = createOwnerAccess(storage, {
		attempts,
		async checkPassword(_username, given) {
			if (given !== password) throw new AccessError("Check your password.", 403, "invalid-login");
		},
		inTurn: (work) => work(),
		onChange: () => {},
		now: () => time,
		clock: () => time,
	});
}
beforeEach(async () => {
	directory = await createOwnerDirectory();
	time = 1_700_000_010_000;
	await open();
});
afterEach(async () => {
	await storage.close();
	await rm(directory, { recursive: true, force: true });
});

async function signIn(key: string, base: string | null = null) {
	const result = await access.signIn(keyOf(key), base === null ? null : keyOf(base));
	if (result.kind !== "session") throw new Error("Expected a session.");
	return result;
}
const claim = () => signIn("a");
async function pendingSignIn(key: string, base: string | null = null) {
	const result = await access.signIn(keyOf(key), base === null ? null : keyOf(base));
	if (result.kind !== "pending") throw new Error("Expected a pending sign-in.");
	return result.proof;
}
async function candidate(action: "enable" | "replace", session: string, code = "") {
	const result = await access.security.change(action, session, password, code);
	if (result.kind !== "candidate") throw new Error("Expected an authenticator to set up.");
	return { ...result, totp: new TOTP({ secret: result.manual }) };
}
async function enable(session: string) {
	const { totp, digest } = await candidate("enable", session);
	const changed = await access.security.activate(
		session,
		digest,
		totp.generate({ timestamp: time }),
	);
	return { ...changed, totp };
}
/** Make every new session fail, as a full disk would. */
const breakSessions = () =>
	storage.use((db) =>
		db.run(
			sql`CREATE TRIGGER broken BEFORE INSERT ON session BEGIN SELECT RAISE(ABORT,'broken'); END`,
		),
	);
const mendSessions = () => storage.use((db) => db.run(sql`DROP TRIGGER broken`));

test("a session ends after 7 idle days or 30 days in all", async () => {
	const { bearer, digest } = await claim();
	const ended = access.ended(digest);
	expect(await access.session(bearer)).toMatchObject({ digest });
	time += idleMs;
	expect(await access.isLive(digest)).toBe(false);
	expect(ended.aborted).toBe(false);
	expect(await access.session(bearer)).toBeNull();
	expect(ended.aborted).toBe(true);

	const second = await signIn("a");
	for (let at = 1; at < lifetimeMs / day; at++) {
		time += day;
		expect(await access.session(second.bearer)).not.toBeNull();
	}
	time += day;
	expect(await access.session(second.bearer)).toBeNull();
	expect(await access.resume(keyOf("a"), undefined)).toBeNull();
});

test("peeking and resuming do not keep an idle session alive", async () => {
	const { bearer } = await claim();
	time += idleMs - 1;
	expect(await access.session(bearer, { peek: true })).not.toBeNull();
	expect(await access.resume(keyOf("a"), undefined)).not.toBeNull();
	time += 1;
	expect(await access.session(bearer)).toBeNull();
});

test("a clock set back does not sign anyone out", async () => {
	const { bearer } = await claim();
	time -= day;
	expect(await access.session(bearer)).not.toBeNull();
});

test("a session survives a restart, but its browser gives the password again before it gets anything", async () => {
	const { bearer, sessionId } = await claim();
	await storage.close();
	await open();
	expect(await access.session(bearer)).toBeNull();
	await expect(access.resume(keyOf("a"), undefined)).rejects.toMatchObject({ reason: "locked" });
	const other = await signIn("b");
	await expect(access.resume(keyOf("a"), undefined)).rejects.toMatchObject({ reason: "locked" });
	const again = await access.signIn(keyOf("a"), null, { reopen: true });
	expect(again).toMatchObject({ kind: "session", sessionId, username: "ada" });
	expect(await access.resume(keyOf("a"), undefined)).toMatchObject({ sessionId });
	// A key counts only with the algorithm that it was enrolled with.
	expect(await access.resume({ algorithm: "ML-DSA-87", spki: "a" }, undefined)).toBeNull();
	expect(access.present()).toHaveLength(2);
	expect(await access.session(other.bearer)).not.toBeNull();
});

test("a session that goes on needs no code after a restart, and one that ran out does", async () => {
	const { digest, sessionId, loginId } = await enable((await claim()).digest);
	await storage.close();
	await open();
	expect(await access.signIn(keyOf("a"), null, { reopen: true })).toMatchObject({
		sessionId,
		loginId,
	});
	expect(await access.isLive(digest)).toBe(true);
	time += idleMs;
	expect(await access.signIn(keyOf("a"), null, { reopen: true })).toMatchObject({
		kind: "pending",
	});
});

test("a sign-in whose answer was lost can be repeated after a restart", async () => {
	const { sessionId } = await signIn("b", "a");
	await storage.close();
	await open();
	expect(await signIn("b", "a")).toMatchObject({ sessionId });
});

test("another keyring ends the sessions from before it, once", async () => {
	const first = await claim();
	const kept = await signIn("b");
	const adopt = (revision: number, session?: string) =>
		storage.transaction((tx) => adoptKeyring(tx, revision, session));
	expect(await adopt(1)).toEqual([]);
	expect(await adopt(2, kept.digest)).toEqual([first.digest]);
	expect(await adopt(2)).toEqual([]);
	expect(await adopt(3)).toEqual([kept.digest]);
});

test("signing out ends that login only, and closes what it has open", async () => {
	const first = await claim();
	const other = await signIn("b");
	const ended = access.ended(first.digest);
	expect(await access.signOut(keyOf("a"), "another login")).toBe("other");
	// A key made after the browser lost "a" cannot end that login, and is told that it goes on.
	expect(await access.signOut(keyOf("b"), first.loginId)).toBe("other-key");
	expect(await access.signOut(keyOf("signed out"), first.loginId)).toBe("other-key");
	expect(ended.aborted).toBe(false);
	expect(await access.signOut(keyOf("a"), first.loginId)).toBe("ended");
	expect(ended.aborted).toBe(true);
	expect(await access.session(first.bearer)).toBeNull();
	expect(await access.session(other.bearer)).not.toBeNull();
	expect(await access.signOut(keyOf("a"), first.loginId)).toBe("none");
});

test("signing in with a new key ends the session of the key it replaces", async () => {
	const first = await claim();
	await expect(signIn("a")).rejects.toMatchObject({ reason: "session-live" });
	const next = await signIn("b", "a");
	expect(await access.session(first.bearer)).toBeNull();
	expect(await access.session(next.bearer)).not.toBeNull();
	expect(next.loginId).not.toBe(first.loginId);
});

test("turning on the authenticator ends every session and continues the one that did it", async () => {
	const first = await claim();
	const other = await signIn("b");
	const enabled = await enable(first.digest);
	expect(enabled.codes).toHaveLength(10);
	expect(new Set(enabled.codes).size).toBe(10);
	expect(enabled.loginId).toBe(first.loginId);
	expect(enabled.sessionId).not.toBe(first.sessionId);
	expect(await access.session(first.bearer)).toBeNull();
	expect(await access.session(other.bearer)).toBeNull();
	expect(await access.session(enabled.bearer)).not.toBeNull();
	expect(await access.security.status(enabled.digest)).toEqual({
		enabled: true,
		remaining: 10,
		candidate: null,
	});
	const stored = await storage.use((db) =>
		db.get<{ factor: string }>(sql`SELECT factor FROM owner`),
	);
	expect(stored?.factor).not.toContain(enabled.totp.secret.base32);
});

test("each code works once, also after a restart or a clock set back", async () => {
	const { totp, codes } = await enable((await claim()).digest);
	const used = totp.generate({ timestamp: time });
	let proof = await pendingSignIn("b");
	await expect(access.completeSignIn(proof, keyOf("b"), used)).rejects.toMatchObject({
		reason: "invalid-code",
	});
	time += 30_000;
	const code = totp.generate({ timestamp: time });
	const results = await Promise.allSettled([
		access.completeSignIn(proof, keyOf("b"), code),
		access.completeSignIn(proof, keyOf("b"), code),
	]);
	expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);

	await storage.close();
	await open();
	await expect(access.completeSignIn(proof, keyOf("b"), codes[0])).rejects.toThrow("expired");
	proof = await pendingSignIn("c");
	for (const back of [0, 30_000])
		await expect(
			access.completeSignIn(proof, keyOf("c"), totp.generate({ timestamp: time - back })),
		).rejects.toThrow("unused code");
	await access.completeSignIn(proof, keyOf("c"), codes[0].toLowerCase().replaceAll("-", ""));
	proof = await pendingSignIn("d");
	await expect(access.completeSignIn(proof, keyOf("d"), codes[0])).rejects.toThrow("unused code");
});

test("a failed sign-in or change does not use up its backup code", async () => {
	const enabled = await enable((await claim()).digest);
	const [code] = enabled.codes;
	const proof = await pendingSignIn("b");
	await breakSessions();
	await expect(access.completeSignIn(proof, keyOf("b"), code)).rejects.toThrow();
	await expect(access.security.change("disable", enabled.digest, password, code)).rejects.toThrow();
	await mendSessions();
	expect(await access.security.status(enabled.digest)).toMatchObject({
		enabled: true,
		remaining: 10,
	});
	const changed = await access.security.change("regenerate", enabled.digest, password, code);
	if (changed.kind !== "changed") throw new Error("Expected new codes.");
	expect(changed.codes).not.toContain(code);
	const off = await access.security.change("disable", changed.digest, password, changed.codes[0]);
	if (off.kind !== "changed") throw new Error("Expected the authenticator to be off.");
	expect(off.codes).toEqual([]);
	expect(await access.security.status(off.digest)).toMatchObject({ enabled: false, remaining: 0 });
	await signIn("b");
});

test("a pending sign-in belongs to its key, lasts five minutes and is replaced by the next", async () => {
	const { codes } = await enable((await claim()).digest);
	const proof = await pendingSignIn("b");
	await expect(access.completeSignIn(proof, keyOf("c"), codes[0])).rejects.toThrow("expired");
	access.cancelSignIn(proof, keyOf("c"));
	const next = await pendingSignIn("b");
	await expect(access.completeSignIn(proof, keyOf("b"), codes[0])).rejects.toThrow("expired");
	time += proofMs;
	await expect(access.completeSignIn(next, keyOf("b"), codes[0])).rejects.toThrow("expired");
	const last = await pendingSignIn("b");
	access.cancelSignIn(last, keyOf("b"));
	await expect(access.completeSignIn(last, keyOf("b"), codes[0])).rejects.toThrow("expired");
	// None of those reached the code check, so none used up an attempt.
	expect(await storage.use((db) => db.get(sql`SELECT factor_failures AS n FROM owner`))).toEqual({
		n: 0,
	});
});

test("setting up an authenticator belongs to one live session and lasts five minutes", async () => {
	const first = await claim();
	const other = await signIn("b");
	const setup = await candidate("enable", first.digest);
	const resume = async (session: string, digest?: string) =>
		(await access.security.status(session, digest)).candidate;
	expect(await resume(first.digest, setup.digest)).toMatchObject({ manual: setup.manual });
	expect(await resume(first.digest)).toBeNull();
	expect(await resume(first.digest, "f".repeat(64))).toBeNull();
	expect(await resume(other.digest, setup.digest)).toBeNull();
	const code = () => setup.totp.generate({ timestamp: time });
	await expect(access.security.activate(other.digest, setup.digest, code())).rejects.toThrow(
		"expired",
	);
	await expect(access.security.activate(first.digest, setup.digest, "000000")).rejects.toThrow(
		"unused code",
	);
	time += proofMs;
	expect(await resume(first.digest, setup.digest)).toBeNull();
	await expect(access.security.activate(first.digest, setup.digest, code())).rejects.toThrow(
		"expired",
	);
	const again = await candidate("enable", first.digest);
	await access.signOut(keyOf("a"), first.loginId);
	expect(await resume(first.digest, again.digest)).toBeNull();
});

test("a failed replacement keeps the earlier authenticator", async () => {
	const enabled = await enable((await claim()).digest);
	const setup = await candidate("replace", enabled.digest, enabled.codes[0]);
	await breakSessions();
	await expect(
		access.security.activate(
			enabled.digest,
			setup.digest,
			setup.totp.generate({ timestamp: time }),
		),
	).rejects.toThrow();
	await mendSessions();
	time += 30_000;
	const proof = await pendingSignIn("b");
	await access.completeSignIn(proof, keyOf("b"), enabled.totp.generate({ timestamp: time }));
});

test("a hundred wrong codes in a row leave only recovery on this computer", async () => {
	const { codes } = await enable((await claim()).digest);
	let proof = "";
	for (let i = 0; i < 100; i++) {
		if (i % 5 === 0) {
			time += proofMs;
			proof = await pendingSignIn("b");
		}
		await expect(access.completeSignIn(proof, keyOf("b"), "wrong")).rejects.toThrow("unused code");
	}
	time += proofMs;
	proof = await pendingSignIn("b");
	await expect(access.completeSignIn(proof, keyOf("b"), codes[0])).rejects.toThrow(recoverMessage);
}, 60_000);

test("a change needs the password, and wrong codes are throttled for a while", async () => {
	const { digest, codes } = await enable((await claim()).digest);
	await expect(access.security.change("disable", digest, "wrong", codes[0])).rejects.toMatchObject({
		reason: "invalid-login",
	});
	const proof = await pendingSignIn("b");
	for (let i = 0; i < 5; i++)
		await expect(access.completeSignIn(proof, keyOf("b"), "wrong")).rejects.toThrow("unused code");
	await expect(access.completeSignIn(proof, keyOf("b"), codes[0])).rejects.toThrow(
		"Try again in 300",
	);
});

test("a session that ends while its bearer is looked up is refused, and does not come back", async () => {
	const kept = await claim();
	const other = await signIn("b");
	const asked = access.session(other.bearer);
	const renewed = access.resume(keyOf("b"), undefined).catch((error: unknown) => error);
	const heir = { session: kept.digest };
	access.holdOthers(heir)(false);
	const changed = access.followKeyring(2, heir);
	expect(await asked).toBeNull();
	expect(await renewed).toMatchObject({ reason: "locked" });
	await changed;
	expect(access.present()).toEqual([kept.digest]);
});

test("a browser has two minutes to come, however often its bearer is renewed", async () => {
	await claim();
	time += arrivalMs - 1;
	await access.resume(keyOf("a"), undefined);
	access.sweep();
	expect(access.present()).toHaveLength(1);
	time += 1;
	access.sweep();
	expect(access.present()).toEqual([]);
});
