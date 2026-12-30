import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { openStorage, type Storage } from "../storage/storage";
import { createOwnerAccess, type OwnerAccess, proofMs } from "./access";
import { recoverMessage } from "./errors";
import { recoverOwner } from "./recover";
import { idleMs, lifetimeMs } from "./sessions";

const password = "a sensible local passphrase";
const day = 86_400_000;
let directory: string;
let storage: Storage;
let time: number;
let access: OwnerAccess;

async function open() {
	storage = await openStorage(directory);
	access = createOwnerAccess(storage, { now: () => time });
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

const claim = (key = "a") => access.claim(access.createClaimToken(), "ada", password, key);
async function signIn(key: string, base: string | null = null) {
	const result = await access.signIn("ada", password, key, base);
	if (result.kind !== "session") throw new Error("Expected a session.");
	return result;
}
async function pendingSignIn(key: string, base: string | null = null) {
	const result = await access.signIn("ada", password, key, base);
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

test("a claim token works once, for 15 minutes, and only for the first owner", async () => {
	const expired = access.createClaimToken();
	time += 15 * 60_000;
	await expect(access.claim(expired, "ada", password, "a")).rejects.toMatchObject({
		reason: "invalid-claim",
	});
	const token = access.createClaimToken();
	await expect(access.claim(token, "ada", "short", "a")).rejects.toMatchObject({ status: 400 });
	await expect(access.claim(token, "\u0007", password, "a")).rejects.toMatchObject({ status: 400 });
	const results = await Promise.allSettled(
		["a", "b"].map((key) => access.claim(token, key, password, key)),
	);
	expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
	await expect(claim("c")).rejects.toMatchObject({ reason: "invalid-claim" });
});

test("a claim that fails to store its session leaves no owner, and the token still works", async () => {
	const token = access.createClaimToken();
	await breakSessions();
	await expect(access.claim(token, "ada", password, "a")).rejects.toThrow();
	expect(await access.hasOwner()).toBe(false);
	await mendSessions();
	expect((await access.claim(token, "ada", password, "a")).bearer).toBeString();
});

test("wrong tokens and passwords are throttled for a while", async () => {
	const token = access.createClaimToken();
	for (let i = 0; i < 5; i++)
		await expect(access.claim("wrong", "ada", password, "a")).rejects.toThrow("claim token");
	await expect(access.claim(token, "ada", password, "a")).rejects.toMatchObject({ status: 429 });
	time += 5 * 60_000;
	await access.claim(token, "ada", password, "a");
	await expect(access.signIn("other", password, "b")).rejects.toMatchObject({
		reason: "invalid-login",
	});
	// Too long to be a password, so it is refused before the slow hash.
	for (let i = 0; i < 9; i++)
		await expect(access.signIn("ada", "x".repeat(1025), "b")).rejects.toThrow("password");
	await expect(access.signIn("ada", password, "b")).rejects.toThrow("Try again in 300 seconds");
	time += 5 * 60_000;
	await signIn("b");
});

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
	expect(await access.resume("a", undefined)).toBeNull();
});

test("peeking and resuming do not keep an idle session alive", async () => {
	const { bearer } = await claim();
	time += idleMs - 1;
	expect(await access.session(bearer, { peek: true })).not.toBeNull();
	expect(await access.resume("a", undefined)).not.toBeNull();
	time += 1;
	expect(await access.session(bearer)).toBeNull();
});

test("a clock set back does not sign anyone out", async () => {
	const { bearer } = await claim();
	time -= day;
	expect(await access.session(bearer)).not.toBeNull();
});

test("a session survives a restart, but bearers do not", async () => {
	const { bearer, sessionId } = await claim();
	await storage.close();
	await open();
	expect(await access.session(bearer)).toBeNull();
	const resumed = await access.resume("a", undefined);
	expect(resumed?.sessionId).toBe(sessionId);
	expect(await access.session(resumed?.bearer ?? null)).not.toBeNull();
});

test("signing out ends that login only, and closes what it has open", async () => {
	const first = await claim();
	const other = await signIn("b");
	const ended = access.ended(first.digest);
	expect(await access.signOut("a", "another login")).toBe("other");
	// A key made after the browser lost "a" cannot end that login, and is told that it goes on.
	expect(await access.signOut("b", first.loginId)).toBe("other-key");
	expect(await access.signOut("signed out", first.loginId)).toBe("other-key");
	expect(ended.aborted).toBe(false);
	expect(await access.signOut("a", first.loginId)).toBe("ended");
	expect(ended.aborted).toBe(true);
	expect(await access.session(first.bearer)).toBeNull();
	expect(await access.session(other.bearer)).not.toBeNull();
	expect(await access.signOut("a", first.loginId)).toBe("none");
});

test("signing in with a new key ends the session of the key it replaces", async () => {
	const first = await claim();
	await expect(access.signIn("ada", password, "a")).rejects.toMatchObject({
		reason: "session-live",
	});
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
	await expect(access.completeSignIn(proof, "b", used)).rejects.toMatchObject({
		reason: "invalid-code",
	});
	time += 30_000;
	const code = totp.generate({ timestamp: time });
	const results = await Promise.allSettled([
		access.completeSignIn(proof, "b", code),
		access.completeSignIn(proof, "b", code),
	]);
	expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);

	await storage.close();
	await open();
	await expect(access.completeSignIn(proof, "b", codes[0])).rejects.toThrow("expired");
	proof = await pendingSignIn("c");
	for (const back of [0, 30_000])
		await expect(
			access.completeSignIn(proof, "c", totp.generate({ timestamp: time - back })),
		).rejects.toThrow("unused code");
	await access.completeSignIn(proof, "c", codes[0].toLowerCase().replaceAll("-", ""));
	proof = await pendingSignIn("d");
	await expect(access.completeSignIn(proof, "d", codes[0])).rejects.toThrow("unused code");
});

test("a failed sign-in or change does not use up its recovery code", async () => {
	const enabled = await enable((await claim()).digest);
	const [code] = enabled.codes;
	const proof = await pendingSignIn("b");
	await breakSessions();
	await expect(access.completeSignIn(proof, "b", code)).rejects.toThrow();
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
	await expect(access.completeSignIn(proof, "c", codes[0])).rejects.toThrow("expired");
	access.cancelSignIn(proof, "c");
	const next = await pendingSignIn("b");
	await expect(access.completeSignIn(proof, "b", codes[0])).rejects.toThrow("expired");
	time += proofMs;
	await expect(access.completeSignIn(next, "b", codes[0])).rejects.toThrow("expired");
	const last = await pendingSignIn("b");
	access.cancelSignIn(last, "b");
	await expect(access.completeSignIn(last, "b", codes[0])).rejects.toThrow("expired");
	// None of those reached the code check, so none used up an attempt.
	expect(
		await storage.use((db) => db.all(sql`SELECT id FROM auth_attempt WHERE kind='factor'`)),
	).toEqual([]);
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
	await access.signOut("a", first.loginId);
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
	await access.completeSignIn(proof, "b", enabled.totp.generate({ timestamp: time }));
});

test("a password sign-in that overlaps turning on the authenticator is refused", async () => {
	const first = await claim();
	const { totp, digest } = await candidate("enable", first.digest);
	const verifying = Promise.withResolvers<void>();
	const enabled = Promise.withResolvers<void>();
	using verify = spyOn(Bun.password, "verify");
	verify.mockImplementation(async () => {
		verifying.resolve();
		await enabled.promise;
		return true;
	});
	const late = access.signIn("ada", password, "b").catch((error: unknown) => error);
	await verifying.promise;
	await access.security.activate(first.digest, digest, totp.generate({ timestamp: time }));
	enabled.resolve();
	expect(await late).toMatchObject({ reason: "stale-proof" });
});

test("a hundred wrong codes in a row leave only recovery on this computer", async () => {
	const { codes } = await enable((await claim()).digest);
	let proof = "";
	for (let i = 0; i < 100; i++) {
		if (i % 5 === 0) {
			time += proofMs;
			proof = await pendingSignIn("b");
		}
		await expect(access.completeSignIn(proof, "b", "wrong")).rejects.toThrow("unused code");
	}
	time += proofMs;
	proof = await pendingSignIn("b");
	await expect(access.completeSignIn(proof, "b", codes[0])).rejects.toThrow(recoverMessage);
}, 60_000);

test("recovery sets the password, turns off the authenticator and ends every session", async () => {
	const enabled = await enable((await claim()).digest);
	await storage.use((db) => db.run(sql`INSERT INTO provider_key VALUES ('one', 3, 'sealed', 5)`));
	await storage.use((db) => db.run(sql`INSERT INTO enhancer VALUES (1, 7, 'sealed')`));
	await storage.close();
	const next = "another sensible passphrase";
	const recovering = await openStorage(directory, "recovery");
	await recoverOwner(recovering, await Bun.password.hash(next));
	await recovering.close();
	await open();
	expect(await access.session(enabled.bearer)).toBeNull();
	expect(await access.resume("a", undefined)).toBeNull();
	await expect(access.signIn("ada", password, "a")).rejects.toThrow("password");
	expect((await access.signIn("ada", next, "a")).kind).toBe("session");
	const keys = () => storage.use((db) => db.all(sql`SELECT revision, sealed FROM provider_key`));
	const enhancer = () => storage.use((db) => db.get(sql`SELECT revision, sealed FROM enhancer`));
	expect(await keys()).toEqual([{ revision: 3, sealed: "sealed" }]);
	expect(await enhancer()).toEqual({ revision: 7, sealed: "sealed" });

	// A key file put back while recovery asked for the password is used, unless it is damaged.
	const file = `${directory}/studio.key`;
	const key = await Bun.file(file).bytes();
	await storage.close();
	await rm(file);
	const waiting = await openStorage(directory, "recovery");
	await writeFile(file, key.slice(1), { mode: 0o600 });
	await expect(recoverOwner(waiting, "unused")).rejects.toThrow("damaged");
	await writeFile(file, key);
	expect(await recoverOwner(waiting, await Bun.password.hash(next))).toBe(false);
	await waiting.close();
	expect(await Bun.file(file).bytes()).toEqual(key);
	await open();
	expect(await keys()).toEqual([{ revision: 3, sealed: "sealed" }]);
	expect(await enhancer()).toEqual({ revision: 7, sealed: "sealed" });

	// Without its key file, the studio also forgets what that key protected.
	await storage.close();
	await rm(file);
	const keyless = await openStorage(directory, "recovery");
	expect(await recoverOwner(keyless, await Bun.password.hash(next))).toBe(true);
	await keyless.close();
	await open();
	expect(await keys()).toEqual([{ revision: 4, sealed: null }]);
	expect(await enhancer()).toEqual({ revision: 8, sealed: null });
	expect((await access.signIn("ada", next, "a")).kind).toBe("session");
});
