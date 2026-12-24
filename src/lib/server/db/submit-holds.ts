import { sql } from "drizzle-orm";
import type { ProviderId } from "../../shared/providers/connections";
import type { Installation, InstallationTransaction, StudioDatabase } from "./installation";

// Share outstanding deadlines across handles and dev reloads. A failed close
// leaves only the installation ID, provider and time, never an open connection.
const key = Symbol.for("siluet.pending-submit-holds");
type Holds = Map<ProviderId, number>;
const host = process as typeof process & { [key]?: Map<string, Holds> };
host[key] ??= new Map();
const pending = host[key];

export function localSubmitHold(id: string, provider: ProviderId) {
	return pending.get(id)?.get(provider) ?? 0;
}

// A malformed or absent value must never mask a live deadline or rolling window.
export const storedSubmitHold = sql`CASE WHEN typeof(submit_after) IN ('integer','real')
	THEN submit_after ELSE 0 END`;

// Check after the SQL read: an edit can observe a throttle while this
// connection is busy. Its queued write cannot clear the hold during this lease.
export async function pendingSubmitHolds(tx: Pick<InstallationTransaction, "get">) {
	if (!pending.size) return;
	const row = await tx.get<{ installation_id: string }>(
		sql`SELECT installation_id FROM installation WHERE singleton=1`,
	);
	if (!row?.installation_id) throw new Error("Missing installation identity.");
	return pending.get(row.installation_id);
}

async function persist(db: StudioDatabase, id: string, provider: ProviderId) {
	const held = localSubmitHold(id, provider);
	if (!held) return;
	const committed = await db.transaction(
		async (tx) => {
			const read = () =>
				tx.get<{ submit_after: number | null }>(
					sql`SELECT submit_after FROM provider_gate WHERE provider=${provider}`,
				);
			const prior = await read();
			if (!prior) throw new Error("Missing provider gate.");
			if (
				prior.submit_after !== null &&
				prior.submit_after >= held &&
				Number.isSafeInteger(prior.submit_after)
			)
				return prior.submit_after;
			const updated = await tx.get<{ submit_after: number }>(
				sql`UPDATE provider_gate SET submit_after=MAX(COALESCE(submit_after,0),${held})
				WHERE provider=${provider} RETURNING submit_after`,
			);
			const stored = (await read())?.submit_after;
			if (
				!updated ||
				!Number.isSafeInteger(updated.submit_after) ||
				updated.submit_after < held ||
				stored == null ||
				!Number.isSafeInteger(stored) ||
				stored < held
			)
				throw new Error("Unconfirmed submit cooldown.");
			return stored;
		},
		{ behavior: "immediate" },
	);
	// A later observation may already be queued behind this commit.
	const holds = pending.get(id);
	if (holds && localSubmitHold(id, provider) <= committed) {
		holds.delete(provider);
		if (!holds.size) pending.delete(id);
	}
}

export function submitHolds(
	id: string,
	use: Installation["use"],
	startup: boolean,
): {
	record(provider: ProviderId, until: number): Promise<void>;
	close(): Promise<void>;
} {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let delay = 2000;
	let closed = !startup;
	async function flush(db: StudioDatabase) {
		for (const provider of pending.get(id)?.keys() ?? [])
			await persist(db, id, provider).catch(() => {});
	}
	function schedule() {
		if (closed) return;
		if (!pending.has(id)) {
			clearTimeout(timer);
			timer = undefined;
			delay = 2000;
			return;
		}
		if (timer) return;
		timer = setTimeout(() => {
			void use(flush).then(() => {
				timer = undefined;
				delay = Math.min(60_000, delay * 2);
				schedule();
			});
		}, delay);
		timer.unref();
	}
	schedule();
	return {
		async record(provider: ProviderId, until: number) {
			if (closed) throw new Error("Submit gate closed.");
			if (!Number.isSafeInteger(until) || until <= 0) throw new Error("Invalid submit cooldown.");
			const holds = pending.get(id) ?? new Map<ProviderId, number>();
			holds.set(provider, Math.max(until, holds.get(provider) ?? 0));
			pending.set(id, holds);
			// Queue immediately, including for edits that no longer hold the send lock.
			try {
				await use((db) => persist(db, id, provider));
			} catch {
				if (!timer) console.error("Could not save a submit cooldown. Keeping it in memory.");
			}
			schedule();
		},
		async close() {
			if (closed) return;
			closed = true;
			clearTimeout(timer);
			await use(flush);
			if (pending.has(id)) console.error("A submit cooldown could not be saved before shutdown.");
		},
	};
}
