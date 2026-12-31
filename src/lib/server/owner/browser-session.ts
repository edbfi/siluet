import { json } from "@sveltejs/kit";
import { isKeyAlgorithm, type PublicKey } from "../../core/key-algorithms";
import {
	type Issued,
	isKeyPurpose,
	type KeyPurpose,
	type RecoveryNext,
	type RefusalReason,
	replacesBinding,
} from "../../core/key-message";
import type { Door } from "../door";
import { DirectoryError } from "../storage/private-directory";
import { verifyKeySignature } from "./browser-key";
import { createChallenges } from "./challenges";
import { digestOf } from "./credentials";
import { AccessError, staleProof } from "./errors";

const noStore = { "cache-control": "no-store" };
const reply = (body: unknown, status = 200) => json(body, { status, headers: noStore });
const message = (text: string, status: number, reason?: RefusalReason) =>
	reply(reason ? { message: text, reason } : { message: text }, status);
const forbidden = () => message("Sign in again from this page.", 403, "invalid-signature");
const string = (value: unknown, max = 2048) =>
	typeof value === "string" && value.length <= max ? value : null;

/** A key and the algorithm it names. Only `verifyKeySignature` tells whether it is one. */
const namedKey = ({ algorithm, key }: Record<string, unknown>): PublicKey | null =>
	isKeyAlgorithm(algorithm) && typeof key === "string" ? { algorithm, spki: key } : null;

class Refused extends Error {
	constructor(readonly response: Response) {
		super("refused");
	}
}

/**
 * The endpoints a browser key signs. Each spends its nonce and verifies the signature before any
 * storage or password work.
 */
export function createBrowserSessions(door: Door, challenges = createChallenges()) {
	const issued = ({ bearer, sessionId, loginId, username, kept }: Issued) =>
		reply({ bearer, sessionId, loginId, username, kept } satisfies Issued);
	const next = ({ proof, username, needsCode }: Awaited<ReturnType<Door["recover"]>>) =>
		reply({ proof, username, next: needsCode ? "code" : "password" } satisfies RecoveryNext);
	async function body(request: Request) {
		if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
			throw new Refused(new Response(null, { status: 415, headers: noStore }));
		const value = await request.json().catch(() => null);
		if (!value || typeof value !== "object" || Array.isArray(value))
			throw new Refused(message("Send a JSON object.", 400));
		return value as Record<string, unknown>;
	}
	const signs = (
		{ algorithm, spki }: PublicKey,
		signature: unknown,
		purpose: KeyPurpose,
		binding: string,
		nonce: string,
	) =>
		verifyKeySignature(spki, signature, {
			algorithm,
			purpose,
			origin: door.origin.origin,
			installation: door.id,
			binding,
			nonce,
		});
	/**
	 * The base key a candidate replaces, signed with the same purpose and nonce and bound to
	 * the candidate's SPKI. Absent is null; anything else that does not verify is refused.
	 */
	async function base(purpose: KeyPurpose, fields: Record<string, unknown>, key: PublicKey) {
		const replaces = fields.replaces;
		if (replaces === undefined || purpose === "resume" || purpose === "sign-out") return null;
		if (
			!["sign-in", "reopen", "factor", "recover-password"].includes(purpose) ||
			!replaces ||
			typeof replaces !== "object" ||
			Array.isArray(replaces)
		)
			return false;
		const { signature, ...named } = replaces as Record<string, unknown>;
		const old = namedKey(named);
		if (!old || old.spki === key.spki) return false;
		return (await signs(old, signature, purpose, replacesBinding(key.spki), fields.nonce as string))
			? old
			: false;
	}
	/** Spend the nonce, then verify the key and the base it replaces, if any. */
	async function verified(
		purpose: KeyPurpose,
		fields: Record<string, unknown>,
		binding: (key: string) => string | null,
	) {
		const named = namedKey(fields);
		const spent = challenges.consume(purpose, fields.nonce);
		const bound = named && binding(named.spki);
		const replaced =
			spent &&
			named &&
			bound !== null &&
			(await signs(named, fields.signature, purpose, bound, fields.nonce as string))
				? await base(purpose, fields, named)
				: false;
		if (!named || replaced === false) throw new Refused(forbidden());
		return { key: named, base: replaced };
	}
	async function run(
		request: Request,
		work: (fields: Record<string, unknown>) => Promise<Response>,
	) {
		try {
			return await work(await body(request));
		} catch (error) {
			if (error instanceof Refused) return error.response;
			if (error instanceof AccessError)
				return message(
					error.message,
					error.status,
					error.status === 429 ? undefined : error.reason,
				);
			// The password was right, so its owner may know what is wrong with the directory.
			if (error instanceof DirectoryError) return message(error.message, 503);
			throw error;
		}
	}
	async function signedIn(
		fields: Record<string, unknown>,
		key: PublicKey,
		how: { base: PublicKey | null; reopen?: boolean },
	) {
		const { username, password } = fields;
		const result = await door.signIn(
			string(username) ?? "",
			string(password, 8192) ?? "",
			key,
			how,
		);
		return result.kind === "pending" ? reply({ proof: result.proof }) : issued(result);
	}
	return {
		challenge: (request: Request) =>
			run(request, async ({ purpose }) => {
				if (!isKeyPurpose(purpose)) return message("Unknown purpose.", 400);
				const nonce = challenges.issue(purpose);
				return nonce ? reply({ nonce }) : message("Too many attempts. Try again in a minute.", 429);
			}),
		claim: (request: Request) =>
			run(request, async (fields) => {
				const { key } = await verified("claim", fields, () => "");
				return issued(
					await door.claim(
						string(fields.token, 256) ?? "",
						string(fields.username) ?? "",
						string(fields.password, 8192) ?? "",
						key,
					),
				);
			}),
		signIn: (request: Request) =>
			run(request, async (fields) => {
				const { key, base } = await verified("sign-in", fields, () => "");
				return signedIn(fields, key, { base });
			}),
		reopen: (request: Request) =>
			run(request, async (fields) => {
				const { key, base } = await verified("reopen", fields, () => "");
				// Without a base, the browser could store no new key, and goes on with its own.
				return signedIn(fields, key, { base, reopen: true });
			}),
		factor: (request: Request) =>
			run(request, async (fields) => {
				const proof = string(fields.proof, 64);
				// Without a proof there is nothing to finish: spend the nonce and restart.
				if (!proof) {
					challenges.consume("factor", fields.nonce);
					throw staleProof();
				}
				const { key, base } = await verified("factor", fields, () => digestOf(proof));
				// Cancel sends no `replaces` and retires nothing.
				if (fields.cancel === true) {
					door.cancelSignIn(proof, key);
					return reply({ cancelled: true });
				}
				return issued(await door.completeSignIn(proof, key, string(fields.code) ?? "", base));
			}),
		recover: (request: Request) =>
			run(request, async (fields) => {
				const { key } = await verified("recover", fields, () => "");
				return next(await door.recover(string(fields.words) ?? "", key));
			}),
		recoverCode: (request: Request) =>
			run(request, async (fields) => {
				const proof = string(fields.proof, 64) ?? "";
				const { key } = await verified("recover-code", fields, () => digestOf(proof));
				return next(await door.giveRecoveryCode(proof, key, string(fields.code) ?? ""));
			}),
		recoverPassword: (request: Request) =>
			run(request, async (fields) => {
				const proof = string(fields.proof, 64) ?? "";
				const { key, base } = await verified("recover-password", fields, () => digestOf(proof));
				return issued(
					await door.finishRecovery(proof, key, string(fields.password, 8192) ?? "", base),
				);
			}),
		resume: (request: Request) =>
			run(request, async (fields) => {
				const { key } = await verified("resume", fields, (spki) => spki);
				const result = await door.resume(key, fields.previous);
				if (result) return issued(result);
				return reply(
					{
						message: "Your session ended. Sign in again.",
						location: door.hasOwner ? "/sign-in" : "/setup",
					},
					401,
				);
			}),
		signOut: (request: Request) =>
			run(request, async (fields) => {
				const loginId = string(fields.loginId, 64);
				const { key } = await verified("sign-out", fields, () => loginId);
				const { outcome, locking } = await door.signOut(key, loginId ?? "");
				if (outcome === "other-key")
					return message("Another browser key holds this session.", 409, outcome);
				return outcome === "other"
					? message("This browser signed in again since.", 409)
					: reply({ signedOut: true, locking });
			}),
	};
}
export type BrowserSessions = ReturnType<typeof createBrowserSessions>;
