import { expect, spyOn, test } from "bun:test";
import { type KeyAlgorithm, keyAlgorithms } from "../core/key-algorithms";
import { type KeyPurpose, toBase64Url } from "../core/key-message";
import { verifyKeySignature } from "../server/owner/browser-key";
import { algorithmOf, type BrowserKey } from "./key-store";
import { type Credentials, createOwnerRequests, requestFailed } from "./owner-requests";

// The signed requests against a scripted studio, with no tab around them.
const origin = "http://127.0.0.1:4000";
const installation = "7d4f3f0e-2a1b-4c5d-8e9f-0a1b2c3d4e5f";
const always = () => true;

async function newKey(algorithm: KeyAlgorithm): Promise<BrowserKey> {
	const pair = (await crypto.subtle.generateKey(keyAlgorithms[algorithm].key, false, [
		"sign",
		"verify",
	])) as CryptoKeyPair;
	return {
		key: pair.privateKey,
		spki: toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))),
	};
}
// A browser that has learned ML-DSA since its last sign-in.
const [candidate, base] = await Promise.all([newKey("ML-DSA-87"), newKey("P-256")]);

type Answer = { status: number; body?: unknown } | Error;
type Body = Record<string, unknown>;
const issued = { bearer: "bearer-1", sessionId: "s1", loginId: "login-1", username: "ada" };
const session = { kind: "session", ...issued } as const;
const lost = new TypeError("Failed to fetch");

/** Answers are used in order. Without one, a challenge gives a fresh nonce. */
function studio(answers: Answer[], challenges: Answer[] = []) {
	const paths: string[] = [];
	const bodies: Body[] = [];
	let nonces = 0;
	const native = (async (path: string, init: RequestInit) => {
		paths.push(path);
		const asks = path === "/owner/challenge";
		if (!asks) bodies.push(JSON.parse(String(init.body)));
		const answer = asks
			? (challenges.shift() ?? { status: 200, body: { nonce: `nonce-${++nonces}` } })
			: (answers.shift() ?? { status: 500 });
		if (answer instanceof Error) throw answer;
		return new Response(JSON.stringify(answer.body ?? null), { status: answer.status });
	}) as unknown as typeof fetch;
	return { requests: createOwnerRequests({ installation, origin, native }), paths, bodies };
}
const signs = (
	key: BrowserKey,
	signature: unknown,
	purpose: KeyPurpose,
	binding: string,
	nonce = "",
) =>
	verifyKeySignature(key.spki, signature, {
		algorithm: algorithmOf(key),
		purpose,
		origin,
		installation,
		binding,
		nonce,
	});

test("only resume repeats a lost challenge, and only once", async () => {
	const once = studio([{ status: 200, body: issued }], [lost]);
	expect(await once.requests.resume(candidate, null)).toEqual(session);
	expect(once.paths).toEqual(["/owner/challenge", "/owner/challenge", "/owner/resume"]);
	const twice = studio([], [lost, lost]);
	expect(await twice.requests.resume(candidate, null)).toEqual({ kind: "failure" });
	expect(twice.paths).toEqual(["/owner/challenge", "/owner/challenge"]);

	const out = studio([], [lost]);
	expect(await out.requests.signOut(candidate, "login-1", { retry: true })).toBe("failed");
	expect(out.paths).toEqual(["/owner/challenge"]);
	const claim = studio([], [lost]);
	const credentials: Credentials = {
		kind: "claim",
		candidate,
		base: null,
		proof: null,
		fields: {},
	};
	expect(await claim.requests.attempt("primary", credentials, always)).toEqual({
		kind: "retry",
		message: requestFailed,
	});
	expect(claim.paths).toEqual(["/owner/challenge"]);
});

test("no request here repeats a signed one whose answer is lost", async () => {
	const { requests, paths } = studio([lost, lost, lost]);
	expect(await requests.resume(candidate, null)).toEqual({ kind: "failure" });
	expect(await requests.signOut(candidate, "login-1", { retry: true })).toBe("failed");
	const credentials: Credentials = { kind: "sign-in", candidate, base, proof: null, fields: {} };
	expect(await requests.attempt("primary", credentials, always)).toEqual({ kind: "lost" });
	expect(paths.filter((path) => path !== "/owner/challenge")).toEqual([
		"/owner/resume",
		"/owner/sign-out",
		"/owner/sign-in",
	]);
});

test("resume signs for its own key, names the retired bearer and gives a 403 one fresh challenge", async () => {
	const { requests, bodies } = studio([{ status: 403 }, { status: 200, body: issued }]);
	expect(await requests.resume(candidate, "bearer-0")).toEqual(session);
	expect(bodies.map(({ nonce, previous }) => [nonce, previous])).toEqual([
		["nonce-1", "bearer-0"],
		["nonce-2", "bearer-0"],
	]);
	for (const { algorithm, key, nonce, signature } of bodies) {
		expect([algorithm, key]).toEqual(["ML-DSA-87", candidate.spki]);
		expect(await signs(candidate, signature, "resume", candidate.spki, String(nonce))).toBe(true);
	}
	const refused = studio([{ status: 403 }, { status: 403 }, { status: 200, body: issued }]);
	expect(await refused.requests.resume(candidate, null)).toEqual({ kind: "failure" });
	expect(refused.bodies).toHaveLength(2);
	expect("previous" in refused.bodies[0]).toBe(false);
});

test("resume tells a session that ended from an answer that settles nothing", async () => {
	const resume = (answers: Answer[], challenges?: Answer[]) =>
		studio(answers, challenges).requests.resume(candidate, null);
	expect(await resume([{ status: 401, body: { location: "/setup" } }])).toEqual({
		kind: "gone",
		location: "/setup",
	});
	expect(await resume([{ status: 401 }])).toEqual({ kind: "gone", location: "/sign-in" });
	const partial = { status: 200, body: { ...issued, loginId: undefined } };
	for (const answer of [partial, { status: 429 }, { status: 503 }, { status: 500 }])
		expect(await resume([answer])).toEqual({ kind: "failure" });
	const limited = studio([], [{ status: 429 }]);
	expect(await limited.requests.resume(candidate, null)).toEqual({ kind: "failure" });
	expect(limited.paths).toEqual(["/owner/challenge"]);
});

test("sign-out names its login, and repeats a 403 once only when asked to", async () => {
	const owner = studio([{ status: 403 }, { status: 200, body: { signedOut: true } }]);
	expect(await owner.requests.signOut(candidate, "login-1", { retry: true })).toBe("signed-out");
	for (const { algorithm, key, loginId, nonce, signature } of owner.bodies) {
		expect([algorithm, key, loginId]).toEqual(["ML-DSA-87", candidate.spki, "login-1"]);
		expect(await signs(candidate, signature, "sign-out", "login-1", String(nonce))).toBe(true);
	}
	expect(owner.bodies.map(({ nonce }) => nonce)).toEqual(["nonce-1", "nonce-2"]);
	const refused = studio([{ status: 403 }, { status: 403 }, { status: 200 }]);
	expect(await refused.requests.signOut(candidate, "login-1", { retry: true })).toBe("failed");
	expect(refused.bodies).toHaveLength(2);
	const cleanup = studio([{ status: 403 }, { status: 200 }]);
	expect(await cleanup.requests.signOut(candidate, "login-1", { retry: false })).toBe("failed");
	expect(cleanup.bodies).toHaveLength(1);
	const other = studio([{ status: 409 }]);
	expect(await other.requests.signOut(candidate, "login-1", { retry: true })).toBe("other");
	const lost = studio([{ status: 409, body: { reason: "other-key" } }]);
	expect(await lost.requests.signOut(candidate, "login-1", { retry: true })).toBe("keyless");
});

test("each step of a claim or sign-in sends its own fields, signatures and base", async () => {
	const form = { username: "ada", password: "a long passphrase" };
	const signIn: Credentials = { kind: "sign-in", candidate, base, proof: null, fields: form };
	const pending: Credentials = { ...signIn, proof: "proof-1", fields: { code: "123456" } };
	const recover: Credentials = { ...signIn, kind: "recover", fields: { words: "w" } };
	const recovering: Credentials = { ...recover, proof: "proof-1", fields: { code: "123456" } };
	const renewing: Credentials = { ...recovering, fields: { password: "another one" } };
	const proofDigest = new Bun.CryptoHasher("sha256").update("proof-1").digest("hex");
	for (const [step, credentials, purpose, binding, fields, replaces] of [
		["primary", { ...signIn, kind: "claim", base: null }, "claim", "", form, false],
		["primary", signIn, "sign-in", "", form, true],
		["primary", { ...signIn, kind: "reopen" }, "reopen", "", form, true],
		["primary", { ...signIn, base: null }, "sign-in", "", form, false],
		["factor", pending, "factor", proofDigest, { proof: "proof-1", code: "123456" }, true],
		["cancel", pending, "factor", proofDigest, { proof: "proof-1", cancel: true }, false],
		["primary", recover, "recover", "", { words: "w" }, false],
		[
			"factor",
			recovering,
			"recover-code",
			proofDigest,
			{ proof: "proof-1", code: "123456" },
			false,
		],
		[
			"password",
			renewing,
			"recover-password",
			proofDigest,
			{ proof: "proof-1", password: "another one" },
			true,
		],
		["cancel", recovering, "factor", proofDigest, { proof: "proof-1", cancel: true }, false],
	] as const) {
		const { requests, paths, bodies } = studio([{ status: 200, body: issued }]);
		expect(await requests.attempt(step, credentials, always)).toEqual(session);
		expect(paths).toEqual(["/owner/challenge", `/owner/${purpose}`]);
		const { algorithm, key, nonce, signature, replaces: old, ...rest } = bodies[0];
		expect([algorithm, key, nonce, rest]).toEqual(["ML-DSA-87", candidate.spki, "nonce-1", fields]);
		expect(await signs(candidate, signature, purpose, binding, "nonce-1")).toBe(true);
		if (!replaces) expect(old).toBeUndefined();
		else {
			const { signature, ...replaced } = old as Body;
			expect(replaced).toEqual({ algorithm: "P-256", key: base.spki });
			const named = `replaces:${candidate.spki}`;
			expect(await signs(base, signature, purpose, named, "nonce-1")).toBe(true);
		}
	}
});

test("a tab that left while the step was signed sends no credentials", async () => {
	const { requests, paths } = studio([{ status: 200, body: issued }]);
	const credentials: Credentials = { kind: "sign-in", candidate, base, proof: null, fields: {} };
	let left = false;
	const sign = crypto.subtle.sign.bind(crypto.subtle);
	using _signing = spyOn(crypto.subtle, "sign").mockImplementation((...args) => {
		left = true;
		return sign(...args);
	});
	expect(await requests.attempt("primary", credentials, () => !left)).toEqual({ kind: "lost" });
	expect(paths).toEqual(["/owner/challenge"]);
});

test("a step's answer says what the form does next", async () => {
	const credentials: Credentials = { kind: "sign-in", candidate, base, proof: null, fields: {} };
	const message = "Said by the studio.";
	const step = (answers: Answer[], challenges?: Answer[]) =>
		studio(answers, challenges).requests.attempt("primary", credentials, always);
	expect(await step([{ status: 200, body: { proof: "proof-1" } }])).toEqual({
		kind: "proof",
		proof: "proof-1",
	});
	expect(await step([{ status: 200, body: { cancelled: true } }])).toEqual({ kind: "cancelled" });
	for (const status of [403, 409])
		expect(await step([{ status, body: { message, reason: "invalid-code" } }])).toEqual({
			kind: "refused",
			reason: "invalid-code",
			message,
		});
	expect(await step([{ status: 403 }])).toEqual({ kind: "refused", message: requestFailed });
	for (const answer of [{ status: 200, body: {} }, { status: 500 }])
		expect(await step([answer])).toEqual({ kind: "lost" });
	// The studio's own words pass, whether it refused the step or only its challenge.
	for (const [status, kind] of [
		[400, "invalid"],
		[429, "retry"],
		[503, "retry"],
	] as const) {
		const answer = { status, body: { message } };
		expect(await step([answer])).toEqual({ kind, message });
		expect(await step([], [answer])).toEqual({ kind, message });
	}
	// Without a challenge nothing was submitted, so a refusal there refuses no credentials.
	expect(await step([], [{ status: 403, body: { message } }])).toEqual({
		kind: "retry",
		message: requestFailed,
	});
});
