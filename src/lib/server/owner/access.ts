import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { PublicKey } from "../../core/key-algorithms";
import type { ClosedReason, Issued } from "../../core/key-message";
import type { Connection, Storage, Transaction } from "../storage/storage";
import type { Attempts } from "./attempts";
import { type Bearers, createBearers } from "./bearers";
import { digestOf, randomToken } from "./credentials";
import {
	AccessError,
	closed,
	invalidCode,
	recoverMessage,
	recoveryKeyGiven,
	sessionLive,
	staleProof,
} from "./errors";
import {
	backupDigest,
	checkStep,
	createBackupCodes,
	isLikeRecoveryKey,
	setupMaterial,
} from "./factors";
import {
	adoptKeyring,
	deleteExpired,
	deleteSessions,
	endsAt,
	insertSession,
	isOfKey,
	liveSession,
	type SessionIds,
	touchSession,
} from "./sessions";

/** How long a right password waits for its code, and an authenticator for its first one. */
export const proofMs = 5 * 60_000;
/** Requests closer together than this count as one activity. */
const activityMs = 60_000;
/** How long a browser may take to use its first bearer. Its answer can get lost on the way. */
export const arrivalMs = 2 * 60_000;
/** Wrong codes in a row before only recovery on this computer helps. */
const codeLimit = 100;

export type SecurityChange = "enable" | "replace" | "disable" | "regenerate";
/** A new session. Only what `Issued` names leaves the server. */
type NewSession = SessionIds & Issued;
type Owner = {
	username: string;
	revision: number;
	factor: string | null;
	factor_step: number;
};
/** What a proof allows: a code that signs in, or the two steps after the recovery key. */
type Allowed = "sign-in" | "recovery-code" | "new-password";
type Pending = {
	key: PublicKey;
	revision: number;
	expires: number;
	allows: Allowed;
	/** The digest of the code that led to `new-password`. */
	code?: string;
};
/**
 * Who goes on after a new password or recovery key: a session, or the browser key that recovered, unless
 * the session of its base is still live.
 */
export type Heir = { session: string } | { key: PublicKey; base: PublicKey | null };
type Candidate = {
	digest: string;
	action: "enable" | "replace";
	seed: Buffer;
	revision: number;
	expires: number;
};

const isSame = (a: PublicKey, b: PublicKey | null | undefined) =>
	a.algorithm === b?.algorithm && a.spki === b.spki;

const readOwner = (db: Pick<Connection, "get">) =>
	db.get<Owner>(sql`SELECT username, revision, factor, factor_step FROM owner`);
/** The owner, only if nothing about signing in changed since `seen` was read. */
async function sameOwner(tx: Pick<Connection, "get">, seen: { revision: number }) {
	const owner = await readOwner(tx);
	if (!owner || owner.revision !== seen.revision) throw staleProof();
	return owner;
}

/**
 * The browsers of an open studio: their sessions, and the authenticator. The door has checked the
 * password before it asks for a sign-in here.
 */
export function createOwnerAccess(
	storage: Storage,
	{
		attempts,
		checkPassword,
		inTurn,
		onChange,
		present: earlier,
		bearers = createBearers(),
		now,
		clock,
	}: {
		attempts: Attempts;
		/** Rejects if this is not the owner's password. */
		checkPassword: (username: string, password: string) => Promise<void>;
		/** Runs a change of the authenticator, never at the same time as one of the password. */
		inTurn: <T>(work: () => Promise<T>) => Promise<T>;
		/** A browser came, went or gave up. */
		onChange: () => void;
		/** What `kept` gave before `vite dev` loaded the server again. */
		present?: Iterable<[session: string, until: number]>;
		bearers?: Bearers;
		/** The wall clock, for what the database keeps and for codes. */
		now: () => number;
		/** The door's clock, for what is only in memory. */
		clock: () => number;
	},
) {
	/**
	 * Sessions whose browser gave the password since the studio was opened. Only these get a bearer.
	 * Each has the time until which it is there at most: the end of its session, or sooner while its
	 * browser has not used a bearer.
	 */
	const present = new Map(earlier);
	/** When the last of those that are gone left. */
	let leftAt = 0;
	/** Password or recovery key accepted, and more to come. In memory, by the digest of the proof. */
	const pending = new Map<string, Pending>();
	/** An authenticator being set up, by session. */
	const candidates = new Map<string, Candidate>();
	/** While a new keyring is written: the session that goes on, and the end of the wait for others. */
	let hold: { asked: string | null; over: Promise<void> } | null = null;
	/** Wait until it is known whether this session goes on. */
	const settled = async (digest: string) => {
		if (hold && hold.asked !== digest) await hold.over;
	};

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
			leave(ended);
			const issued = session && (await issue(db, session));
			if (issued || ended.length) onChange();
			return { ...(result as unknown as T), ...(issued && { issued }) };
		});
	}
	function leave(digests: string[]) {
		bearers.endSessions(digests);
		for (const digest of digests) {
			candidates.delete(digest);
			// Its time can have been over for long, if the computer slept.
			leftAt = Math.max(leftAt, Math.min(clock(), present.get(digest) ?? 0));
			present.delete(digest);
		}
	}
	/** When this session ends, by the door's clock. */
	const endOf = (session: { createdAt: number; lastActivity: number }) =>
		clock() + endsAt(session) - now();
	/** Let in the browser of this login. Using its first bearer shows that it got the answer. */
	async function issue(
		db: Pick<Connection, "get">,
		{ digest, sessionId, loginId }: SessionIds,
	): Promise<NewSession> {
		const username = (await readOwner(db))?.username ?? "";
		const row = await liveSession(db, { digest }, now());
		present.set(digest, Math.min(row ? endOf(row) : 0, clock() + arrivalMs));
		return { digest, sessionId, loginId, username, bearer: bearers.issue(digest) };
	}

	/** Counted before the code is checked, so a crash cannot hide a wrong one. */
	async function startCode(code: string) {
		if (isLikeRecoveryKey(code)) throw recoveryKeyGiven();
		const release = attempts.start("factor");
		const counted = await storage.use((db) =>
			db.get(
				sql`UPDATE owner SET factor_failures=factor_failures+1 WHERE factor_failures<${codeLimit} RETURNING 1`,
			),
		);
		if (!counted) throw new AccessError(recoverMessage, 429);
		return release;
	}

	/** Use up one authenticator step or backup code, which was given at this time. */
	async function consumeCode(tx: Transaction, owner: Owner, code: string, at = now()) {
		const seed = owner.factor && storage.secrets.open("authenticator", [], owner.factor);
		if (!seed) throw new AccessError(recoverMessage, 503);
		const step = checkStep(Buffer.from(seed, "base64"), code, at, owner.factor_step);
		if (step !== null) await tx.run(sql`UPDATE owner SET factor_step=${step}`);
		else {
			const digest = backupDigest(storage.id, code);
			const used =
				digest &&
				(await tx.get(sql`DELETE FROM backup_code WHERE digest=${digest} RETURNING digest`));
			if (!used) throw invalidCode();
		}
		await tx.run(sql`UPDATE owner SET factor_failures=0`);
	}

	/** Give `key` a new login. It ends whatever `base`, the key it replaces, still had. */
	async function signInKey(
		tx: Transaction,
		key: PublicKey,
		base: PublicKey | null,
		ended: string[],
	): Promise<SessionIds> {
		ended.push(...(await deleteSessions(tx, sql`${isOfKey(key)} OR ${isOfKey(base)}`)));
		return insertSession(tx, key, now());
	}
	function dropPending(...keys: (PublicKey | null)[]) {
		for (const [digest, entry] of pending)
			if (keys.some((key) => isSame(entry.key, key)) || entry.expires <= clock())
				pending.delete(digest);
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
		if (!initiator || !present.has(session)) throw staleProof();
		await tx.run(sql`UPDATE owner SET revision=revision+1, factor_failures=0,
			factor=${factor?.sealed ?? null}, factor_step=${factor?.step ?? -1}`);
		await tx.run(sql`DELETE FROM backup_code`);
		const codes = factor ? createBackupCodes() : [];
		for (const code of codes)
			await tx.run(sql`INSERT INTO backup_code VALUES (${backupDigest(storage.id, code)})`);
		ended.push(...(await deleteSessions(tx, sql`1`)));
		return {
			kind: "changed" as const,
			codes,
			session: await insertSession(tx, initiator, now(), initiator.loginId),
		};
	}

	function addPending(key: PublicKey, revision: number, allows: Allowed) {
		dropPending(key);
		const proof = randomToken();
		pending.set(digestOf(proof), { key, revision, allows, expires: clock() + proofMs });
		return proof;
	}
	function readPending(proof: string, key: PublicKey, allows: Allowed) {
		const entry = pending.get(digestOf(proof));
		if (!entry || !isSame(key, entry.key) || entry.allows !== allows || entry.expires <= clock())
			throw staleProof();
		return entry;
	}
	/** The owner, after the current password. */
	async function verify(password: string) {
		const owner = await storage.use(readOwner);
		if (!owner) throw staleProof();
		await checkPassword(owner.username, password);
		return owner;
	}
	/** The owner, while this session may still make the change that `seen` was read for. */
	async function current(db: Pick<Connection, "get">, seen: Owner, session: string) {
		const owner = await sameOwner(db, seen);
		if (!(await liveSession(db, { digest: session }, now())) || !present.has(session))
			throw staleProof();
		return owner;
	}
	/** Count the code for a change, if two-step sign-in is on. A change that comes too late costs none. */
	async function startChange(seen: Owner, session: string, code: string) {
		await storage.use((db) => current(db, seen, session));
		return seen.factor ? startCode(code) : null;
	}
	/** Let this session change something. It uses up a code if two-step sign-in is on. */
	async function allow(tx: Transaction, seen: Owner, session: string, code: string, at = now()) {
		const owner = await current(tx, seen, session);
		if (owner.factor) await consumeCode(tx, owner, code, at);
		return owner;
	}
	/** The authenticator setup named by `digest`, while it is live for this session. */
	function readCandidate(session: string, digest: string, owner: Owner) {
		const entry = candidates.get(session);
		return entry?.digest === digest && entry.expires > clock() && entry.revision === owner.revision
			? entry
			: null;
	}
	const describe = ({ action, digest, seed }: Candidate) => ({
		kind: "candidate" as const,
		action,
		digest,
		...setupMaterial(seed, storage.id),
	});

	return {
		username: () => storage.use(async (db) => (await readOwner(db))?.username ?? ""),
		/** Let in the browser that claimed the studio. */
		admit: (session: SessionIds) => storage.use((db) => issue(db, session)),
		/** Which sessions gave the password since the studio was opened. */
		present: () => [...present.keys()],
		/** The same, each with the time until which it is there at most. */
		kept: () => [...present],
		/** Until when somebody is there at most, or when the last one left. */
		lastThere: () => Math.max(leftAt, ...present.values()),
		/** Every browser has to give the password again. Its session goes on, so it needs no code. */
		dismiss: () => leave([...present.keys()]),
		/** Let go of browsers that never came, and of those whose session ran out. */
		sweep: () => leave([...present].flatMap(([id, until]) => (until <= clock() ? id : []))),
		/**
		 * Let every session but the heir's wait while a new keyring is written. Call what this returns once
		 * it is known whether they go on, or are shut out.
		 */
		holdOthers(heir: Heir) {
			const asked = "session" in heir ? heir.session : null;
			const { promise, resolve } = Promise.withResolvers<void>();
			hold = { asked, over: promise };
			return (goOn: boolean) => {
				hold = null;
				if (!goOn) {
					leave([...present.keys()].filter((digest) => digest !== asked));
					pending.clear();
				}
				resolve();
			};
		},
		/**
		 * Store the revision of a new keyring, and delete the sessions that it shut out. A browser that
		 * recovered keeps its session if that is still live, and otherwise gets a new one.
		 */
		async followKeyring(revision: number, heir: Heir) {
			const { issued, kept } = await commit<{ kept?: boolean }>(async (tx, ended) => {
				if ("session" in heir) {
					ended.push(...(await adoptKeyring(tx, revision, heir.session)));
					return {};
				}
				const { key, base } = heir;
				const going = base && (await liveSession(tx, { key: base }, now()));
				const live = going ?? (await liveSession(tx, { key }, now()));
				ended.push(...(await adoptKeyring(tx, revision, live?.digest)));
				if (live) await touchSession(tx, live.digest, now());
				return { kept: !!going, session: live ?? (await insertSession(tx, key, now())) };
			});
			return issued ? { ...issued, kept } : null;
		},
		/** How many browsers have given the password or recovery key, and still owe the next step. */
		waiting() {
			for (const [digest, { expires }] of pending) if (expires <= clock()) pending.delete(digest);
			return pending.size;
		},
		/**
		 * Sign in one browser key, after the password. With an authenticator, this gives a proof to finish
		 * with a code. To `reopen` is to go on with the session of `base`, if it is still live. That needs no
		 * code, since its key is the second proof.
		 */
		async signIn(key: PublicKey, base: PublicKey | null = null, { reopen = false } = {}) {
			const { issued, revision, kept } = await commit<{ revision: number; kept?: boolean }>(
				async (tx, ended) => {
					const owner = (await readOwner(tx)) as Owner;
					const { revision } = owner;
					ended.push(...(await deleteExpired(tx, now())));
					const going = reopen && base && (await liveSession(tx, { key: base }, now()));
					const live = going || (await liveSession(tx, { key }, now()));
					if (live && !reopen && present.has(live.digest)) throw sessionLive();
					if (live) {
						if (!going) ended.push(...(await deleteSessions(tx, isOfKey(base))));
						await touchSession(tx, live.digest, now());
						return { revision, kept: !!going, session: live };
					}
					if (owner.factor) return { revision };
					return { revision, kept: false, session: await signInKey(tx, key, base, ended) };
				},
			);
			dropPending(key, issued ? base : null);
			if (issued) return { kind: "session" as const, ...issued, kept };
			return { kind: "pending" as const, proof: addPending(key, revision, "sign-in") };
		},
		async completeSignIn(
			proof: string,
			key: PublicKey,
			code: string,
			base: PublicKey | null = null,
		) {
			// A proof that does not fit is refused before it can use up an attempt.
			const entry = readPending(proof, key, "sign-in");
			const release = await startCode(code);
			const { issued } = await commit(async (tx, ended) => {
				readPending(proof, key, "sign-in");
				await consumeCode(tx, await sameOwner(tx, entry), code);
				return { session: await signInKey(tx, key, base, ended) };
			});
			release();
			dropPending(key, base);
			return issued as NewSession;
		},
		cancelSignIn(proof: string, key: PublicKey) {
			const digest = digestOf(proof);
			if (isSame(key, pending.get(digest)?.key)) pending.delete(digest);
			onChange();
		},

		/** A forgotten password. The door has checked the recovery key before it asks for this. */
		recovery: {
			/** The proof for the next step: a code if two-step sign-in is on, or else the new password. */
			async start(key: PublicKey) {
				const owner = await storage.use(readOwner);
				if (!owner) throw staleProof();
				const { username, revision, factor } = owner;
				const allows = factor ? "recovery-code" : "new-password";
				return { username, needsCode: !!factor, proof: addPending(key, revision, allows) };
			},
			/**
			 * After a right code, the same proof allows a new password. A browser that lost the answer gives
			 * the same code once more, and gets the same answer.
			 */
			async giveCode(proof: string, key: PublicKey, code: string) {
				const given = digestOf(code);
				if (pending.get(digestOf(proof))?.code === given) {
					const { username } = await this.allowed(proof, key);
					return { username, needsCode: false, proof };
				}
				const entry = readPending(proof, key, "recovery-code");
				const release = await startCode(code);
				const { username } = await commit(async (tx) => {
					readPending(proof, key, "recovery-code");
					const owner = await sameOwner(tx, entry);
					await consumeCode(tx, owner, code);
					return { username: owner.username };
				});
				release();
				entry.allows = "new-password";
				entry.code = given;
				entry.expires = clock() + proofMs;
				return { username, needsCode: false, proof };
			},
			/** The owner whose password this proof may replace now. */
			async allowed(proof: string, key: PublicKey) {
				return storage.use((db) => sameOwner(db, readPending(proof, key, "new-password")));
			},
		},

		/** The session of a bearer. Unless it only peeks, the request counts as activity. */
		async session(bearer: string | null, { peek = false } = {}) {
			const digest = bearers.session(bearer);
			if (!digest) return null;
			const found = await storage.use((db) => liveSession(db, { digest }, now()));
			if (!found) {
				// It ran out. Close whatever it still has open.
				await commit(async (tx, ended) => {
					ended.push(...(await deleteExpired(tx, now())));
					ended.push(digest);
					return {};
				});
				return null;
			}
			if (!peek && now() - found.lastActivity > activityMs) {
				found.lastActivity = now();
				await storage.use((db) => touchSession(db, digest, found.lastActivity));
			}
			// It can have ended while the database was asked, or end with the password.
			await settled(digest);
			if (!present.has(digest)) return null;
			present.set(digest, endOf(found));
			return found;
		},
		async isLive(digest: string) {
			await settled(digest);
			return storage.use(async (db) => !!(await liveSession(db, { digest }, now())));
		},
		/** Aborts when the session ends. It has if its browser is not there any more. */
		ended: (digest: string) => (present.has(digest) ? bearers.ended(digest) : AbortSignal.abort()),
		/**
		 * A new bearer for this key's live session, replacing `previous`. Null when the session is over,
		 * and refused for `reason` until its browser has given the password since the studio was opened.
		 */
		async resume(
			key: PublicKey,
			previous: unknown,
			reason: ClosedReason = "locked",
		): Promise<NewSession | null> {
			if (hold) await hold.over;
			return storage.use(async (db) => {
				const found = await liveSession(db, { key }, now());
				if (!found) return null;
				const { digest, sessionId, loginId } = found;
				const username = (await readOwner(db))?.username ?? "";
				if (!present.has(digest)) throw closed(reason);
				bearers.retire(previous, digest);
				return { digest, sessionId, loginId, username, bearer: bearers.issue(digest) };
			});
		},
		/**
		 * End this key's session, unless the browser has signed in again since `loginId`. A login that
		 * another key holds goes on: "none" says that it has ended.
		 */
		async signOut(key: PublicKey, loginId: string) {
			const { outcome } = await commit(async (tx, ended) => {
				ended.push(...(await deleteExpired(tx, now())));
				const removed = await deleteSessions(tx, sql`${isOfKey(key)} AND login_id=${loginId}`);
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
					codes: await db.get<{ n: number }>(sql`SELECT count(*) AS n FROM backup_code`),
				}));
				if (!owner) throw staleProof();
				const candidate = resume ? readCandidate(session, resume, owner) : null;
				return {
					enabled: !!owner.factor,
					remaining: codes?.n ?? 0,
					candidate: candidate && describe(candidate),
				};
			},
			/** The owner, if this is the current password. */
			verify,
			/** Use up a code, if two-step sign-in is on, for a change by the owner that `verify` gave. */
			async giveCode(seen: Owner, session: string, code: string, at: number) {
				const release = await startChange(seen, session, code);
				await commit(async (tx) => {
					await allow(tx, seen, session, code, at);
					return {};
				});
				release?.();
			},
			/** Make a change, or start setting up an authenticator, after the password and a code. */
			async change(action: SecurityChange, session: string, password: string, code: string) {
				const verified = await verify(password);
				if ((action === "enable") === !!verified.factor) throw staleProof();
				return inTurn(async () => {
					const release = await startChange(verified, session, code);
					const setup = action === "enable" || action === "replace";
					const result = await commit(async (tx, ended) => {
						const owner = await allow(tx, verified, session, code);
						if (setup) return { kind: "candidate" as const };
						const used = (await readOwner(tx))?.factor_step ?? -1;
						const kept =
							action === "regenerate" && owner.factor ? { sealed: owner.factor, step: used } : null;
						return changeSecurity(tx, session, kept, ended);
					});
					release?.();
					if (result.kind === "changed")
						return { kind: result.kind, codes: result.codes, ...(result.issued as NewSession) };
					const candidate: Candidate = {
						digest: digestOf(randomToken()),
						action: action === "enable" ? "enable" : "replace",
						seed: randomBytes(20),
						revision: verified.revision,
						expires: clock() + proofMs,
					};
					candidates.set(session, candidate);
					return describe(candidate);
				});
			},
			/** Finish the setup named by `digest` with a code from the new authenticator. */
			activate: (session: string, digest: string, code: string) =>
				inTurn(async () => {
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
				}),
		},
	};
}
export type OwnerAccess = ReturnType<typeof createOwnerAccess>;
export type OwnerSession = NonNullable<Awaited<ReturnType<OwnerAccess["session"]>>>;
