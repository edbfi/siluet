import {
	type ClosedReason,
	type Issued,
	type KeyPurpose,
	type RecoveryNext,
	type RefusalReason,
	replacesBinding,
} from "../core/key-message";
import { algorithmOf, type BrowserKey, signWith } from "./key-store";

export type Resumed =
	| ({ kind: "session" } & Issued)
	| { kind: "gone"; location: string }
	/** The studio did nothing, since it is not open for this browser now. */
	| { kind: "closed"; reason: ClosedReason }
	| { kind: "failure" };
export type Answer =
	| ({ kind: "session" } & Issued)
	/** A code comes next, unless a recovery is at its new password. */
	| { kind: "proof"; proof: string; next?: RecoveryNext["next"]; username?: string }
	| { kind: "cancelled" }
	| { kind: "refused"; reason?: RefusalReason; message: string }
	| { kind: "retry"; message: string }
	| { kind: "invalid"; message: string }
	| { kind: "lost" };
/**
 * What a claim or sign-in sends: the candidate key, the base it replaces and the form's fields. To
 * `reopen` is to give the password while the studio is locked, where the session of the base goes on if
 * it is still live. To `recover` is to give the recovery key instead, and then a new password.
 */
export type Credentials = {
	kind: "claim" | "sign-in" | "reopen" | "recover";
	candidate: BrowserKey;
	base: BrowserKey | null;
	proof: string | null;
	fields: Record<string, string> | null;
};

export type Step = "primary" | "factor" | "password";

export const requestFailed = "The studio could not complete the request. Retry.";

const hex = async (text: string) =>
	Array.from(
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
		(byte) => byte.toString(16).padStart(2, "0"),
	).join("");

/** A key as a request names it. */
const named = (key: BrowserKey) => ({ algorithm: algorithmOf(key), key: key.spki });

const readBody = (response: Response) => response.json().catch(() => null);

function sessionIn(body: Partial<Issued> | null): ({ kind: "session" } & Issued) | null {
	const { bearer, sessionId, loginId, username, kept } = body ?? {};
	return typeof bearer === "string" && typeof sessionId === "string" && typeof loginId === "string"
		? {
				kind: "session",
				bearer,
				sessionId,
				loginId,
				username: username ?? "",
				...(kept && { kept }),
			}
		: null;
}

async function answerOf(response: Response | null): Promise<Answer> {
	if (!response) return { kind: "lost" };
	const body = await readBody(response);
	const message = typeof body?.message === "string" ? body.message : requestFailed;
	if (response.ok) {
		const session = sessionIn(body);
		if (session) return session;
		if (typeof body?.proof === "string")
			return { kind: "proof", proof: body.proof, next: body.next, username: body.username };
		if (body?.cancelled === true) return { kind: "cancelled" };
		return { kind: "lost" };
	}
	if (response.status === 403 || response.status === 409)
		return {
			kind: "refused",
			reason: typeof body?.reason === "string" ? (body.reason as RefusalReason) : undefined,
			message,
		};
	if ([423, 429, 503].includes(response.status)) return { kind: "retry", message };
	if (response.status === 400) return { kind: "invalid", message };
	return { kind: "lost" };
}

/** Why the studio does not answer now, if that is what it said. */
export async function closedReason(response: Response): Promise<ClosedReason | null> {
	if (response.status !== 423) return null;
	return (await readBody(response.clone()))?.reason ?? "locked";
}

/** The requests a browser key signs. Each spends a fresh challenge and keeps nothing afterwards. */
export function createOwnerRequests({
	installation,
	origin,
	native,
}: {
	installation: string | null;
	origin: string;
	native: typeof fetch;
}) {
	const post = (path: string, body: unknown) =>
		native(path, {
			method: "POST",
			credentials: "omit",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	const ask = (purpose: KeyPurpose) => post("/owner/challenge", { purpose });
	/** The nonce of an accepted challenge, and signatures over it. */
	async function signer(purpose: KeyPurpose, challenge: Response) {
		if (!installation) throw new TypeError("Siluet could not identify this installation.");
		const { nonce } = await challenge.json();
		return {
			nonce,
			sign: (key: BrowserKey, binding: string) =>
				signWith(key, { purpose, origin, installation, binding, nonce }),
		};
	}

	/**
	 * Ask for the key's live session, naming the bearer it retires. A 403 gets one fresh challenge.
	 */
	async function resume(key: BrowserKey, previous: string | null): Promise<Resumed> {
		try {
			for (let tries = 0; tries < 2; tries++) {
				const challenge = await ask("resume").catch((error: unknown) => {
					// A reset after restart can lose the unsigned nonce request before this tab signs.
					if (error instanceof TypeError) return ask("resume");
					throw error;
				});
				let response = challenge;
				if (challenge.ok) {
					const { nonce, sign } = await signer("resume", challenge);
					response = await post("/owner/resume", {
						...named(key),
						nonce,
						signature: await sign(key, key.spki),
						previous: previous ?? undefined,
					});
				}
				const reason = await closedReason(response);
				if (reason) return { kind: "closed", reason };
				const body = await readBody(response);
				if (response.status === 403) continue;
				const session = response.ok ? sessionIn(body) : null;
				if (session) return session;
				if (challenge.ok && response.status === 401)
					return {
						kind: "gone",
						location: typeof body?.location === "string" ? body.location : "/sign-in",
					};
				break;
			}
		} catch {}
		return { kind: "failure" };
	}

	/**
	 * End the key's session of this login. "locking" is a sign-out too, of the last browser.
	 * "keyless" is a login that another key holds. `retry` gives
	 * a 403 one fresh challenge.
	 */
	async function signOut(
		key: BrowserKey,
		loginId: string,
		{ retry }: { retry: boolean },
	): Promise<"signed-out" | "locking" | "other" | "keyless" | "failed"> {
		try {
			const challenge = await ask("sign-out");
			if (!challenge.ok) return "failed";
			const { nonce, sign } = await signer("sign-out", challenge);
			const signature = await sign(key, loginId);
			const response = await post("/owner/sign-out", {
				loginId,
				...named(key),
				nonce,
				signature,
			});
			if (response.status === 403 && retry) return signOut(key, loginId, { retry: false });
			if (response.ok) return (await readBody(response))?.locking ? "locking" : "signed-out";
			if (response.status !== 409) return "failed";
			const reason: RefusalReason | undefined = (await readBody(response))?.reason;
			return reason === "other-key" ? "keyless" : "other";
		} catch {
			return "failed";
		}
	}

	/** One step of a claim or sign-in. */
	async function attempt(
		step: Step | "cancel",
		{ kind, candidate, base, proof, fields }: Credentials,
		alive: () => boolean,
	): Promise<Answer> {
		const purpose =
			step === "primary"
				? kind
				: step === "password"
					? "recover-password"
					: kind === "recover" && step === "factor"
						? "recover-code"
						: "factor";
		const challenge = await ask(purpose).catch(() => null);
		if (!challenge?.ok) {
			const answer = await answerOf(challenge);
			return answer.kind === "lost" || answer.kind === "refused"
				? { kind: "retry", message: requestFailed }
				: answer;
		}
		const { nonce, sign } = await signer(purpose, challenge);
		const body: Record<string, unknown> =
			step === "cancel"
				? { proof, cancel: true }
				: step === "primary"
					? { ...fields }
					: { proof, ...fields };
		Object.assign(body, named(candidate));
		body.nonce = nonce;
		body.signature = await sign(candidate, step === "primary" ? "" : await hex(proof ?? ""));
		// Cancel retires nothing, so it names no base.
		if (base && step !== "cancel" && (kind !== "recover" || step === "password"))
			body.replaces = {
				...named(base),
				signature: await sign(base, replacesBinding(candidate.spki)),
			};
		// A `pagehide` since the step began: its credentials go nowhere.
		if (!alive()) return { kind: "lost" };
		return answerOf(await post(`/owner/${purpose}`, body).catch(() => null));
	}

	return { resume, signOut, attempt };
}
export type OwnerRequests = ReturnType<typeof createOwnerRequests>;
