import { json } from "@sveltejs/kit";
import {
	type Issued,
	isKeyPurpose,
	type KeyPurpose,
	type RefusalReason,
	replacesBinding,
} from "../../core/key-message";
import type { OwnerAccess } from "./access";
import { verifyKeySignature } from "./browser-key";
import type { Challenges } from "./challenges";
import { digestOf } from "./credentials";
import { AccessError, staleProof } from "./errors";

const noStore = { "cache-control": "no-store" };
const reply = (body: unknown, status = 200) => json(body, { status, headers: noStore });
const message = (text: string, status: number, reason?: RefusalReason) =>
	reply(reason ? { message: text, reason } : { message: text }, status);
const forbidden = () => message("Sign in again from this page.", 403, "invalid-signature");
const string = (value: unknown, max = 2048) =>
	typeof value === "string" && value.length <= max ? value : null;

class Refused extends Error {
	constructor(readonly response: Response) {
		super("refused");
	}
}

/**
 * The endpoints a browser key signs. Each spends its nonce and verifies the signature before any
 * storage or password work.
 */
export function createBrowserSessions(studio: {
	access: OwnerAccess;
	challenges: Challenges;
	origin: URL;
	installation: string;
}) {
	const { access, challenges } = studio;
	const issued = ({ bearer, sessionId, loginId }: Issued) =>
		reply({ bearer, sessionId, loginId } satisfies Issued);
	async function body(request: Request) {
		if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
			throw new Refused(new Response(null, { status: 415, headers: noStore }));
		const value = await request.json().catch(() => null);
		if (!value || typeof value !== "object" || Array.isArray(value))
			throw new Refused(message("Send a JSON object.", 400));
		return value as Record<string, unknown>;
	}
	const signs = (
		key: string,
		signature: unknown,
		purpose: KeyPurpose,
		binding: string,
		nonce: string,
	) =>
		verifyKeySignature(key, signature, {
			purpose,
			origin: studio.origin.origin,
			installation: studio.installation,
			binding,
			nonce,
		});
	/**
	 * The base key a candidate replaces, signed with the same purpose and nonce and bound to
	 * the candidate's SPKI. Absent is null; anything else that does not verify is refused.
	 */
	async function base(purpose: KeyPurpose, fields: Record<string, unknown>, key: string) {
		const replaces = fields.replaces;
		if (replaces === undefined || purpose === "resume" || purpose === "sign-out") return null;
		if (purpose === "claim" || !replaces || typeof replaces !== "object" || Array.isArray(replaces))
			return false;
		const { key: old, signature } = replaces as Record<string, unknown>;
		const spki = string(old, 256);
		if (spki === null || spki === key) return false;
		return (await signs(spki, signature, purpose, replacesBinding(key), fields.nonce as string))
			? spki
			: false;
	}
	/** Spend the nonce, then verify the key and the base it replaces, if any. */
	async function verified(
		purpose: KeyPurpose,
		fields: Record<string, unknown>,
		binding: (key: string) => string | null,
	) {
		const key = string(fields.key, 256);
		const spent = challenges.consume(purpose, fields.nonce);
		const bound = key === null ? null : binding(key);
		const replaced =
			spent &&
			key !== null &&
			bound !== null &&
			(await signs(key, fields.signature, purpose, bound, fields.nonce as string))
				? await base(purpose, fields, key)
				: false;
		if (key === null || replaced === false) throw new Refused(forbidden());
		return { key, base: replaced };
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
					error.status === 403 || error.status === 409 ? error.reason : undefined,
				);
			throw error;
		}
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
					await access.claim(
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
				const result = await access.signIn(
					string(fields.username) ?? "",
					string(fields.password, 8192) ?? "",
					key,
					base,
				);
				return result.kind === "pending" ? reply({ proof: result.proof }) : issued(result);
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
					await access.cancelSignIn(proof, key);
					return reply({ cancelled: true });
				}
				return issued(await access.completeSignIn(proof, key, string(fields.code, 64) ?? "", base));
			}),
		resume: (request: Request) =>
			run(request, async (fields) => {
				const { key } = await verified("resume", fields, (spki) => spki);
				const result = await access.resume(key, fields.previous);
				if (result) return issued(result);
				return reply(
					{
						message: "Your session ended. Sign in again.",
						location: (await access.hasOwner()) ? "/sign-in" : "/setup",
					},
					401,
				);
			}),
		signOut: (request: Request) =>
			run(request, async (fields) => {
				const loginId = string(fields.loginId, 64);
				const { key } = await verified("sign-out", fields, () => loginId);
				const outcome = await access.signOut(key, loginId ?? "");
				if (outcome === "other-key")
					return message("Another browser key holds this session.", 409, outcome);
				return outcome === "other"
					? message("This browser signed in again since.", 409)
					: reply({ signedOut: true });
			}),
	};
}
