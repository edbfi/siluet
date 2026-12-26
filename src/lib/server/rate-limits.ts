import { sql } from "drizzle-orm";
import type { Driver, Rate } from "../core/driver";
import type { Transaction } from "./storage/storage";

/** Each kind of request has its own limit. */
export type RateKind = keyof Driver["limits"];
type Lane = { provider: string; kind: RateKind };

/**
 * Take one start if the limit allows it now. Commit this in the same transaction that records why the
 * request is made, before sending it, so a restart still counts it.
 */
export async function takeStart(
	tx: Transaction,
	{ provider, kind }: Lane,
	rate: Rate,
	now: number,
): Promise<{ taken: true; start: number } | { taken: false; retryAt: number }> {
	const lane = sql`provider=${provider} AND kind=${kind}`;
	await tx.run(sql`DELETE FROM rate_start WHERE ${lane} AND started<=${now - rate.perMs}`);
	const row = await tx.get<{ held: number; full: number }>(sql`SELECT
		coalesce((SELECT until FROM rate_hold WHERE ${lane}), 0) AS held,
		coalesce((SELECT started+${rate.perMs} FROM rate_start WHERE ${lane}
			ORDER BY started DESC LIMIT 1 OFFSET ${rate.count - 1}), 0) AS full`);
	const retryAt = Math.max(row?.held ?? 0, row?.full ?? 0);
	if (retryAt > now) return { taken: false, retryAt };
	const start = await tx.get<{ id: number }>(
		sql`INSERT INTO rate_start VALUES (${provider}, ${kind}, ${now}) RETURNING rowid AS id`,
	);
	if (!start) throw new Error("The start was not recorded.");
	return { taken: true, start: start.id };
}

/** Give back a start whose request never left this computer. */
export const returnStart = (tx: Transaction, start: number) =>
	tx.run(sql`DELETE FROM rate_start WHERE rowid=${start}`);

/** Start nothing before `until`, as a provider asked. An earlier deadline never shortens a later one. */
export const holdStarts = (tx: Transaction, { provider, kind }: Lane, until: number) =>
	tx.run(sql`INSERT INTO rate_hold VALUES (${provider}, ${kind}, ${until})
		ON CONFLICT (provider, kind) DO UPDATE SET until=max(until, excluded.until)`);
