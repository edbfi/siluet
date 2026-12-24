import { sql } from "drizzle-orm";
import { isSharedOriginal } from "../services/queue/review-signature";
import type { Installation, InstallationTransaction, StudioDatabase } from "./installation";
import { firstPairWork, seedanceCompletionWork } from "./pair-completion";
import { publication } from "./pair-delivery";
import {
	type Charge,
	completedRemoval,
	issueRemoval,
	pendingReceipt,
	pendingRemoval,
	type RemovalProfile,
} from "./pair-removal-receipt";
import { type PairFile, pairFile } from "./pair-verification";
import { pairRemovalPresent } from "./set-retry";

const pendingIds = sql`SELECT id FROM image_job WHERE save_hold='removed' AND ${pairRemovalPresent}`;

export function pairRemoval(
	installation: Installation,
	enabled: () => boolean,
	profile: RemovalProfile = "happywan",
) {
	const seedance = profile === "seedance";
	const write = <T>(fn: (tx: InstallationTransaction) => Promise<T>) =>
		installation.use((db) => db.transaction(fn, { behavior: "immediate" }));
	return {
		pending: () =>
			installation.use(async (db) => {
				const rows = await db.all<{ id: string }>(pendingIds);
				if (!seedance) return rows;
				const authenticated = [];
				for (const row of rows) {
					if (!enabled()) return [];
					if (await pendingReceipt(db, row.id, profile)) authenticated.push(row);
				}
				return enabled() ? authenticated : [];
			}),
		hasPending: () =>
			installation.use(async (db) => {
				if (!enabled()) return false;
				for (const { id } of await db.all<{ id: string }>(pendingIds)) {
					if (!enabled()) return false;
					if (await pendingReceipt(db, id, profile)) return enabled();
				}
				return false;
			}),
		...removalWrites(enabled, profile, write),
	};
}

type Write = <T>(fn: (tx: InstallationTransaction) => Promise<T>) => Promise<T>;
type Proposal = { raw: string; previous: string | null };
// Proposed values identify the writes to reconcile. Neither proves a commit.
type ServiceAttempt = { proposed?: Proposal; expected?: string; confirmation?: string };

function removalWrites(
	enabled: () => boolean,
	profile: RemovalProfile,
	write: Write,
	service?: ServiceAttempt,
) {
	const seedance = profile === "seedance";
	const read = seedance ? seedanceCompletionWork : firstPairWork;
	function check(value: unknown) {
		if (!value || !enabled()) throw Error("Pair removal did not commit");
	}
	return {
		fence(
			id: string,
			position: number,
			revision: string,
			mode: "remove-both" | "retry",
			revoke: () => void,
			galleryFile?: (file: PairFile) => Promise<boolean>,
		) {
			return write(async (tx) => {
				if (
					!enabled() ||
					typeof id !== "string" ||
					!isSharedOriginal(id) ||
					(position !== 1 && position !== 2) ||
					typeof revision !== "string" ||
					!/^[a-f0-9]{32}$/.test(revision)
				)
					return;
				if (mode === "retry") {
					if (galleryFile) return;
					const intent = await pendingRemoval(tx, id, profile);
					if (
						intent?.files.some(
							(f) =>
								f.role === "primary" &&
								f.position === position &&
								f.available === 1 &&
								f.revision === revision,
						) &&
						enabled()
					)
						return intent;
					return;
				}
				if (mode !== "remove-both") return;
				const work = await read(tx, id, Number.MAX_SAFE_INTEGER, "settle");
				if (!work) return;
				const { members, job } = work;
				if (
					!members.some(
						(m) => m.position === position && m.available === 1 && m.original === revision,
					)
				)
					return;
				let selected: PairFile | undefined;
				for (const m of members) {
					if (m.outcome === "saved") {
						const row = pairFile(work, m);
						if (!row || !publication(row, seedance)) return;
						if (m.position === position) selected = row;
					}
				}
				// Jobs can remove an unchecked original. Gallery requires a verified selection.
				if (galleryFile && !selected) return;
				const issued = await issueRemoval(tx, job, members, profile);
				if (!issued || !enabled()) return;
				const { intent, raw } = issued;
				if (service && intent.charges.some((charge) => charge.kind === "transfer")) return;
				check(
					await tx.get(
						sql`UPDATE image_job SET save_hold='removed',read_token=NULL,save_outcome=${raw} WHERE id=${id} AND save_hold IS NULL AND save_outcome IS ${job.save_outcome} RETURNING id`,
					),
				);
				for (const [index, m] of intent.members.entries()) {
					check(
						await tx.get(sql`UPDATE gallery_pair_member SET attempt=NULL,claimed_at=NULL,due=NULL,details=${m.details},revision=NULL,width=NULL,height=NULL,duration_ms=NULL,saved_at=NULL
 WHERE job_id=${id} AND position=${m.position} AND details IS ${members[index].details} RETURNING position`),
					);
				}
				for (const file of intent.files) {
					if (file.role === "displaced") continue;
					check(
						await tx.get(
							sql`INSERT INTO gallery_original_removal(job_id,revision) VALUES(${id},${file.revision}) RETURNING revision`,
						),
					);
					check(
						await tx.get(
							sql`DELETE FROM gallery_original WHERE job_id=${id} AND revision=${file.revision} RETURNING revision`,
						),
					);
				}
				for (const m of members)
					if (m.rank && m.bytes === 0)
						check(
							await tx.get(
								sql`DELETE FROM gallery_staging WHERE job_id=${id} AND media_position=${m.position} AND position=${m.rank} AND attempt IS NULL AND bytes=0 RETURNING position`,
							),
						);
				check((await pendingReceipt(tx, id, profile))?.raw === raw);
				if (galleryFile && selected) check(await galleryFile(selected));
				if (service) service.proposed = { raw, previous: job.save_outcome };
				revoke();
				check(true);
				return intent;
			});
		},
		finish(
			id: string,
			stopped: (charge: Charge) => boolean,
			unlinkAndSync: (files: { position: 1 | 2; revision: string }[]) => Promise<void>,
		) {
			return write(async (tx) => {
				const pending = await pendingReceipt(tx, id, profile);
				if (!pending || !enabled() || (service && pending.raw !== service.expected))
					return "quarantined" as const;
				const { intent, raw, confirm } = pending;
				if (intent.charges.some((c) => c.kind === "transfer" && !stopped(c)))
					return "waiting" as const;
				check(true);
				await unlinkAndSync(intent.files);
				check(true);
				for (const { revision } of intent.files)
					check(
						await tx.get(
							sql`DELETE FROM gallery_original_removal WHERE job_id=${id} AND revision=${revision} RETURNING revision`,
						),
					);
				for (const { position, rank, token } of intent.charges)
					check(
						await tx.get(
							sql`DELETE FROM gallery_staging WHERE job_id=${id} AND media_position=${position} AND position=${rank} AND attempt=${token} RETURNING position`,
						),
					);
				const proof = confirm();
				if (service) service.confirmation = proof;
				check(
					await tx.get(
						sql`UPDATE image_job SET save_outcome=${proof} WHERE id=${id} AND save_hold='removed' AND save_outcome=${raw} RETURNING id`,
					),
				);
				check((await completedRemoval(tx, id, profile)) === proof);
				return "complete" as const;
			});
		},
	};
}

// A later simulated removal can issue identical bytes. Resolve a lost commit reply
// in a new transaction before another caller can use this connection.
async function reconcileFence(db: StudioDatabase, id: string, proposal: Proposal) {
	return db.transaction(async (tx) => {
		const row = await tx.get<{ save_hold: string | null; save_outcome: string | null }>(
			sql`SELECT save_hold,save_outcome FROM image_job WHERE id=${id}`,
		);
		if (row?.save_hold === null && row.save_outcome === proposal.previous)
			return "refused" as const;
		if (row?.save_hold === "removed" && row.save_outcome === proposal.raw)
			return "committed" as const;
		return "pending" as const;
	});
}

type Steps = ReturnType<typeof removalWrites>;

/** Only the running Seedance fixture can bind a cleanup to its own removal. */
export function seedanceRemoval(installation: Installation, enabled: () => boolean) {
	function steps(db: StudioDatabase, attempt: ServiceAttempt) {
		return removalWrites(
			enabled,
			"seedance",
			(fn) => db.transaction(fn, { behavior: "immediate" }),
			attempt,
		);
	}
	return {
		fence(
			id: string,
			position: number,
			revision: string,
			revoke: () => void,
			committed: (raw: string) => void,
			galleryFile?: Parameters<Steps["fence"]>[5],
		) {
			return installation.use(async (db) => {
				const attempt: ServiceAttempt = {};
				try {
					const intent = await steps(db, attempt).fence(
						id,
						position,
						revision,
						"remove-both",
						revoke,
						galleryFile,
					);
					if (!intent || !attempt.proposed) return "refused" as const;
				} catch {
					if (!attempt.proposed) return "refused" as const;
					const result = await reconcileFence(db, id, attempt.proposed).catch(
						() => "pending" as const,
					);
					if (result !== "committed") return result;
				}
				committed(attempt.proposed.raw);
				return "committed" as const;
			});
		},
		finish(id: string, expected: string, unlinkAndSync: Parameters<Steps["finish"]>[2]) {
			return installation.use(async (db) => {
				const attempt: ServiceAttempt = { expected };
				try {
					return await steps(db, attempt).finish(id, () => false, unlinkAndSync);
				} catch {
					// Only this call's completed unlink and sync can produce this proof.
					if (
						attempt.confirmation &&
						(await db
							.transaction(
								async (tx) => (await completedRemoval(tx, id, "seedance")) === attempt.confirmation,
							)
							.catch(() => false))
					)
						return "complete" as const;
					return "pending" as const;
				}
			});
		},
	};
}
