import { randomBytes } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import type { PublicKey } from "../../core/key-algorithms";
import type { Connection, Transaction } from "../storage/storage";

export const idleMs = 7 * 86_400_000;
export const lifetimeMs = 30 * 86_400_000;

/** The digest stays on the server. The two IDs are not secret. */
export type SessionIds = { digest: string; sessionId: string; loginId: string };

const randomId = () => randomBytes(16).toString("base64url");

/** When a session ends unless it is used, and at the latest. The other half of `live`. */
export const endsAt = ({ lastActivity, createdAt }: { lastActivity: number; createdAt: number }) =>
	Math.min(lastActivity + idleMs, createdAt + lifetimeMs);
const live = (now: number) => sql`last_activity>${now - idleMs} AND created_at>${now - lifetimeMs}`;

/** The session of this browser key, by the algorithm that it was enrolled with. None for null. */
export const isOfKey = (key: PublicKey | null) =>
	sql`(algorithm=${key?.algorithm ?? null} AND public_key=${key?.spki ?? null})`;

/** A session for this browser key. A security change passes the login it continues. */
export async function insertSession(
	tx: Transaction,
	key: PublicKey,
	now: number,
	loginId = randomId(),
): Promise<SessionIds> {
	const ids = { digest: randomBytes(32).toString("hex"), sessionId: randomId(), loginId };
	await tx.run(sql`INSERT INTO session (digest, algorithm, public_key, session_id, login_id, created_at, last_activity)
		VALUES (${ids.digest}, ${key.algorithm}, ${key.spki}, ${ids.sessionId}, ${ids.loginId}, ${now}, ${now})`);
	return ids;
}

export async function deleteSessions(tx: Transaction, where: SQL) {
	const rows = await tx.all<{ digest: string }>(
		sql`DELETE FROM session WHERE ${where} RETURNING digest`,
	);
	return rows.map(({ digest }) => digest);
}
export const deleteExpired = (tx: Transaction, now: number) =>
	deleteSessions(tx, sql`NOT (${live(now)})`);

/**
 * Store the keyring's revision and end the sessions from before it, except `kept`. The keyring changes
 * first, so opening the studio also does this, for a change that was stopped in between.
 */
export async function adoptKeyring(tx: Transaction, revision: number, kept: string | null = null) {
	const changed =
		await tx.get(sql`UPDATE owner SET keyring_revision=${revision}, revision=revision+1
		WHERE keyring_revision<>${revision} RETURNING 1`);
	return changed ? deleteSessions(tx, sql`digest IS NOT ${kept}`) : [];
}

export async function liveSession(
	db: Pick<Connection, "get">,
	where: { digest: string } | { key: PublicKey } | { login: string },
	now: number,
) {
	const match =
		"digest" in where
			? sql`digest=${where.digest}`
			: "key" in where
				? isOfKey(where.key)
				: sql`login_id=${where.login}`;
	const row = await db.get<SessionIds & PublicKey & { lastActivity: number; createdAt: number }>(
		sql`SELECT digest, session_id AS sessionId, login_id AS loginId, algorithm, public_key AS spki,
			last_activity AS lastActivity, created_at AS createdAt FROM session WHERE ${match} AND ${live(now)}`,
	);
	return row ?? null;
}

export const touchSession = (db: Pick<Connection, "run">, digest: string, now: number) =>
	db.run(sql`UPDATE session SET last_activity=${now} WHERE digest=${digest}`);
