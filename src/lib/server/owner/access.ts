import { randomBytes, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Issued } from "../../core/key-message";
import type { Connection, Storage, Transaction } from "../storage/storage";
import { type Bearers, createBearers } from "./bearers";
import { digestOf, hashPassword, randomToken } from "./credentials";
import { AccessError, invalidCode, recoverMessage, sessionLive, staleProof } from "./errors";
import { checkStep, createRecoveryCodes, recoveryDigest, setupMaterial } from "./factors";
import {
	deleteExpired,
	deleteSessions,
	insertSession,
	liveSession,
	type SessionIds,
	touchSession,
} from "./sessions";

export const claimMs = 15 * 60_000;
export const proofMs = 5 * 60_000;
const windowMs = 5 * 60_000;
const attempts = { claim: 5, "sign-in": 10, factor: 5 };
/** Requests closer together than this count as one activity. */
const activityMs = 60_000;
/** Wrong codes in a row before only recovery on this computer helps. */
const codeLimit = 100;

export type SecurityChange = "enable" | "replace" | "disable" | "regenerate";
/** A new session. Only what `Issued` names leaves the server. */
type NewSession = SessionIds & Issued;
type Owner = {
	username: string;
	password_hash: string;
	revision: number;
	factor: string | null;
	factor_step: number;
};
type Pending = { key: string; revision: number; expires: number };
type Candidate = {
	digest: string;
	action: "enable" | "replace";
	seed: Buffer;
	revision: number;
	expires: number;
};

const readOwner = (db: Pick<Connection, "get">) =>
	db.get<Owner>(sql`SELECT username, password_hash, revision, factor, factor_step FROM owner`);
/** The owner, only if nothing about signing in changed since `seen` was read. */
async function sameOwner(tx: Transaction, seen: { revision: number }) {
	const owner = await readOwner(tx);
	if (!owner || owner.revision !== seen.revision) throw staleProof();
	return owner;
}
const normalName = (name: string) => name.trim().normalize("NFC");

export function createOwnerAccess(
	storage: Storage,
	{ bearers = createBearers(), now = Date.now }: { bearers?: Bearers; now?: () => number } = {},
) {
	let claimToken: { digest: string; expires: number } | null = null;
	/** Password accepted, code outstanding. Held in memory, by the digest of the proof. */
	const pending = new Map<string, Pending>();
	/** An authenticator being set up, by session. */
	const candidates = new Map<string, Candidate>();

	/**
	 * Commit `work`, then end the sessions it deleted and register a bearer for the one it created,
	 * before any other work can reach storage.
	 */
	function commit<T extends object>(
		work: (tx: Transaction, ended: string[]) => Promise<T & { session?: SessionIds }>,
	): Promise<T & { issued?: NewSession }> {
		return storage.use(async (db) => {
			const ended: string[] = [];
			const { session, ...result } = await db.transaction((tx) => work(tx, ended), {
				behavior: "immediate",
			});
			bearers.endSessions(ended);
			for (const digest of ended) candidates.delete(digest);
			return {
				...(result as unknown as T),
				...(session && { issued: { ...session, bearer: bearers.issue(session.digest) } }),
			};
		});
	}

	async function reserve(kind: keyof typeof attempts) {
		const id = crypto.randomUUID();
		await storage.transaction(async (tx) => {
			await tx.run(sql`DELETE FROM auth_attempt WHERE started<=${now() - windowMs}`);
			const row = await tx.get<{ n: number; first: number }>(
				sql`SELECT count(*) AS n, min(started) AS first FROM auth_attempt WHERE kind=${kind}`,
			);
			if (row && row.n >= attempts[kind]) {
				const seconds = Math.max(1, Math.ceil((row.first + windowMs - now()) / 1000));
				throw new AccessError(`Too many attempts. Try again in ${seconds} seconds.`, 429);
			}
			if (kind === "factor") {
				// Counted before the code is checked, so a crash cannot hide a wrong one.
				const counted = await tx.get(
					sql`UPDATE owner SET factor_failures=factor_failures+1 WHERE factor_failures<${codeLimit} RETURNING 1`,
				);
				if (!counted) throw new AccessError(recoverMessage, 429);
			}
			await tx.run(sql`INSERT INTO auth_attempt VALUES (${id}, ${kind}, ${now()})`);
		});
		return id;
	}
	const release = (tx: Pick<Transaction, "run">, id: string) =>
		tx.run(sql`DELETE FROM auth_attempt WHERE id=${id}`);

	async function verifyPassword(name: string | null, password: string) {
		const attempt = await reserve("sign-in");
		const owner = await storage.use(readOwner);
		if (
			!owner ||
			Buffer.byteLength(password) > 1024 ||
			!(await Bun.password.verify(password, owner.password_hash)) ||
			(name !== null && owner.username !== normalName(name))
		)
			throw new AccessError("Check your username and password.", 403, "invalid-login");
		await storage.use((db) => release(db, attempt));
		return owner;
	}

	/** Use up one authenticator step or recovery code. */
	async function consumeCode(tx: Transaction, owner: Owner, code: string, attempt: string) {
		const seed = owner.factor && storage.secrets.open("authenticator", [], owner.factor);
		if (!seed) throw new AccessError(recoverMessage, 503);
		const step = checkStep(Buffer.from(seed, "base64"), code, now(), owner.factor_step);
		if (step !== null) await tx.run(sql`UPDATE owner SET factor_step=${step}`);
		else {
			const digest = recoveryDigest(storage.id, code);
			const used =
				digest &&
				(await tx.get(sql`DELETE FROM recovery_code WHERE digest=${digest} RETURNING digest`));
			if (!used) throw invalidCode();
		}
		await tx.run(sql`UPDATE owner SET factor_failures=0`);
		await release(tx, attempt);
	}

	/** Give `key` a new login. It ends whatever `base`, the key it replaces, still had. */
	async function signInKey(
		tx: Transaction,
		key: string,
		base: string | null,
		ended: string[],
	): Promise<SessionIds> {
		ended.push(...(await deleteSessions(tx, sql`public_key=${key} OR public_key=${base}`)));
		return insertSession(tx, key, now());
	}
	function dropPending(...keys: (string | null)[]) {
		for (const [digest, entry] of pending)
			if (keys.includes(entry.key) || entry.expires <= now()) pending.delete(digest);
	}

	/**
	 * Apply a security change: every session ends, and the one that made the change continues under a
	 * new session ID.
	 */
	async function changeSecurity(
		tx: Transaction,
		session: string,
		factor: { sealed: string; step: number } | null,
		ended: string[],
	) {
		const initiator = await liveSession(tx, { digest: session }, now());
		if (!initiator) throw staleProof();
		await tx.run(sql`UPDATE owner SET revision=revision+1, factor_failures=0,
			factor=${factor?.sealed ?? null}, factor_step=${factor?.step ?? -1}`);
		await tx.run(sql`DELETE FROM recovery_code`);
		const codes = factor ? createRecoveryCodes() : [];
		for (const code of codes)
			await tx.run(sql`INSERT INTO recovery_code VALUES (${recoveryDigest(storage.id, code)})`);
		ended.push(...(await deleteSessions(tx, sql`1`)));
		return {
			kind: "changed" as const,
			codes,
			session: await insertSession(tx, initiator.key, now(), initiator.loginId),
		};
	}

	function readPending(proof: string, key: string) {
		const entry = pending.get(digestOf(proof));
		if (!entry || entry.key !== key || entry.expires <= now()) throw staleProof();
		return entry;
	}
	/** The authenticator setup named by `digest`, while it is live for this session. */
	function readCandidate(session: string, digest: string, owner: Owner) {
		const entry = candidates.get(session);
		return entry?.digest === digest && entry.expires > now() && entry.revision === owner.revision
			? entry
			: null;
	}
	const describe = ({ action, digest, seed }: Candidate) => ({
		kind: "candidate" as const,
		action,
		digest,
		...setupMaterial(seed, storage.id),
	});

	const isClaimToken = (value: string) =>
		claimToken !== null &&
		now() < claimToken.expires &&
		timingSafeEqual(Buffer.from(digestOf(value)), Buffer.from(claimToken.digest));
	const invalidClaim = () =>
		new AccessError("Check the claim token in your terminal.", 403, "invalid-claim");

	return {
		hasOwner: () => storage.use(async (db) => !!(await db.get(sql`SELECT 1 FROM owner`))),
		username: () => storage.use(async (db) => (await readOwner(db))?.username ?? null),
		/** A new claim token, which replaces the last one. */
		createClaimToken() {
			const token = randomToken();
			claimToken = { digest: digestOf(token), expires: now() + claimMs };
			return token;
		},
		async claim(token: string, name: string, password: string, key: string): Promise<NewSession> {
			const attempt = await reserve("claim");
			if (!isClaimToken(token)) throw invalidClaim();
			await storage.use((db) => release(db, attempt));
			const username = normalName(name);
			if (!username || Array.from(username).length > 64 || /\p{Cc}/u.test(username))
				throw new AccessError("Use a username of 1–64 characters without control characters.", 400);
			const hash = await hashPassword(password);
			const { issued } = await commit(async (tx) => {
				if (!isClaimToken(token) || (await readOwner(tx))) throw invalidClaim();
				await tx.run(sql`INSERT INTO owner (singleton, username, password_hash, created_at)
					VALUES (1, ${username}, ${hash}, ${now()})`);
				return { session: await insertSession(tx, key, now()) };
			});
			claimToken = null;
			return issued as NewSession;
		},
		/** Sign in one browser key. With an authenticator, this gives a proof to finish with a code. */
		async signIn(name: string, password: string, key: string, base: string | null = null) {
			const verified = await verifyPassword(name, password);
			const { issued } = await commit(async (tx, ended) => {
				const owner = await sameOwner(tx, verified);
				ended.push(...(await deleteExpired(tx, now())));
				if (await liveSession(tx, { key }, now())) throw sessionLive();
				return owner.factor ? {} : { session: await signInKey(tx, key, base, ended) };
			});
			dropPending(key, issued ? base : null);
			if (issued) return { kind: "session" as const, ...issued };
			const proof = randomToken();
			pending.set(digestOf(proof), {
				key,
				revision: verified.revision,
				expires: now() + proofMs,
			});
			return { kind: "pending" as const, proof };
		},
		async completeSignIn(proof: string, key: string, code: string, base: string | null = null) {
			// A proof that does not fit is refused before it can use up an attempt.
			const entry = readPending(proof, key);
			const attempt = await reserve("factor");
			const { issued } = await commit(async (tx, ended) => {
				readPending(proof, key);
				await consumeCode(tx, await sameOwner(tx, entry), code, attempt);
				return { session: await signInKey(tx, key, base, ended) };
			});
			dropPending(key, base);
			return issued as NewSession;
		},
		cancelSignIn(proof: string, key: string) {
			const digest = digestOf(proof);
			if (pending.get(digest)?.key === key) pending.delete(digest);
		},

		/** The session of a bearer. Unless it only peeks, the request counts as activity. */
		async session(bearer: string | null, { peek = false } = {}) {
			const digest = bearers.session(bearer);
			if (!digest) return null;
			const found = await storage.use((db) => liveSession(db, { digest }, now()));
			if (!found) {
				// It ran out. Close whatever it still has open.
				await commit(async (tx, ended) => {
					ended.push(...(await deleteExpired(tx, now())), digest);
					return {};
				});
				return null;
			}
			if (!peek && now() - found.lastActivity > activityMs)
				await storage.use((db) => touchSession(db, digest, now()));
			return found;
		},
		isLive: (digest: string) =>
			storage.use(async (db) => !!(await liveSession(db, { digest }, now()))),
		ended: bearers.ended,
		/** A new bearer for this key's live session, replacing `previous`. */
		resume(key: string, previous: unknown): Promise<NewSession | null> {
			return storage.use(async (db) => {
				const found = await liveSession(db, { key }, now());
				if (!found) return null;
				bearers.retire(previous, found.digest);
				const { digest, sessionId, loginId } = found;
				return { digest, sessionId, loginId, bearer: bearers.issue(digest) };
			});
		},
		/**
		 * End this key's session, unless the browser has signed in again since `loginId`. A login that
		 * another key holds goes on: "none" says that it has ended.
		 */
		async signOut(key: string, loginId: string) {
			const { outcome } = await commit(async (tx, ended) => {
				ended.push(...(await deleteExpired(tx, now())));
				const removed = await deleteSessions(tx, sql`public_key=${key} AND login_id=${loginId}`);
				ended.push(...removed);
				if (removed.length) return { outcome: "ended" as const };
				if (await liveSession(tx, { login: loginId }, now()))
					return { outcome: "other-key" as const };
				return {
					outcome: (await liveSession(tx, { key }, now())) ? ("other" as const) : ("none" as const),
				};
			});
			return outcome;
		},

		security: {
			/** The authenticator's state, and the setup named by `resume` while it is still live. */
			async status(session: string, resume?: string) {
				const { owner, codes } = await storage.use(async (db) => ({
					owner: await readOwner(db),
					codes: await db.get<{ n: number }>(sql`SELECT count(*) AS n FROM recovery_code`),
				}));
				if (!owner) throw staleProof();
				const candidate = resume ? readCandidate(session, resume, owner) : null;
				return {
					enabled: !!owner.factor,
					remaining: codes?.n ?? 0,
					candidate: candidate && describe(candidate),
				};
			},
			/** Make a change, or start setting up an authenticator, after the password and a code. */
			async change(action: SecurityChange, session: string, password: string, code: string) {
				const verified = await verifyPassword(null, password);
				if ((action === "enable") === !!verified.factor) throw staleProof();
				const attempt = verified.factor ? await reserve("factor") : null;
				const setup = action === "enable" || action === "replace";
				const result = await commit(async (tx, ended) => {
					const owner = await sameOwner(tx, verified);
					if (!(await liveSession(tx, { digest: session }, now()))) throw staleProof();
					if (attempt) await consumeCode(tx, owner, code, attempt);
					if (setup) return { kind: "candidate" as const };
					const used = (await readOwner(tx))?.factor_step ?? -1;
					const kept =
						action === "regenerate" && owner.factor ? { sealed: owner.factor, step: used } : null;
					return changeSecurity(tx, session, kept, ended);
				});
				if (result.kind === "changed")
					return { kind: result.kind, codes: result.codes, ...(result.issued as NewSession) };
				const candidate: Candidate = {
					digest: digestOf(randomToken()),
					action: action === "enable" ? "enable" : "replace",
					seed: randomBytes(20),
					revision: verified.revision,
					expires: now() + proofMs,
				};
				candidates.set(session, candidate);
				return describe(candidate);
			},
			/** Finish the setup named by `digest` with a code from the new authenticator. */
			async activate(session: string, digest: string, code: string) {
				const { issued, codes } = await commit(async (tx, ended) => {
					const owner = await readOwner(tx);
					const candidate = owner && readCandidate(session, digest, owner);
					if (!candidate) throw staleProof();
					const step = checkStep(candidate.seed, code, now(), -1);
					if (step === null) throw invalidCode();
					const sealed = storage.secrets.seal(
						"authenticator",
						[],
						candidate.seed.toString("base64"),
					);
					return changeSecurity(tx, session, { sealed, step }, ended);
				});
				return { kind: "changed" as const, codes, ...(issued as NewSession) };
			},
		},
	};
}
export type OwnerAccess = ReturnType<typeof createOwnerAccess>;
export type OwnerSession = NonNullable<Awaited<ReturnType<OwnerAccess["session"]>>>;
