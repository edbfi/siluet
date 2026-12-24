import { sql } from "drizzle-orm";
import type { ProviderId } from "../../shared/providers/connections";
import { type CopyKey, type DraftCopy, type DraftStop, stopDraftMember } from "./draft-batch";
import { cancelDraftCopy, grantDraftCopy, retireDraftCopy } from "./draft-copy";
import type { FileLineJob, StopFileJob } from "./file-attempt";
import type { InstallationTransaction as Tx } from "./installation";

import { pendingHold } from "./provider-gate";
import { originalWorkEnabled } from "./set-retry";
import { pendingSubmitHolds, storedSubmitHold } from "./submit-holds";

export type DraftDispatchAction =
	| { kind: "grant"; key: CopyKey; registered?: (job: string) => boolean }
	| { kind: "stage-changed"; key: CopyKey }
	| { kind: "shutdown" }
	| { kind: "retry"; key: CopyKey; at: number }
	| { kind: "unreadable"; key: CopyKey }
	| { kind: "settled"; key: CopyKey; end: StopFileJob }
	| { kind: "stop"; job: string; reason: DraftStop };

type Assignment = CopyKey &
	Pick<DraftCopy, "outcome" | "retired" | "expires_at" | "granted_to"> & {
		job: string;
		key_changed: number;
		closed: number;
		authorized: number;
		position: number;
	};

function identity({ batch, file, copy }: CopyKey) {
	return JSON.stringify([batch, file, copy]);
}

// Start from the 20 live places. Read each member's bounded slots by primary
// key, never the history of the batch or of a frequently shared copy.
async function assignments(tx: Tx, owner: string) {
	const rows = await tx.all<Assignment>(sql`SELECT m.job_id AS job,m.batch_id AS batch,
		s.position,s.file,s.copy,s.authorized,c.outcome,c.retired,c.expires_at,c.granted_to,
		NOT ${originalWorkEnabled} AS closed,
		(image_job.file_phase='waiting' AND NOT EXISTS(SELECT 1 FROM provider_credential p
			WHERE p.provider=image_job.provider AND p.revision=image_job.revision AND p.ciphertext IS NOT NULL)) AS key_changed
		FROM draft_member m INDEXED BY draft_live CROSS JOIN image_job
		CROSS JOIN draft_slot s CROSS JOIN draft_copy c
		WHERE m.live=1 AND m.owner=${owner} AND m.handoff_at IS NULL
		AND image_job.id=m.job_id AND image_job.state='submitting' AND image_job.task_id IS NULL AND image_job.file_owner=${owner}
		AND s.batch_id=m.batch_id AND s.member=m.position
		AND c.batch_id=s.batch_id AND c.file=s.file AND c.copy=s.copy
		ORDER BY m.batch_id,m.position,s.position`);
	return rows.filter((s) => s.position === s.file);
}

function dependencyStop(s: Assignment, at: number): DraftStop | undefined {
	const { file, outcome, retired, expires_at } = s;
	switch (outcome) {
		case "stored":
			if (retired === "expired" || (expires_at !== null && expires_at <= at))
				return { file, reason: "expired-link", phase: "unsent" };
			if (retired === "unreadable" || (retired === "first-use" && s.granted_to !== s.job))
				return { file, reason: "unusable", phase: "unsent" };
			return;
		case "cancelled":
			return { file, reason: "cancelled", phase: "unsent" };
		case "unsent":
			return { file, reason: "interrupted", phase: "unsent" };
		case "unknown":
			return { file, reason: null, phase: "upload-unknown" };
		case "rejected":
			return { file, reason: null, phase: "upload-rejected" };
		case "unusable":
			return { file, reason: "unusable", phase: "stored" };
	}
}

/** Run in the caller's immediate transaction. Grant only the selected FIFO
 * entry after the caller's gate checks. Also run after settlement and on
 * nextDeadline (the earliest pending receipt expiry). Before backoff, pass
 * the planned retry time to test its dependents without retiring early.
 * Apply cleanup only after commit. Granted copies keep their captured key. */
export async function reconcileDraftDispatch(
	tx: Tx,
	owner: string,
	now: number,
	action?: DraftDispatchAction,
	extensionTrial = false,
) {
	const retired: (CopyKey & { reason: "expired" | "unreadable" })[] = [];
	async function retire({ batch, file, copy }: CopyKey, reason: "expired" | "unreadable") {
		const key = { batch, file, copy };
		if (await retireDraftCopy(tx, owner, key, reason)) retired.push({ ...key, reason });
	}
	if (action?.kind === "unreadable") await retire(action.key, "unreadable");
	const slots = await assignments(tx, owner);
	const copies = Map.groupBy(slots, identity);
	const retry = action?.kind === "retry" ? copies.get(identity(action.key)) : undefined;
	const dependents = new Set<string>();
	for (const slot of retry ?? [])
		if (slot.outcome === "retrying" || slot.outcome === "granted") dependents.add(slot.job);
	// A withdrawn initiator cannot grant another file. Keep its active grant
	// alive until settlement records what actually reached the provider.
	const settling = new Set<string>();
	for (const s of slots) {
		if (!s.closed) continue;
		dependents.delete(s.job);
		if (s.granted_to === s.job && ["granted", "uploading", "retrying"].includes(s.outcome))
			settling.add(s.job);
	}
	const stopped = new Set<string>();
	const cancelled: CopyKey[] = [];
	async function stop(job: string, reason: DraftStop) {
		if (
			settling.has(job) ||
			stopped.has(job) ||
			!(await stopDraftMember(tx, owner, job, reason, now))
		)
			return;
		stopped.add(job);
		dependents.delete(job);
	}
	if (action?.kind === "stop") await stop(action.job, action.reason);
	const interrupted = Map.groupBy(
		slots.filter((s) => action?.kind === "shutdown" || s.closed),
		(s) => s.job,
	);
	for (const slot of slots) {
		const at =
			action?.kind === "retry" && dependents.has(slot.job) ? Math.max(now, action.at) : now;
		const reason = slot.key_changed ? "key-changed" : dependencyStop(slot, at);
		if (
			action?.kind === "settled" &&
			identity(slot) === identity(action.key) &&
			!slot.key_changed
		) {
			const { end } = action;
			const phase =
				slot.outcome === "unsent" && slots.some((s) => s.job === slot.job && s.outcome === "stored")
					? "stored"
					: typeof reason === "object"
						? reason.phase
						: "stored";
			// The receipt can be valid even when a long throttle or a failed hold write
			// stops this group before its model submissions.
			const unsentReason = end.stop === "interrupted" || end.stop === "destination";
			await stop(slot.job, {
				file:
					slot.outcome === "stored" && end.stop === "interrupted" ? null : (end.slot ?? slot.file),
				phase,
				reason:
					phase === "upload-unknown" && unsentReason
						? null
						: (end.stop ?? (typeof reason === "object" ? reason.reason : null)),
				detail: end,
			});
			continue;
		}
		if (
			action?.kind === "shutdown" ||
			(slot.closed && !["unknown", "rejected", "unusable"].includes(slot.outcome))
		)
			continue;
		if (reason) await stop(slot.job, reason);
		else if (
			action?.kind === "stage-changed" &&
			slot.outcome === "reserved" &&
			identity(slot) === identity(action.key)
		)
			await stop(slot.job, { file: slot.file, reason: "stage-changed", phase: "unsent" });
	}

	for (const [job, files] of interrupted) {
		const stored = files.some((s) => s.outcome === "stored");
		await stop(
			job,
			stored ? { file: null, reason: "interrupted", phase: "stored" } : "interrupted",
		);
	}

	const reservations = new Set<Assignment[]>();
	for (const group of copies.values()) {
		const [slot] = group;
		if (slot.expires_at !== null && slot.expires_at <= now) await retire(slot, "expired");
		if (slot.outcome === "reserved") reservations.add(group);
	}

	// A stopped waiter can itself be the last authorizer of a different copy.
	// Each additional pass requires at least one newly stopped live member.
	let prior: number;
	do {
		prior = stopped.size;
		for (const group of reservations) {
			if (group.some((s) => s.authorized && !s.closed && !stopped.has(s.job))) continue;
			const [{ batch, file, copy }] = group;
			const key = { batch, file, copy };
			reservations.delete(group);
			if (!(await cancelDraftCopy(tx, owner, key, now)))
				throw new Error("Draft reservation changed during reconciliation.");
			cancelled.push(key);
			for (const waiter of group)
				await stop(waiter.job, { file, reason: "cancelled", phase: "unsent" });
		}
	} while (stopped.size > prior);
	const grantedTo =
		action?.kind === "grant"
			? await grantDraftCopy(tx, owner, action.key, now, action.registered, extensionTrial)
			: undefined;
	let nextDeadline: number | null = null;
	for (const { job, expires_at } of slots)
		if (
			!stopped.has(job) &&
			!settling.has(job) &&
			expires_at !== null &&
			(nextDeadline === null || expires_at < nextDeadline)
		)
			nextDeadline = expires_at;
	const needed = action?.kind === "retry" ? dependents.size > 0 : undefined;
	return { stopped: [...stopped], cancelled, retired, grantedTo, nextDeadline, needed };
}

/** Reserved copies retain their original FIFO position when their reserver
 * leaves. Both partial indexes contain only outstanding work. */
export async function draftQueue(tx: Pick<Tx, "all" | "get">, owner: string) {
	const queue = await tx.all<CopyKey & { provider: ProviderId; until: number }>(sql`
		SELECT c.batch_id AS batch,c.file,c.copy,j.provider,${storedSubmitHold} AS until
		FROM draft_copy c INDEXED BY draft_reservations
		CROSS JOIN draft_member m CROSS JOIN image_job j LEFT JOIN provider_gate g ON g.provider=j.provider
		WHERE c.outcome='reserved' AND c.reserved_by=m.job_id AND m.owner=${owner}
		AND j.id=m.job_id AND NOT EXISTS (
			SELECT 1 FROM draft_copy a INDEXED BY draft_grants CROSS JOIN image_job b
			WHERE a.outcome IN ('granted','uploading','retrying') AND b.id=a.granted_to AND b.provider=j.provider)
		ORDER BY j.created_at,j.rowid,c.file`);
	if (!queue.length) return queue;
	const holds = await pendingSubmitHolds(tx);
	for (const copy of queue) copy.until = Math.max(copy.until, holds?.get(copy.provider) ?? 0);
	return queue;
}

export async function eligibleDraftGrant(tx: Tx, owner: string, key: CopyKey, now: number) {
	const queue = await draftQueue(tx, owner);
	const entry = queue.find((candidate) => identity(candidate) === identity(key));
	return (
		!!entry &&
		entry.until <= now &&
		queue.find((candidate) => candidate.provider === entry.provider) === entry &&
		// The preceding grant can settle after the dispatcher's restoreHolds pass.
		!(await tx.get(sql`SELECT 1 FROM image_job WHERE provider=${entry.provider}
			AND ${pendingHold} AND retry_at>${now} LIMIT 1`))
	);
}

/** After pinning, another member may have left or a receipt may have expired.
 * Hold the connection until send and keep the latest of the viable members'
 * deadlines for the synchronous guard. A stopped initiator still owns the grant. */
export async function draftAttemptDeadline(
	tx: Tx,
	owner: string,
	key: CopyKey,
	job: string,
	now: number,
) {
	const slots = await assignments(tx, owner);
	const members = new Map<string, number>();
	for (const s of slots)
		if (
			identity(s) === identity(key) &&
			s.granted_to === job &&
			(s.outcome === "retrying" || s.outcome === "granted")
		)
			members.set(s.job, Infinity);
	for (const s of slots) {
		const prior = members.get(s.job);
		if (prior === undefined) continue;
		if (s.closed || s.key_changed || dependencyStop(s, now)) members.delete(s.job);
		else if (s.expires_at !== null) members.set(s.job, Math.min(prior, s.expires_at));
	}
	return Math.max(...members.values());
}

/** The live index bounds the scan independently of batch history. */
export function draftLineMembers(tx: Pick<Tx, "all">, owner: string) {
	return tx.all<{ job: string; ready: number; stopped: number }>(sql`SELECT m.job_id AS job,
		j.state<>'submitting' AS stopped,
		(m.handoff_at IS NULL AND NOT EXISTS (
			SELECT 1 FROM draft_slot s JOIN draft_copy c ON c.batch_id=s.batch_id AND c.file=s.file AND c.copy=s.copy
			WHERE s.batch_id=m.batch_id AND s.member=m.position AND c.outcome<>'stored')) AS ready
		FROM draft_member m INDEXED BY draft_live CROSS JOIN image_job j
		WHERE m.live=1 AND m.owner=${owner} AND j.id=m.job_id AND j.file_owner=${owner}
		ORDER BY j.created_at,j.rowid`);
}

/** The reserver can have left and released its place before the final cancellation. */
export async function draftReserver(tx: Pick<Tx, "get">, key: CopyKey) {
	const job = await tx.get<FileLineJob>(sql`SELECT j.id,j.provider,j.model,j.operation,j.contract
		FROM draft_copy c JOIN image_job j ON j.id=c.reserved_by
		WHERE c.batch_id=${key.batch} AND c.file=${key.file} AND c.copy=${key.copy}`);
	if (job && !job.contract) delete job.contract;
	return job;
}

export function draftStarted(tx: Pick<Tx, "get">, owner: string, job: string) {
	return tx.get(
		sql`SELECT 1 FROM image_job WHERE id=${job} AND file_owner=${owner} AND dispatch_started_at IS NOT NULL`,
	);
}
