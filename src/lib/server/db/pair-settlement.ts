import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { resultExpiresAt } from "../services/jobs/result-window";
import type { Installation, InstallationTransaction } from "./installation";
import { deliveryIdentity } from "./job-delivery";
import { firstPairWork } from "./pair-completion";
import type { PairWriter } from "./pair-staging";
import { saveBackoff, saveTryLimit } from "./save-retry";

type Settlement =
	| "expired"
	| "interrupted"
	| {
			identity: ReturnType<typeof deliveryIdentity>;
			position: 1 | 2;
			token: string;
			claimedAt: number;
			rank: number;
			due: number;
			tries: number;
			terminal?: "destination" | "disk";
	  };

// A failed transfer and a crash consume the same D9 try. A deadline
// sweep only retires waiters. It never takes a live writer's charge.
async function settle(tx: InstallationTransaction, id: string, now: number, action: Settlement) {
	const work = await firstPairWork(tx, id, now, "settle");
	if (!work) return 0;
	const { job, members } = work;
	const end = resultExpiresAt(job);
	if (end === null || (end === 0 && job.expires_at !== 0)) return 0;
	const expired = now >= end;
	if (action === "expired" && !expired) return 0;
	if (typeof action !== "string" && !isDeepStrictEqual(action.identity, deliveryIdentity(job)))
		return 0;
	let count = 0;
	for (const { position, due, attempt, claimed_at, tries, rank } of members) {
		if (due === null || (action === "expired" ? attempt !== null : attempt === null)) continue;
		if (
			typeof action !== "string" &&
			(action.position !== position ||
				action.token !== attempt ||
				action.claimedAt !== claimed_at ||
				action.rank !== rank ||
				action.tries !== tries ||
				action.due !== due)
		)
			continue;
		const terminal = typeof action === "string" ? undefined : action.terminal;
		const spent = tries + Number(attempt !== null && terminal !== "disk");
		const next = terminal || expired || spent >= saveTryLimit ? null : now + saveBackoff[tries];
		if (next !== null && !Number.isSafeInteger(next)) throw Error("Invalid pair retry time");
		const held = next === null;
		const updated =
			await tx.get(sql`UPDATE gallery_pair_member SET attempt=NULL,claimed_at=NULL,tries=${spent},due=${next},
			outcome=${held ? "failed" : "pending"},hold=${held ? "failed" : null},details=${held ? JSON.stringify({ reason: terminal ?? (expired ? "expired" : "download") }) : null}
			WHERE job_id=${id} AND position=${position} AND generation=1 AND attempt IS ${attempt} AND due=${due}
			RETURNING position`);
		const charge = sql`WHERE job_id=${id} AND media_position=${position} AND position=${rank} AND attempt IS ${attempt} RETURNING position`;
		if (
			!updated ||
			!(await tx.get(
				held
					? sql`DELETE FROM gallery_staging ${charge}`
					: sql`UPDATE gallery_staging SET attempt=NULL,bytes=0 ${charge}`,
			))
		)
			throw Error("Pair attempt was not settled");
		count++;
	}
	return count;
}

export function pairSettlement(installation: Installation, enabled: (() => boolean) | undefined) {
	async function write(change: (tx: InstallationTransaction) => Promise<number>) {
		if (!enabled?.()) return 0;
		const withdrawn = new Error("Pair settlement withdrawn");
		try {
			return await installation.use((db) =>
				db.transaction(
					async (tx) => {
						const count = await change(tx);
						if (!enabled()) throw withdrawn;
						return count;
					},
					{ behavior: "immediate" },
				),
			);
		} catch (error) {
			if (error !== withdrawn) throw error;
			return 0;
		}
	}
	return {
		expirePairStaged(id: string, now: number) {
			return write((tx) => settle(tx, id, now, "expired"));
		},
		// Only after the writer and its partial-file cleanup have finished.
		async failPairStaged(
			{ job, position, token, claimedAt, generation, rank, due, tries }: PairWriter,
			now: number,
			terminal?: "destination" | "disk",
		) {
			if (generation !== 1 || !token) return false;
			const identity = deliveryIdentity(job);
			return (
				(await write((tx) =>
					settle(tx, identity.id, now, {
						identity,
						position,
						token,
						claimedAt,
						rank,
						due,
						tries,
						terminal,
					}),
				)) === 1
			);
		},
		// Startup only, after file reconciliation and before tracking or workers.
		recoverCrashedPairs(now: number) {
			return write(async (tx) => {
				const jobs = await tx.all<{ job_id: string }>(
					sql`SELECT DISTINCT job_id FROM gallery_pair_member WHERE attempt IS NOT NULL`,
				);
				let count = 0;
				for (const { job_id } of jobs) count += await settle(tx, job_id, now, "interrupted");
				return count;
			});
		},
	};
}
