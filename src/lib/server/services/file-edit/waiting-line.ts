import type { ProviderId } from "../../../shared/providers/connections";
import { type FileLineJob, fileAttemptStore, type StopFileJob } from "../../db/file-attempt";
import { fileDispatchStore } from "../../db/file-dispatch";
import type { Installation } from "../../db/installation";
import type { RecordInput } from "../diagnostics/redaction";
import type { PinnedClaim } from "../media-staging/stages";
import type { FileDispatchHandle } from "./dispatch";
import { UploadHoldWriteError } from "./upload-attempts";

type Dispatch = {
	held: PinnedClaim;
	run: (held: FileDispatchHandle) => Promise<void>;
};

export function recordUploadLine(
	record: (event: RecordInput) => void,
	{ id, provider, model, operation }: FileLineJob,
	positions: readonly number[],
	type: "upload.waiting" | "upload.failed",
) {
	for (const position of positions)
		record({
			type,
			provider,
			model,
			operation,
			ids: { job: id },
			attempt: null,
			http: null,
			detail: {
				position,
				files: positions.length,
				...(type === "upload.failed"
					? {
							outcome: "unsent",
							reason: "cancelled",
							sent: false,
							retriesUsed: 0,
						}
					: { wait: "line" }),
			},
		});
}

/** Match persisted queue order to the stages and keys held by this runtime. */
export function fileWaitingLine(
	db: Installation,
	owner: string,
	now: () => number,
	closing: () => boolean,
	record: (event: RecordInput) => void,
) {
	const store = fileDispatchStore(db, owner);
	const attempts = fileAttemptStore(db, owner);
	const claims = new Map<string, Dispatch>();
	const slots = new Map<ProviderId, string>();
	const running = new Set<Promise<void>>();
	// After dropping custody and the captured key, retry failed dispatch settlement locally.
	type Recovery = { provider: ProviderId; failedAt: number; hold?: StopFileJob };
	const settlements = new Map<string, Recovery | null>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: Promise<void> | undefined;
	let changed = false;

	async function discard(id: string) {
		const claim = claims.get(id);
		if (!claim) return;
		await claim.held.release();
		claims.delete(id);
		settlements.set(id, null);
	}

	function releaseSlot(provider: ProviderId, id: string) {
		// A later failure in model submission must not release another transfer's slot.
		if (slots.get(provider) !== id) return;
		slots.delete(provider);
		wake();
	}

	async function settlePlaces() {
		let failed = false;
		for (const [id, recovery] of settlements) {
			try {
				if (recovery) {
					if (recovery.hold) {
						await attempts.stop(id, recovery.hold, recovery.failedAt);
						recovery.hold = undefined;
					}
					await attempts.recoverDispatch(id, recovery.failedAt, now());
					releaseSlot(recovery.provider, id);
					settlements.set(id, null);
				}
				await store.release(id);
				settlements.delete(id);
			} catch {
				failed = true;
			}
		}
		if (failed) throw new Error("File dispatch places did not settle.");
	}

	function retry() {
		clearTimeout(timer);
		if (!closing()) timer = setTimeout(wake, 1000).unref();
	}

	async function dispatch(id: string, provider: ProviderId, claim: Dispatch) {
		claims.delete(id);
		slots.set(provider, id);
		let released: Promise<void> | undefined;
		const release = () => (released ??= claim.held.release());
		let recovery: Recovery | null = null;
		try {
			await claim.run({
				check: claim.held.check,
				next: claim.held.next,
				stream: claim.held.stream,
				release,
				transferSettled: () => releaseSlot(provider, id),
			});
		} catch (error) {
			recovery = {
				provider,
				failedAt: now(),
				...(error instanceof UploadHoldWriteError && { hold: error.end }),
			};
		} finally {
			try {
				await release();
			} finally {
				if (!recovery) releaseSlot(provider, id);
				settlements.set(id, recovery);
				wake();
			}
		}
	}

	async function advance() {
		const registered = [...claims.keys()];
		const waiting = await store.waiting();
		const ids = new Set(waiting.map(({ id }) => id));
		for (const id of registered) if (!ids.has(id)) await discard(id);
		const heads = new Set<ProviderId>();
		let next = Infinity;
		for (const { id, current, closed } of waiting) {
			const stop = closing() || closed ? "interrupted" : !current ? "key-changed" : undefined;
			if (!stop) continue;
			// A committed claim is visible before stage custody reaches add(). Settle the
			// row now and let add() release its place once it can drop that custody.
			const stopped = await store.stopWaiting(id, stop, now());
			if (!stopped) continue;
			recordUploadLine(record, stopped.job, stopped.positions, "upload.failed");
			await discard(id);
		}
		if (closing() || !waiting.length) return;
		const blocked = await attempts.restoreHolds(now());
		let bufferWaiting = false;
		for (const { id, provider, current, closed, until } of waiting) {
			if (closed || !current) continue;
			if (slots.has(provider) || heads.has(provider)) continue;
			heads.add(provider);
			if (blocked.has(provider)) {
				next = Math.min(next, now() + 1000);
				continue;
			}
			if (until > now()) {
				next = Math.min(next, until);
				continue;
			}
			// Keep buffer FIFO even while an earlier claim hands off its stages.
			// A streamed-only head on the other provider needs no place in that queue.
			const claim = claims.get(id);
			if (!claim || (claim.held.bufferBytes > 0 && (bufferWaiting || !claim.held.tryBuffer()))) {
				bufferWaiting = true;
				continue;
			}
			let granted = false;
			try {
				granted = await store.grant(id, provider, now, closing);
			} finally {
				if (!granted) claim.held.releaseBuffer();
			}
			if (!granted) {
				// The snapshot lost a race to Leave, a key revision or a cooldown. Give
				// their wakes a chance to refresh it, with a timed retry as a fallback.
				retry();
				return;
			}
			const work = dispatch(id, provider, claim);
			running.add(work);
			void work.then(
				() => running.delete(work),
				() => running.delete(work),
			);
		}
		if (Number.isFinite(next))
			timer = setTimeout(wake, Math.min(next - now(), 2_147_483_647)).unref();
	}

	function wake() {
		changed = true;
		if (pending) return pending;
		pending = Promise.resolve().then(async () => {
			while (changed) {
				changed = false;
				clearTimeout(timer);
				await advance().finally(settlePlaces);
			}
		});
		const finish = () => {
			pending = undefined;
			if (changed) wake();
		};
		void pending.then(finish, () => {
			finish();
			if (!pending) retry();
		});
		return pending;
	}

	return {
		joined: (job: FileLineJob, positions: readonly number[]) =>
			recordUploadLine(record, job, positions, "upload.waiting"),
		async add(id: string, claim: Dispatch) {
			claims.set(id, claim);
			await wake().catch(() => {});
		},
		async leave(id: string) {
			const outcome = await store.leave(id, now, closing);
			if (typeof outcome === "string") return outcome;
			recordUploadLine(record, outcome.job, outcome.positions, "upload.failed");
			// Leave has committed. A failed cleanup stays queued for a later wake.
			await wake().catch(() => {});
			return "left";
		},
		wake,
		async close() {
			wake();
			while (pending || running.size) await Promise.allSettled([pending, ...running]);
			if (claims.size || settlements.size) await wake().catch(() => {});
			// If storage remains unavailable, free the remaining custody for boot recovery.
			for (const { held } of claims.values()) await held.release();
			claims.clear();
		},
	};
}
