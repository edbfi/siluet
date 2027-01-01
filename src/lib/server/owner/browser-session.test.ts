import { afterEach, expect, test } from "bun:test";
import { TOTP } from "otpauth";
import { password, type TestDoor, testDoor } from "../../../../tests/fixtures/door";
import { type KeyAlgorithm, keyAlgorithms } from "../../core/key-algorithms";
import { type KeyPurpose, keyMessage, toBase64Url } from "../../core/key-message";
import { createBrowserSessions } from "./browser-session";
import { digestOf } from "./credentials";
import { idleMs } from "./sessions";

const origin = new URL("http://127.0.0.1:3000");
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});

async function browserKey(algorithm: KeyAlgorithm = "P-256") {
	const pair = (await crypto.subtle.generateKey(keyAlgorithms[algorithm].key, false, [
		"sign",
		"verify",
	])) as CryptoKeyPair;
	const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
	return { algorithm, spki, privateKey: pair.privateKey };
}
type Key = Awaited<ReturnType<typeof browserKey>>;

async function studio() {
	const opened = await testDoor();
	cleanup.push(() => opened[Symbol.asyncDispose]());
	const { door } = opened;
	const sessions = createBrowserSessions(door);
	const access = () => {
		if (!door.access) throw new Error("The studio is not opening.");
		return door.access;
	};
	const post = (body: unknown) =>
		new Request(origin, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	const signAs = async (key: Key, purpose: KeyPurpose, binding: string, nonce: string) =>
		toBase64Url(
			new Uint8Array(
				await crypto.subtle.sign(
					keyAlgorithms[key.algorithm].sign,
					key.privateKey,
					keyMessage({
						algorithm: key.algorithm,
						purpose,
						origin: origin.origin,
						installation: door.id,
						binding,
						nonce,
					}),
				),
			),
		);
	/** `replaces` signed by `base` for the candidate `key`, or another value it is given. */
	async function call(
		purpose: KeyPurpose,
		key: Key,
		fields: Record<string, unknown> = {},
		binding = "",
		sent = key.spki,
		replaces?: (nonce: string) => Promise<unknown>,
	) {
		const { nonce } = await (await sessions.challenge(post({ purpose }))).json();
		const signature = await signAs(key, purpose, binding, nonce);
		if (replaces) fields = { ...fields, replaces: await replaces(nonce) };
		const route = {
			claim: sessions.claim,
			"sign-in": sessions.signIn,
			reopen: sessions.reopen,
			factor: sessions.factor,
			recover: sessions.recover,
			"recover-code": sessions.recoverCode,
			"recover-password": sessions.recoverPassword,
			resume: sessions.resume,
			"sign-out": sessions.signOut,
		}[purpose];
		return route(post({ algorithm: key.algorithm, ...fields, key: sent, nonce, signature }));
	}
	/** A `replaces` field signed by `base` for the candidate `key`. */
	const replacing =
		(base: Key, candidate: Key, purpose: KeyPurpose = "sign-in") =>
		async (nonce: string) => ({
			algorithm: base.algorithm,
			key: base.spki,
			signature: await signAs(base, purpose, `replaces:${candidate.spki}`, nonce),
		});
	return {
		opened,
		door,
		get access() {
			return access();
		},
		sessions,
		call,
		signAs,
		replacing,
		post,
		password,
		/** Claim the studio with this key and save its recovery key, so it is open. */
		async claim(key: Key) {
			const token = door.createClaimToken();
			const response = await call("claim", key, { token, username: "ada", password });
			await opened.saveRecoveryKey(access().present()[0]);
			return response;
		},
	};
}

test("a bad signature is refused with 403 before any storage", async () => {
	const s = await studio();
	const key = await browserKey();
	const other = await browserKey();
	const { nonce } = await (await s.sessions.challenge(s.post({ purpose: "claim" }))).json();
	const forged = await s.sessions.claim(
		s.post({
			algorithm: key.algorithm,
			key: key.spki,
			nonce,
			signature: toBase64Url(new Uint8Array(64)),
			token: s.door.createClaimToken(),
			username: "ada",
			password: s.password,
		}),
	);
	expect(forged.status).toBe(403);
	expect(s.door.hasOwner).toBe(false);
	// The nonce was spent by the failed attempt.
	const replay = await s.sessions.claim(s.post({ key: key.spki, nonce, signature: "x" }));
	expect(replay.status).toBe(403);
	// A signature by another key, or with another binding, fails the same way.
	const token = s.door.createClaimToken();
	const signedByOther = await s.call("claim", other, { token, password: s.password }, "", key.spki);
	expect(signedByOther.status).toBe(403);
	const wrongBinding = await s.call("resume", key, {}, "not the key");
	expect(wrongBinding.status).toBe(403);
	expect(s.door.hasOwner).toBe(false);
});

test("a nonce answers once and only for its purpose; issue rates answer 429", async () => {
	const s = await studio();
	const challenge = (purpose: string) => s.sessions.challenge(s.post({ purpose }));
	expect((await challenge("unknown")).status).toBe(400);
	for (let i = 0; i < 30; i++) {
		const response = await challenge("sign-out");
		expect(response.status).toBe(200);
	}
	const limited = await challenge("sign-out");
	expect(limited.status).toBe(429);
	expect(limited.headers.get("cache-control")).toBe("no-store");
	const notJson = await s.sessions.challenge(new Request(origin, { method: "POST", body: "{}" }));
	expect(notJson.status).toBe(415);
});

const algorithms = Object.keys(keyAlgorithms) as KeyAlgorithm[];
test.each(algorithms)(
	"%s: claim, resume, sign-in and sign-out",
	async (algorithm) => {
		const s = await studio();
		const key = await browserKey(algorithm);
		const gone = await s.call("resume", key, {}, key.spki);
		expect(gone.status).toBe(401);
		expect(await gone.json()).toEqual({
			message: "Your session ended. Sign in again.",
			location: "/setup",
		});
		const claimed = await s.claim(key);
		expect(claimed.status).toBe(200);
		const issued = await claimed.json();
		expect(Object.keys(issued).sort()).toEqual(["bearer", "loginId", "sessionId", "username"]);
		expect((await s.access.session(issued.bearer))?.sessionId).toBe(issued.sessionId);
		// Resume issues a new bearer for the same session and retires the previous one.
		const renewed = await s.call("resume", key, { previous: issued.bearer }, key.spki);
		const resumed = await renewed.json();
		expect(resumed.sessionId).toBe(issued.sessionId);
		expect(await s.access.session(issued.bearer)).toBeNull();
		expect((await s.access.session(resumed.bearer))?.loginId).toBe(issued.loginId);
		// Sign-out for another login is refused; for this login it ends the session.
		const other = await s.call("sign-out", key, { loginId: "another" }, "another");
		expect(other.status).toBe(409);
		const newer = await browserKey(algorithm);
		const kept = await s.call("sign-out", newer, { loginId: issued.loginId }, issued.loginId);
		expect(kept.status).toBe(409);
		expect(await kept.json()).toMatchObject({ reason: "other-key" });
		expect((await s.call("sign-in", newer, { username: "ada", password })).status).toBe(200);
		const out = await s.call("sign-out", key, { loginId: issued.loginId }, issued.loginId);
		expect(await out.json()).toEqual({ signedOut: true, locking: false });
		expect(await s.access.session(resumed.bearer)).toBeNull();
		// Signing out an ended login again succeeds.
		expect(
			(await s.call("sign-out", key, { loginId: issued.loginId }, issued.loginId)).status,
		).toBe(200);
		const after = await s.call("resume", key, {}, key.spki);
		expect(await after.json()).toEqual({
			message: "Your session ended. Sign in again.",
			location: "/sign-in",
		});
	},
	30000,
);

test("the last browser that signs out locks the studio, which says so until it ends", async () => {
	const s = await studio();
	const key = await browserKey();
	const { loginId } = await (await s.claim(key)).json();
	const out = await s.call("sign-out", key, { loginId }, loginId);
	expect(await out.json()).toEqual({ signedOut: true, locking: true });
	const again = await s.sessions.signIn(s.post({}));
	expect(again.status).toBe(403);
	const late = await s.call("sign-in", key, { username: "ada", password });
	expect(late.status).toBe(423);
	expect(await late.json()).toMatchObject({ reason: "locking" });
	await s.opened.locked;
});

test.each(algorithms)(
	"%s: after a lock a live session goes on, and one that ran out gets a new key",
	async (algorithm) => {
		const s = await studio();
		const [old, key] = [await browserKey(algorithm), await browserKey("ML-DSA-87")];
		const words = { username: "ada", password };
		const { sessionId } = await (await s.claim(old)).json();
		/** The next process, and what the locked browser asks it. */
		const restarted = async (test: TestDoor) => {
			const next = await test.restart();
			cleanup.push(() => next[Symbol.asyncDispose]());
			const sessions = createBrowserSessions(next.door);
			const ask = async (purpose: "resume" | "reopen", by: Key, fields: object, base?: Key) => {
				const { nonce } = await (await sessions.challenge(s.post({ purpose }))).json();
				return sessions[purpose](
					s.post({
						...fields,
						algorithm: by.algorithm,
						key: by.spki,
						nonce,
						signature: await s.signAs(by, purpose, purpose === "resume" ? by.spki : "", nonce),
						replaces: base && (await s.replacing(base, by, purpose)(nonce)),
					}),
				);
			};
			return { next, ask };
		};
		const { next, ask } = await restarted(s.opened);
		expect(await (await ask("resume", old, {})).json()).toMatchObject({ reason: "locked" });
		expect((await ask("reopen", key, { ...words, password: "wrong" }, old)).status).toBe(403);
		const kept = await (await ask("reopen", key, words, old)).json();
		expect(kept).toMatchObject({ sessionId, username: "ada", kept: true });
		expect(next.door.state).toBe("open");
		expect((await ask("resume", key, {})).status).toBe(401);
		// A browser that can store no new key offers none.
		expect(await (await ask("reopen", old, words)).json()).toMatchObject({ sessionId });
		expect(await (await ask("resume", old, {})).json()).toMatchObject({ sessionId });

		next.clock.now += idleMs;
		const later = await restarted(next);
		const changed = await (await later.ask("reopen", key, words, old)).json();
		expect(changed).toMatchObject({ bearer: expect.any(String) });
		expect(changed.kept).toBeFalsy();
		expect((await later.ask("resume", old, {})).status).toBe(401);
		expect(await (await later.ask("resume", key, {})).json()).toMatchObject({
			sessionId: changed.sessionId,
		});
	},
);

test("each step of a recovery is signed for its own purpose and proof", async () => {
	const s = await studio();
	const [a, key, other] = await Promise.all([browserKey(), browserKey(), browserKey()]);
	const token = s.door.createClaimToken();
	await s.call("claim", a, { token, username: "ada", password });
	const words = s.door.recovery?.words.join(" ") ?? "";
	await s.opened.saveRecoveryKey(s.access.present()[0]);
	const wrong = await s.call("recover", key, { words: "wrong" });
	expect([wrong.status, "proof" in (await wrong.json())]).toEqual([403, false]);
	const begun = await (await s.call("recover", key, { words })).json();
	expect(begun).toEqual({ proof: expect.any(String), next: "password", username: "ada" });
	const { proof } = begun;
	const fields = { proof, password: "another sensible passphrase" };
	const refused = [
		await s.call("recover-password", key, fields),
		await s.call("recover-password", other, fields, digestOf(proof)),
		await s.call("recover-code", key, { proof, code: "123456" }, digestOf(proof)),
	];
	expect(refused.map(({ status }) => status)).toEqual([403, 403, 403]);
	const weak = await s.call("recover-password", key, { ...fields, password: "x" }, digestOf(proof));
	expect(weak.status).toBe(400);
	const done = await s.call("recover-password", key, fields, digestOf(proof));
	expect(await done.json()).toMatchObject({ bearer: expect.any(String), username: "ada" });
	expect((await s.call("resume", a, {}, a.spki)).status).toBe(401);
});

test("raced claims: one claim wins; a key with a live session cannot sign in again", async () => {
	const s = await studio();
	const [a, b] = [await browserKey(), await browserKey()];
	const token = s.door.createClaimToken();
	const results = await Promise.all(
		[a, b].map((key) => s.call("claim", key, { token, username: "ada", password: s.password })),
	);
	expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
	const signIns = await Promise.all(
		[a, b].map((key) => s.call("sign-in", key, { username: "ada", password: s.password })),
	);
	// The claim's winner already has a session; the loser gets its own.
	expect(signIns.map((r) => r.status).sort()).toEqual([200, 409]);
	expect(sessionCount(s)).toBe(2);
}, 30000);

/** Turn on two-step sign-in from `key`'s session; returns its backup codes. */
async function enableFactor(s: Awaited<ReturnType<typeof studio>>, key: Key) {
	const resumed = await (await s.call("resume", key, {}, key.spki)).json();
	const session = await s.access.session(resumed.bearer);
	if (!session) throw new Error("Missing session.");
	const grant = await s.access.security.change("enable", session.digest, s.password, "");
	if (grant.kind !== "candidate") throw new Error("Missing candidate.");
	const totp = new TOTP({ secret: grant.manual });
	return (
		await s.access.security.activate(
			session.digest,
			grant.digest,
			totp.generate({ timestamp: s.opened.clock.now }),
		)
	).codes;
}
const sessionCount = (s: Awaited<ReturnType<typeof studio>>) => s.access.present().length;

test("claim, sign-in and factor refusals name their reason; other refusals carry none", async () => {
	const s = await studio();
	const [a, b] = [await browserKey(), await browserKey()];
	const refusal = async (response: Response) => {
		return { status: response.status, reason: (await response.json()).reason };
	};
	const token = s.door.createClaimToken();
	const fields = { token, username: "ada", password: s.password };
	expect(await refusal(await s.call("claim", a, fields, "", b.spki))).toEqual({
		status: 403,
		reason: "invalid-signature",
	});
	expect(await refusal(await s.call("claim", a, { ...fields, token: "wrong" }))).toEqual({
		status: 403,
		reason: "invalid-claim",
	});
	expect(await refusal(await s.call("claim", a, { ...fields, username: " " }))).toEqual({
		status: 400,
		reason: undefined,
	});
	// Claim refuses any `replaces`, after spending the nonce.
	expect(
		await refusal(await s.call("claim", a, fields, "", a.spki, s.replacing(b, a, "claim"))),
	).toEqual({ status: 403, reason: "invalid-signature" });
	expect((await s.call("claim", a, fields)).status).toBe(200);
	expect(await refusal(await s.call("sign-in", b, { username: "ada", password: "wrong" }))).toEqual(
		{ status: 403, reason: "invalid-login" },
	);
	expect(
		await refusal(await s.call("sign-in", a, { username: "ada", password: s.password })),
	).toEqual({ status: 409, reason: "session-live" });
	const codes = await enableFactor(s, a);
	const pending = await (
		await s.call("sign-in", b, { username: "ada", password: s.password })
	).json();
	const binding = digestOf(pending.proof);
	expect(
		await refusal(await s.call("factor", b, { proof: pending.proof, code: "000000" }, binding)),
	).toEqual({ status: 403, reason: "invalid-code" });
	const unknown = crypto.randomUUID();
	expect(
		await refusal(await s.call("factor", b, { proof: unknown, code: codes[0] }, digestOf(unknown))),
	).toEqual({ status: 403, reason: "stale-proof" });
}, 30000);

test("replaces is optional, and a malformed or misbound one is refused before password work", async () => {
	const s = await studio();
	const [a, other, candidate] = [await browserKey(), await browserKey(), await browserKey()];
	expect((await s.claim(a)).status).toBe(200);
	const fields = { username: "ada", password: s.password };
	const refused = [
		async () => "replaces",
		async () => null,
		async () => [],
		async () => ({ algorithm: "P-256", key: a.spki }),
		async () => ({
			algorithm: "P-256",
			key: a.spki,
			signature: toBase64Url(new Uint8Array(64)),
		}),
		async (nonce: string) => ({
			algorithm: "P-256",
			key: candidate.spki,
			signature: await s.signAs(candidate, "sign-in", `replaces:${candidate.spki}`, nonce),
		}),
		async (nonce: string) => ({
			algorithm: "P-256",
			key: a.spki,
			signature: await s.signAs(a, "sign-in", `replaces:${other.spki}`, nonce),
		}),
		async () => ({
			algorithm: "P-256",
			key: a.spki,
			signature: await s.signAs(a, "sign-in", `replaces:${candidate.spki}`, "another nonce"),
		}),
		async (nonce: string) => ({
			algorithm: "P-256",
			key: a.spki,
			signature: await s.signAs(a, "factor", `replaces:${candidate.spki}`, nonce),
		}),
	];
	for (const replaces of refused) {
		const response = await s.call("sign-in", candidate, fields, "", candidate.spki, replaces);
		expect(response.status).toBe(403);
		expect((await response.json()).reason).toBe("invalid-signature");
	}
	// The nonce is spent by a refused `replaces`.
	const { nonce } = await (await s.sessions.challenge(s.post({ purpose: "sign-in" }))).json();
	const signature = await s.signAs(candidate, "sign-in", "", nonce);
	const body = { ...fields, algorithm: "P-256", key: candidate.spki, nonce, signature };
	expect((await s.sessions.signIn(s.post({ ...body, replaces: "x" }))).status).toBe(403);
	const replay = { ...body, replaces: await s.replacing(a, candidate)(nonce) };
	expect((await s.sessions.signIn(s.post(replay))).status).toBe(403);
	expect(sessionCount(s)).toBe(1);
	// Without a base, a sign-in sends none and is accepted.
	expect((await s.call("sign-in", other, fields)).status).toBe(200);
}, 30000);

test("a browser that has learned ML-DSA replaces its key at the next sign-in", async () => {
	const s = await studio();
	const [old, key] = [await browserKey(), await browserKey("ML-DSA-87")];
	const fields = { username: "ada", password };
	expect((await s.claim(old)).status).toBe(200);
	const signedIn = await s.call("sign-in", key, fields, "", key.spki, s.replacing(old, key));
	expect(signedIn.status).toBe(200);
	expect((await s.call("resume", old, {}, old.spki)).status).toBe(401);
	expect((await s.call("resume", key, {}, key.spki)).status).toBe(200);
});

test("a key is refused under another algorithm's name, an unknown one or none, and when it is too long", async () => {
	const s = await studio();
	const keys = [await browserKey(), await browserKey("ML-DSA-87")];
	for (const key of keys) {
		const signIn = { username: "ada", password };
		if (!s.door.hasOwner) expect((await s.claim(key)).status).toBe(200);
		else expect((await s.call("sign-in", key, signIn)).status).toBe(200);
		const [other] = algorithms.filter((name) => name !== key.algorithm);
		for (const algorithm of [other, "ECDSA", "toString", undefined])
			expect((await s.call("resume", key, { algorithm }, key.spki)).status).toBe(403);
		const long = `${key.spki}AAAA`;
		expect((await s.call("resume", key, {}, long, long)).status).toBe(403);
		expect((await s.call("resume", key, {}, key.spki)).status).toBe(200);
	}
});

test("issuing a session retires the base's session, bearers and pending proofs; a pending proof retires nothing", async () => {
	const s = await studio();
	const [a, c, d, e, f] = await Promise.all(Array.from({ length: 5 }, browserKey));
	const fields = { username: "ada", password: s.password };
	const claimed = await (await s.claim(a)).json();
	const rotated = await s.call("sign-in", c, fields, "", c.spki, s.replacing(a, c));
	expect(rotated.status).toBe(200);
	expect(await s.access.session(claimed.bearer, { peek: true })).toBeNull();
	expect((await s.call("resume", a, {}, a.spki)).status).toBe(401);
	expect((await s.call("resume", c, {}, c.spki)).status).toBe(200);
	const codes = await enableFactor(s, c);
	const live = await (await s.call("resume", c, {}, c.spki)).json();
	// A pending proof for the candidate retires nothing.
	const proof = await s.call("sign-in", d, fields, "", d.spki, s.replacing(c, d));
	expect(proof.status).toBe(200);
	const pending = await proof.json();
	expect(Object.keys(pending)).toEqual(["proof"]);
	expect(await s.access.session(live.bearer, { peek: true })).not.toBeNull();
	// Factor completion with `replaces` retires the base's session and bearers.
	const done = await s.call(
		"factor",
		d,
		{ proof: pending.proof, code: codes[0] },
		digestOf(pending.proof),
		d.spki,
		s.replacing(c, d, "factor"),
	);
	expect(done.status).toBe(200);
	expect(await s.access.session(live.bearer, { peek: true })).toBeNull();
	expect((await s.call("resume", c, {}, c.spki)).status).toBe(401);
	// A base with only a pending sign-in loses that proof when the candidate's session is issued.
	const proofE = (await (await s.call("sign-in", e, fields)).json()).proof;
	const proofF = (await (await s.call("sign-in", f, fields, "", f.spki, s.replacing(e, f))).json())
		.proof;
	const finished = await s.call(
		"factor",
		f,
		{ proof: proofF, code: codes[1] },
		digestOf(proofF),
		f.spki,
		s.replacing(e, f, "factor"),
	);
	expect(finished.status).toBe(200);
	const late = await s.call("factor", e, { proof: proofE, code: codes[2] }, digestOf(proofE));
	expect((await late.json()).reason).toBe("stale-proof");
	// Cancel retires nothing.
	expect(sessionCount(s)).toBe(2);
}, 30000);

test("first commit wins: a live key cannot sign in again; the last pending proof wins", async () => {
	const s = await studio();
	const [a, b, c] = await Promise.all(Array.from({ length: 3 }, browserKey));
	const fields = { username: "ada", password: s.password };
	expect((await s.claim(a)).status).toBe(200);
	const raced = await Promise.all([s.call("sign-in", b, fields), s.call("sign-in", b, fields)]);
	expect(raced.map((r) => r.status).sort()).toEqual([200, 409]);
	expect(sessionCount(s)).toBe(2);
	const codes = await enableFactor(s, a);
	// With two-step sign-in a live key gets no proof either.
	const again = await s.call("sign-in", a, fields);
	expect(again.status).toBe(409);
	expect((await again.json()).reason).toBe("session-live");
	const first = (await (await s.call("sign-in", c, fields)).json()).proof;
	const second = (await (await s.call("sign-in", c, fields)).json()).proof;
	const stale = await s.call("factor", c, { proof: first, code: codes[0] }, digestOf(first));
	expect((await stale.json()).reason).toBe("stale-proof");
	const won = await s.call("factor", c, { proof: second, code: codes[0] }, digestOf(second));
	expect(won.status).toBe(200);
	expect((await s.call("sign-in", c, fields)).status).toBe(409);
	// Cancel sends no `replaces` and retires nothing.
	const before = sessionCount(s);
	await s.call("factor", c, { proof: second, cancel: true }, digestOf(second));
	expect(sessionCount(s)).toBe(before);
}, 30000);

test("factor binds the pending proof's digest and acts only on the key's own proof", async () => {
	const s = await studio();
	const [a, b] = [await browserKey(), await browserKey()];
	const claimed = await (await s.claim(a)).json();
	const session = await s.access.session(claimed.bearer);
	if (!session) throw new Error("Missing session.");
	const grant = await s.access.security.change("enable", session.digest, s.password, "");
	if (grant.kind !== "candidate") throw new Error();
	const totp = new TOTP({ secret: grant.manual });
	const enabled = await s.access.security.activate(
		session.digest,
		grant.digest,
		totp.generate({ timestamp: s.opened.clock.now }),
	);
	const pending = await (
		await s.call("sign-in", b, { username: "ada", password: s.password })
	).json();
	expect(Object.keys(pending)).toEqual(["proof"]);
	const binding = digestOf(pending.proof);
	// The factor signature binds the proof's digest.
	expect((await s.call("factor", b, { proof: pending.proof, code: "0" }, "")).status).toBe(403);
	// Another key cannot finish it.
	const stolen = await s.call(
		"factor",
		a,
		{ proof: pending.proof, code: enabled.codes[0] },
		binding,
	);
	expect(stolen.status).toBe(403);
	const done = await s.call("factor", b, { proof: pending.proof, code: enabled.codes[0] }, binding);
	expect(done.status).toBe(200);
	const finished = await done.json();
	expect(finished.loginId === claimed.loginId).toBe(false);
	// A key with its own live session cannot start another; a third key cancels its proof.
	const c = await browserKey();
	const again = await (
		await s.call("sign-in", c, { username: "ada", password: s.password })
	).json();
	const cancelled = await s.call(
		"factor",
		c,
		{ proof: again.proof, cancel: true },
		digestOf(again.proof),
	);
	expect(cancelled.status).toBe(200);
	expect(await cancelled.json()).toEqual({ cancelled: true });
}, 30000);

test("two tabs rotating from one base: the loser's sign-out leaves the winner's session", async () => {
	const s = await studio();
	const [base, winner, loser] = await Promise.all(Array.from({ length: 3 }, browserKey));
	const fields = { username: "ada", password: s.password };
	expect((await s.claim(base)).status).toBe(200);
	const [won, lost] = await Promise.all(
		[winner, loser].map(async (key) =>
			(await s.call("sign-in", key, fields, "", key.spki, s.replacing(base, key))).json(),
		),
	);
	expect((await s.call("resume", base, {}, base.spki)).status).toBe(401);
	// The loser's tab cannot store its key, so it signs its own login out.
	const out = await s.call("sign-out", loser, { loginId: lost.loginId }, lost.loginId);
	expect(out.status).toBe(200);
	const kept = await (await s.call("resume", winner, {}, winner.spki)).json();
	expect(kept.loginId).toBe(won.loginId);
	expect(sessionCount(s)).toBe(1);
}, 30000);
