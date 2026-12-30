import { randomBytes } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import type { Connection, Transaction } from "../storage/storage";

export const idleMs = 7 * 86_400_000;
export const lifetimeMs = 30 * 86_400_000;

/** The digest stays on the server. The two IDs are not secret. */
export type SessionIds = { digest: string; sessionId: string; loginId: string };

const randomId = () => randomBytes(16).toString("base64url");

const live = (now: number) => sql`last_activity>${now - idleMs} AND created_at>${now - lifetimeMs}`;

/** A session for this browser key. A security change passes the login it continues. */
export async function insertSession(
	tx: Transaction,
	key: string,
	now: number,
	loginId = randomId(),
): Promise<SessionIds> {
	const ids = { digest: randomBytes(32).toString("hex"), sessionId: randomId(), loginId };
	await tx.run(sql`INSERT INTO session (digest, public_key, session_id, login_id, created_at, last_activity)
		VALUES (${ids.digest}, ${key}, ${ids.sessionId}, ${ids.loginId}, ${now}, ${now})`);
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

export async function liveSession(
	db: Pick<Connection, "get">,
	where: { digest: string } | { key: string } | { login: string },
	now: number,
) {
	const match =
		"digest" in where
			? sql`digest=${where.digest}`
			: "key" in where
				? sql`public_key=${where.key}`
				: sql`login_id=${where.login}`;
	const row = await db.get<SessionIds & { key: string; lastActivity: number }>(
		sql`SELECT digest, session_id AS sessionId, login_id AS loginId, public_key AS key,
			last_activity AS lastActivity FROM session WHERE ${match} AND ${live(now)}`,
	);
	return row ?? null;
}

export const touchSession = (db: Pick<Connection, "run">, digest: string, now: number) =>
	db.run(sql`UPDATE session SET last_activity=${now} WHERE digest=${digest}`);
