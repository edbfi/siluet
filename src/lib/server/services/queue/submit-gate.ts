import { sql } from "drizzle-orm";
import type { ProviderId } from "../../../shared/providers/connections";
import { reserveDraftSend } from "../../db/draft-send";
import type { Installation, InstallationTransaction, StudioDatabase } from "../../db/installation";
import { type PairDispatch, validPairTime } from "../../db/pair-dispatch";
import { nextProviderStart, recordProviderStart, retryTime } from "../../db/provider-gate";
import type { Submission } from "../../providers/image-job";

// The balance read takes place outside this critical section. Serialize generation
// sends, file upload handoffs and their limiter observations, across all callers
// and credential revisions for this provider in the running studio.
const tails = new Map<string, Promise<void>>();

export async function withProviderSendLock<T>(
	installation: Installation,
	provider: ProviderId,
	work: () => Promise<T>,
) {
	const scope = installation.id + provider;
	const previous = tails.get(scope) ?? Promise.resolve();
	const operation = previous.then(work);
	const tail = operation.then(
		() => {},
		() => {},
	);
	tails.set(scope, tail);
	try {
		return await operation;
	} finally {
		if (tails.get(scope) === tail) tails.delete(scope);
	}
}

export function createSubmitGate(
	installation: Installation,
	now: () => number,
	random: () => number,
) {
	return async function send(
		provider: ProviderId,
		deadline: number,
		attempt: number,
		post: () => Promise<Submission>,
		reservation: {
			job?: string;
			offlineHandoff?:
				| { pair: PairDispatch; ready: (time: number) => boolean }
				| {
						verified: (
							db: StudioDatabase,
						) => Promise<{ receipt: Promise<Submission>; time: number } | null>;
						finish: (time: number) => number;
				  };
			allowed: (tx: InstallationTransaction, time: number) => Promise<boolean>;
			blocked: (
				tx: InstallationTransaction,
				reason: "interrupted" | "expired" | "cooldown",
				until: number | null,
			) => Promise<void>;
		},
	) {
		return withProviderSendLock(installation, provider, async () => {
			const offline = reservation.offlineHandoff;
			const pair = offline && "pair" in offline ? offline.pair : undefined;
			const decision = await installation.use(async (db) => {
				const reserved = await db.transaction(
					async (tx) => {
						const time = now();
						if (!(await reservation.allowed(tx, time))) {
							await reservation.blocked(tx, "interrupted", null);
							return { blocked: "interrupted" } as const;
						}
						if (time >= deadline) {
							await reservation.blocked(tx, "expired", null);
							return { blocked: "expired" } as const;
						}
						const until = await nextProviderStart(tx, provider, "submit", time);
						if (until > time) {
							await reservation.blocked(tx, "cooldown", until);
							return { blocked: "cooldown", until } as const;
						}
						const draft = reservation.job
							? await reserveDraftSend(tx, reservation.job, time, pair)
							: true;
						if (!draft) {
							await reservation.blocked(tx, "interrupted", null);
							return { blocked: "interrupted" } as const;
						}
						const start = await recordProviderStart(tx, provider, "submit", time);
						return { send: true, draft, start, time } as const;
					},
					{ behavior: "immediate" },
				);
				// Keep the connection through synchronous handoff, never through the reply.
				if (reserved.blocked || !offline) return reserved;
				const sendPair = (ready: (time: number) => boolean) => {
					const time = now();
					return time < deadline && ready(time) ? { time, receipt: post() } : null;
				};
				const handoff =
					"verified" in offline ? await offline.verified(db) : sendPair(offline.ready);
				if (handoff) {
					const { time, receipt } = handoff;
					// Count from the actual send, even when the reservation took most
					// of the window. Release the connection before awaiting the reply.
					if (time > reserved.time) {
						try {
							await db.run(sql`UPDATE provider_start SET started=${time}
								WHERE rowid=${reserved.start} AND provider=${provider} AND kind='submit'`);
						} catch {
							// The committed reservation still counts. Keep the provider lock
							// and settle this POST even if its timestamp could not move.
						}
					}
					return { ...reserved, receipt };
				}
				await db.transaction(
					async (tx) => {
						await tx.run(
							sql`DELETE FROM provider_start WHERE rowid=${reserved.start} AND provider=${provider} AND kind='submit'`,
						);
						if (typeof reserved.draft === "function") await reserved.draft(tx);
						await reservation.blocked(tx, "interrupted", null);
					},
					{ behavior: "immediate" },
				);
				return { blocked: "interrupted" } as const;
			});
			if (decision.blocked) return decision;
			if (!("receipt" in decision) && now() >= deadline) {
				await installation.use((db) =>
					db.transaction((tx) => reservation.blocked(tx, "expired", null), {
						behavior: "immediate",
					}),
				);
				return { blocked: "expired" } as const;
			}
			// Wait for the reply outside the database connection, still under the provider lock.
			const result = await ("receipt" in decision ? decision.receipt : post());
			const finished = offline && "verified" in offline ? offline.finish(now()) : now();
			let retryAt = 0;
			if (result.kind === "throttled") {
				const base = pair && !validPairTime(pair, finished) ? pair.latest : finished;
				retryAt = submitRetryAt(result.retryAfter, base, attempt, random);
				await installation.use((db) =>
					db.run(
						sql`UPDATE provider_gate SET submit_after=MAX(submit_after,${retryAt}) WHERE provider=${provider}`,
					),
				);
			}
			return { result, retryAt, finished } as const;
		});
	};
}

export function retryDelay(attempt: number, random: () => number) {
	return 1_000 * 2 ** (attempt - 1) + Math.floor(random() * 1_000);
}

export function submitRetryAt(
	retryAfter: string | null,
	now: number,
	attempt: number,
	random: () => number,
) {
	return Math.max(retryTime(retryAfter, now), now + retryDelay(attempt, random));
}
