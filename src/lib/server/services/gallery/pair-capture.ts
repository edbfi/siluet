import { isFresh } from "../../../shared/providers/inventory";
import { deliveryRevision } from "../../db/delivery-revision";
import type { ImageJob } from "../../db/image-job-store";
import type { Installation, InstallationTransaction } from "../../db/installation";
import type { PairResult } from "../../db/pair-settlement";
import {
	claimedPairWork,
	type PairWriter,
	type SeedanceReady,
	seedanceCaptureWork,
} from "../../db/pair-staging";
import { isRuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { saveIntentStore, seedancePairWriters } from "../../db/save-intent";
import { resultExpiresAt } from "../jobs/result-window";
import { capture } from "../queue/contracts/original-delivery";
import { CaptureCleanupFailed, captureDiskFull, captureOriginal, cleanupCapture } from "./capture";
import { DeliveryPolicyError, DeliveryStopped, type Transport } from "./download";
import { originalStorage, seedancePairPublisher } from "./original-storage";

type Start = (
	claim: PairWriter,
	begin: (
		source: { url: string; expiresAt: number },
		reserve: (url: string) => boolean,
		latest: number,
		finish: (result?: PairResult, revision?: string, floor?: number) => void,
	) => void,
) => Promise<void>;

// Only the guarded tracker supplies an observed primary. No default
// transport, fallback, polling or scheduling lives here.
export function pairCaptures(
	installation: Installation,
	enabled: () => boolean,
	now: () => number,
	readable: (job: ImageJob, db: Pick<InstallationTransaction, "get">) => Promise<boolean>,
	start: Start,
) {
	if (!isRuntimeInstallation(installation)) return;
	return captures(installation, enabled, now, readable, start, "happywan");
}

export function seedancePairCaptures(
	installation: Installation,
	enabled: () => boolean,
	now: () => number,
	ready: SeedanceReady,
	start: Start,
) {
	// The Seedance reader verifies the original key alongside the model listing.
	return captures(installation, enabled, now, async () => enabled(), start, ready);
}

function captures(
	installation: Installation,
	enabled: () => boolean,
	now: () => number,
	readable: (job: ImageJob, db: Pick<InstallationTransaction, "get">) => Promise<boolean>,
	start: Start,
	profile: "happywan" | SeedanceReady,
) {
	const active = new Set<string>();
	const saves =
		profile === "happywan"
			? saveIntentStore(installation, enabled)
			: seedancePairWriters(installation, enabled, profile);
	const publish =
		profile === "happywan"
			? originalStorage(installation).publish
			: seedancePairPublisher(installation);
	const claimed = profile === "happywan" ? claimedPairWork : seedanceCaptureWork(installation);
	return async (
		claim: PairWriter,
		transport: Transport,
		shutdown?: AbortSignal,
		cleaned?: () => Promise<void>,
	) => {
		const writer = { ...claim, job: { ...claim.job } };
		const { job, position, token } = writer;
		if (active.has(token)) return "fenced" as const;
		if (!isRuntimeInstallation(installation)) {
			// Storage has closed. Only startup can settle the persisted reservation.
			writer.releaseWriter();
			return "fenced" as const;
		}
		active.add(token);
		const close = runtimeEntry(installation).closing.signal;
		const signal = shutdown ? AbortSignal.any([close, shutdown]) : close;
		let release = true;
		let transferring = false;
		let settled: PairResult | undefined;
		let revision: string | undefined;
		let finish: ((result?: PairResult, revision?: string) => void) | undefined;
		try {
			let running: Promise<"saved" | "fenced"> | undefined;
			if (
				!signal.aborted &&
				typeof transport?.resolve === "function" &&
				typeof transport?.request === "function"
			)
				await start(writer, (source, reserveDestination, latest, done) => {
					// A refusal is final for this transfer, but must not hide its last allowed time.
					let allowed = latest;
					finish = (result, captured) => done(result, captured, allowed);
					const current = () => {
						const time = now();
						latest =
							enabled() && !signal.aborted && Number.isSafeInteger(time) && time >= latest
								? time
								: NaN;
						if (time === latest) allowed = time;
						return latest;
					};
					const access = (tx: InstallationTransaction) => readable(job, tx);
					const authority = { writer, current, readable: access, expiresAt: source.expiresAt };
					const stopped = () =>
						installation.use((db) =>
							db.transaction(async (tx) => {
								const work = await claimed(tx, writer, current());
								if (!work || !(await access(tx))) return true;
								authority.expiresAt = Math.min(
									authority.expiresAt,
									resultExpiresAt(work.job) ?? 0,
									work.members.find((m) => m.position === position)?.cutoff ?? Infinity,
								);
								const end = current();
								return !isFresh(work.checkedAt, end) || end >= authority.expiresAt;
							}),
						);
					const kind = position === 1 ? "video" : "image";
					transferring = true;
					running = captureOriginal(
						installation,
						{ kind, url: source.url, fallback: null, reserveDestination, syncDiscard: true },
						transport,
						signal,
						capture,
						stopped,
					).then((file) => {
						transferring = false;
						revision = deliveryRevision(job, token, position, file.digest);
						return publish(authority, file);
					});
				});
			if (running && (await running) === "saved") {
				release = false;
				return "saved" as const;
			}
		} catch (error) {
			const partial = error instanceof CaptureCleanupFailed ? error : undefined;
			const disk = captureDiskFull(error);
			if (!partial && !transferring && !disk) throw error;
			if (partial || (!signal.aborted && enabled() && !(error instanceof DeliveryStopped))) {
				const reason =
					partial && (signal.aborted || !enabled() || !transferring)
						? "close"
						: error instanceof DeliveryPolicyError
							? "destination"
							: undefined;
				release = false;
				let shortage = disk;
				const settle = async (cleanup: boolean) => {
					const result = await saves.settlePairStaged(
						writer,
						now,
						shortage ? "disk" : reason,
						cleanup,
					);
					return cleanup && !shortage && !reason && result.kind === "fenced"
						? saves.settlePairStaged(writer, now, "close", true)
						: result;
				};
				try {
					settled = await settle(!!partial);
				} catch (failure) {
					if (!cleaned) throw failure;
					shortage ||= captureDiskFull(failure);
				}
				if (partial || !settled) {
					// Keep the writer registered through both file and database cleanup.
					// Only a committed settlement can hand the primary back for retry.
					const complete = finish;
					if (!settled) finish = undefined;
					let pending: Promise<void> | undefined;
					const retry = (): Promise<void> => (pending ??= reconcile());
					const reconcile = async () => {
						try {
							// Discard the partial even if the database ran out of space.
							await partial?.retry();
							if (!settled) {
								settled = await settle(true);
								complete?.(settled);
							}
							// A failed hold write must succeed before the charge can be released.
							if (shortage) await saves.reconcilePairCleanup(writer, "shortage");
							// A fenced settlement can leave the claim live.
							// A lost settlement reply can instead leave only a cleanup charge.
							if (settled.kind === "fenced") await saves.releasePairStaged(writer);
							await saves.reconcilePairCleanup(writer);
						} catch (failure) {
							if (captureDiskFull(failure)) {
								shortage = true;
								if (settled)
									await saves.reconcilePairCleanup(writer, "shortage").catch(() => {
										// Keep the retry handle and try the hold again after deletion.
									});
							}
							throw new CaptureCleanupFailed(retry, shortage);
						} finally {
							// The worker can still refuse a charge after a fenced release.
							pending = undefined;
						}
					};
					throw new CaptureCleanupFailed(retry, shortage);
				}
				if (settled.kind !== "fenced") return "failed" as const;
				release = true;
			}
		} finally {
			try {
				writer.releaseWriter();
				if (release) {
					const stop = async () => {
						await saves.releasePairStaged(writer);
						await cleaned?.();
					};
					if (cleaned) await cleanupCapture(stop);
					else await stop();
				}
			} finally {
				active.delete(token);
				finish?.(settled, release || settled ? undefined : revision);
			}
		}
		return "fenced" as const;
	};
}
