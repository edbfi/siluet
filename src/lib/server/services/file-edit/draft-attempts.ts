import type { CopyKey } from "../../db/draft-batch";
import { type Attempt, draftBackoff, endDraftUpload, startDraftUpload } from "../../db/draft-copy";
import { draftAttemptDeadline } from "../../db/draft-dispatch";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { extensionEnabled } from "../../db/runtime-installation";
import type { createDraftDispatch } from "./draft-dispatch";
import type { NanoFileDispatch } from "./image/nano";
import { UploadHoldWriteError, type UploadRun } from "./upload-attempts";

type Dispatch = ReturnType<typeof createDraftDispatch>;

/** One retry loop per granted transfer, regardless of how many members use it. */
export function draftAttempts(
	db: Installation,
	owner: string,
	key: CopyKey,
	job: string,
	dispatch: Dispatch,
	nano?: NanoFileDispatch,
) {
	let marker: Attempt | undefined;
	let deadline = Infinity;
	let reservedRetry = false;
	let usedRetry = false;
	function write<T>(work: (tx: InstallationTransaction) => Promise<T>) {
		return db.use((c) => c.transaction(work, { behavior: "immediate" }));
	}
	return {
		number: key.copy,
		async needed(at: number) {
			return (await dispatch.reconcile({ kind: "retry", key, at })).needed;
		},
		count(used: boolean) {
			usedRetry = used;
		},
		dns(first: number) {
			return write((tx) => draftBackoff(tx, owner, key, first, usedRetry, extensionEnabled(db)));
		},
		async begin(tx: InstallationTransaction, at: number, first: number, retry: boolean) {
			deadline = await draftAttemptDeadline(tx, owner, key, job, at);
			if (deadline <= at) return false;
			if (nano) {
				// The deadline check established a live dependent of this existing grant.
				const allowed = await nano.allowed(tx, "granted-upload");
				if (!allowed) return "continuation-unconfirmed" as const;
				if (allowed !== true) return { ...allowed, until: Math.min(deadline, allowed.until) };
			}
			reservedRetry = retry;
			marker = await startDraftUpload(tx, owner, key, at, first, retry, extensionEnabled(db));
			return !!marker;
		},
		// An in-transaction guard refusal rolls back the marker without calling undo.
		refused() {
			marker = undefined;
			deadline = Infinity;
		},
		continuationLost: (at?: number) => nano && !(marker ? nano.valid(at) : nano.canWait(at)),
		expired(at: number) {
			return at >= deadline;
		},
		async undo(tx: InstallationTransaction, at: number) {
			if (
				!marker ||
				!(await endDraftUpload(tx, owner, marker, "unsent", at, { chargeUnsent: !reservedRetry }))
			)
				throw Error("Lost draft upload boundary.");
			marker = undefined;
			deadline = Infinity;
		},
		async retry(unsent: boolean, at: number, windowStart: number | null) {
			const attempt = marker;
			if (!attempt) return false;
			const changed = await write((tx) =>
				endDraftUpload(tx, owner, attempt, unsent ? "unsent" : "retry", at, {
					windowStart,
					chargeUnsent: usedRetry || !reservedRetry,
				}),
			);
			if (changed) marker = undefined;
			deadline = Infinity;
			return changed;
		},
		async finish(result: UploadRun) {
			try {
				if (result.kind === "stop")
					return await dispatch.stopTransfer(key, marker, result.end, reservedRetry && !usedRetry);
				if (!marker) throw Error("Missing draft upload marker.");
				const { url, expiresAt, invalidExpiry } = result;
				return await dispatch.finish(
					marker,
					{ kind: "ready", url, expiresAt, invalidExpiry },
					result.pendingHold,
					result.throttledUntil,
				);
			} catch (error) {
				const end =
					result.kind === "stop"
						? result.end
						: { stop: "interrupted" as const, pendingHold: result.pendingHold };
				if (end.pendingHold !== undefined) throw new UploadHoldWriteError(end, error);
				throw error;
			}
		},
	};
}
