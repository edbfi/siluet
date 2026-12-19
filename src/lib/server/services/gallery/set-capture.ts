import type { MemberReason, SetSave } from "../../../shared/gallery/image-set";
import { namedProfile } from "../../../shared/gallery/limits";
import { currentDelivery } from "../../db/gallery-original";
import type { SetMember } from "../../db/gallery-set";
import type { ImageJob } from "../../db/image-job-store";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import { saveTryLimit } from "../../db/save-intent";
import { finishSetCapture, type SetWork, setCaptureStore } from "../../db/set-capture";
import { linksExpireAt, saveExpired } from "../jobs/result-window";
import type { SetDelivery } from "../jobs/tracking";
import { hasOriginalClaim } from "../queue/contracts/original-claim";
import { CaptureCleanupFailed, captureDiskFull } from "./capture";
import type { captureRecovery } from "./capture-recovery";
import { DeliveryPolicyError } from "./download";
import { deliveryRevision } from "./original-storage";
import { gap } from "./set-save";
import type { singleCaptures } from "./single-capture";
import type { galleryStorage } from "./storage";

type Captures = ReturnType<typeof singleCaptures>;
type Original = Awaited<ReturnType<Captures["pending"]>>[number];

function reusable(file: Original) {
	return file.available && file.classification !== "damaged";
}

// A replacement occupies staging for the rest of the attempt. A first capture
// releases its allowance after publication, so only the last transfer needs
// space in addition to the replacements that precede it.
export function setCaptureSlots(count: number, prior: Original[], manifest?: readonly SetMember[]) {
	const byPosition = new Map(prior.map((file) => [file.position, file]));
	let replacements = 0;
	let slots = 1;
	for (let position = 1; position <= count; position++) {
		// Retry missing positions never replaces a saved or refused member.
		if (manifest && manifest.find((row) => row.position === position)?.state !== "unavailable")
			continue;
		const file = byPosition.get(position);
		if (file && reusable(file)) continue;
		slots = replacements + 1;
		if (file) replacements++;
	}
	return slots;
}

export function setCaptures(
	installation: RuntimeInstallation,
	captures: Captures,
	storage: ReturnType<typeof galleryStorage>,
	signal: AbortSignal,
	now: () => number,
	backoff: readonly [number, number],
	keep: ReturnType<typeof captureRecovery>["keep"],
) {
	const queue = setCaptureStore(installation);
	const { originals } = captures;
	const progress = new Map<string, { saved: number; requested: number }>();
	const intact = (id: string, contract: SetSave) =>
		storage.intactMembers(id, contract, signal, (work) => work());
	// Even a legacy set can acquire a conflicting marker while waiting for the decoder.
	async function check(row: Original, contract: SetSave, job: ImageJob) {
		const result = await captures.image(row, namedProfile(contract.profile), job);
		signal.throwIfAborted();
		if (result.classification === "verified" && !contract.mimes.includes(result.info.mime))
			return { ...result, classification: "unsupported", reason: "format" } as const;
		return result;
	}
	return {
		pending: queue.pending,
		stop: queue.stop,
		progress: (id: string) => progress.get(id),
		async transfer(
			job: ImageJob,
			token: string,
			contract: SetSave,
			delivery: SetDelivery,
			stop: AbortSignal,
			expired: () => boolean,
			missing?: string,
		) {
			const { id } = job;
			const previous = missing ? await storage.setMembers(id, missing) : await intact(id, contract);
			const prior = JSON.parse(job.save_outcome ?? "null") as SetWork | null;
			const reasons = prior?.captureSet ? prior.reasons : [];
			const work: SetWork = {
				captureSet: token,
				missing,
				reasons: Array.from({ length: contract.count }, (_, i): MemberReason => {
					const entry = delivery.set[i];
					const before = reasons[i];
					// A sparse read may add deliveries but cannot erase final gaps.
					if (before && before !== "transfer" && before !== "undelivered") return before;
					if (!entry) return before ?? "undelivered";
					if ("failed" in entry) return "provider";
					return entry.url === null ? "link" : "transfer";
				}),
			};
			let cleanup: (() => Promise<void>) | undefined;
			const attempted: number[] = [];
			const count = { saved: 0, requested: contract.count };
			if (!(await queue.begin(job, work, now))) return false;
			progress.set(id, count);
			try {
				for (let i = 0; i < contract.count; i++) {
					stop.throwIfAborted();
					const position = i + 1;
					const old = previous.find((row) => row.position === position);
					if (old && old.state !== "unavailable") {
						if (old.state === "saved") count.saved++;
						continue;
					}
					const file = await originals.get(id, position);
					if (file && reusable(file)) {
						count.saved++;
						continue;
					}
					const entry = delivery.set[i];
					if (work.reasons[i] !== "transfer" || !entry || "failed" in entry || !entry.url) continue;
					if (!(await queue.authorized(id, token, captures.transferBytes))) break;
					if (expired()) {
						work.reasons[i] = "expired";
						continue;
					}
					try {
						const result = await captures.transfer(
							job,
							token,
							{ url: entry.url, fallback: null },
							stop,
							{ position, previousRevision: file?.revision },
						);
						if (result === "fenced") break;
						count.saved++;
					} catch (error) {
						if (error instanceof CaptureCleanupFailed) cleanup = error.retry;
						if (captureDiskFull(error)) work.disk = true;
						stop.throwIfAborted();
						if (work.disk || error instanceof CaptureCleanupFailed) break;
						if (error instanceof DeliveryPolicyError) work.reasons[i] = "link";
					} finally {
						// Only the initial policy check can reject the link before a request.
						if (work.reasons[i] !== "link") attempted.push(position);
					}
				}
				// Only fresh attempts can trigger another retry after a sparse read.
				if (prior?.captureSet) work.attempted = attempted;
			} catch (error) {
				if (signal.aborted && !missing) work.interrupted = true;
				throw error;
			} finally {
				progress.delete(id);
				// Release itself can fail. Keep the claim and its position report
				// together until recovery commits the handoff to verification.
				keep(id, {
					cleanup,
					claim: {
						token,
						disk: !!work.disk,
						async settle(disk) {
							if (disk) work.disk = true;
							await queue.release(job, work);
						},
					},
				});
			}
			return true;
		},
		/** Rebuild from immutable originals, never from a saved provider URL. */
		async finish(job: ImageJob, qualified: SetSave | null, pending: Original[]) {
			const { id } = job;
			const work = JSON.parse(job.save_outcome ?? "null") as SetWork;
			const { captureSet: token, missing } = work;
			const reviewed = hasOriginalClaim(job) ? job : undefined;
			// A valid replacement task seal cannot adopt a prior task's files.
			const rows = pending.filter((row) => row.job_id === id);
			const contract =
				reviewed &&
				qualified &&
				[...rows, ...(await originals.list(id))].some(
					(row) =>
						row.kind !== "image" ||
						row.position > qualified.count ||
						row.revision !==
							deliveryRevision(reviewed, row.writing_attempt, row.position, row.digest),
				)
					? null
					: qualified;
			type Checked = Awaited<ReturnType<typeof check>>;
			const checked = new Map<string, Checked>();
			for (const row of rows) {
				const result: Checked = contract
					? await check(row, contract, job)
					: { classification: "unsupported", reason: "profile" };
				const updated = await originals.classify(
					row.revision,
					result,
					async (tx, _retained, signature) => {
						if (!(await currentDelivery(tx, job)))
							throw new Error("The set claim changed during verification.");
						captures.assertRead(result, signature);
					},
				);
				if (updated) checked.set(row.revision, result);
			}
			if (!contract) {
				await queue.refuse(job, now());
				return false;
			}
			// A malformed Refresh can stop a retry between transfers. Keep its
			// checked originals, but never replace the owner's saved revision.
			if (missing && work.stop) {
				await queue.end(job, now(), { disk: work.disk });
				return false;
			}
			const prior = missing ? await storage.setMembers(id, missing) : await intact(id, contract);
			const complete = (tx: Parameters<typeof finishSetCapture>[0]) =>
				finishSetCapture(tx, job, now(), work);
			const save = missing
				? storage.missingAttempt(id, token, contract, missing, complete)
				: storage.imageSetAttempt(id, token, contract, complete);
			let transient = false,
				changed = false,
				delivered = 0;
			try {
				for (let i = 0; i < contract.count; i++) {
					signal.throwIfAborted();
					const position = i + 1;
					const old = prior.find((row) => row.position === position);
					if (old?.state === "saved") {
						save.carry(old);
						delivered++;
						continue;
					}
					if (old && old.state !== "unavailable") {
						save.settle(old);
						if (old.state !== "undelivered" && old.state !== "failed") delivered++;
						continue;
					}
					const attempted = !work.attempted || work.attempted.includes(position);
					const file = await originals.get(id, position);
					if (file?.available) {
						delivered++;
						changed = true;
						let outcome: Pick<Original, "classification" | "reason"> = file;
						if (file.classification === "verified") {
							const result = checked.get(file.revision) ?? (await check(file, contract, job));
							captures.assertRead(result, file.file_identity);
							if (result.classification === "verified") {
								const { width, height, mime } = result.info;
								save.captured(
									{
										position,
										state: "saved",
										writingAttempt: token,
										mime,
										width,
										height,
										size: file.size,
										digest: file.digest,
									},
									file,
								);
								continue;
							}
							// A missing or replaced file needs a fresh local inspection.
							// Record a refusal only for the bytes we actually checked.
							if (
								!result.unchanged ||
								!(await queue.rejectVerified(job, file, result, result.unchanged))
							)
								throw new Error("The set original changed during its preview check.");
							outcome = result;
						}
						if (outcome.classification === "damaged") {
							transient ||= attempted;
							save.settle(gap(position, "decode"));
						} else save.settle(gap(position, outcome.reason === "format" ? "mime" : "profile"));
					} else {
						const gapCode = work.reasons[i];
						const reason = gapCode === "transfer" && saveExpired(job, now()) ? "expired" : gapCode;
						if (old) {
							save.settle(old);
							delivered++;
							continue;
						}
						if (reason !== "provider" && reason !== "undelivered") delivered++;
						if (reason === "transfer") transient ||= attempted;
						save.settle(gap(position, reason));
					}
				}
				signal.throwIfAborted();
				if (missing && !changed) {
					await queue.end(job, now(), { disk: work.disk });
					return false;
				}
				// Finalizing a deferred set after expiry or key loss spends no new try.
				const deferred = job.save_due !== null;
				if (!missing && !deferred && transient && !work.disk && !work.stop) {
					// Verify already captured positions first. A clean stop resumes the same try.
					const tries = job.save_tries + (work.interrupted ? 0 : 1);
					const time = now();
					if (tries < saveTryLimit) {
						const due = work.interrupted ? time : time + backoff[job.save_tries];
						if (await queue.defer(job, time, due, tries)) return true;
					}
				}
				if (!save.saved()) {
					const members = save.gaps();
					// An omitted position has no link to expire. Keep any known failure or refusal.
					if (
						reviewed &&
						!work.disk &&
						members.some(({ reason }) => reason === "expired") &&
						members.every(({ reason }) => reason === "expired" || reason === "undelivered")
					) {
						await queue.end(job, now());
						return false;
					}
					await queue.end(job, now(), {
						summary: { requested: contract.count, delivered, saved: 0, members },
						disk: work.disk,
						skipTry:
							deferred ||
							work.interrupted ||
							work.stop ||
							work.attempted?.length === 0 ||
							(!!reviewed && saveExpired(job, now())),
						unsupported: members.every(
							(member) => member.reason === "mime" || member.reason === "profile",
						),
					});
				} else {
					const until = missing ? linksExpireAt(job) : null;
					const expired = new Error("The set links expired during publication.");
					try {
						const result = await save.publish(delivered, () => {
							signal.throwIfAborted();
							if (until !== null && until <= now()) throw expired;
						});
						if (result === "fenced") await queue.end(job, now());
					} catch (error) {
						if (error === expired) await queue.end(job, now());
						else if (captureDiskFull(error)) {
							// The transaction rolled back. Preserve the old revision on Retry missing
							// and keep every verified original for an explicit retry.
							const gaps = save.gaps();
							const members = work.reasons.map(
								(_, i) =>
									gaps.find((member) => member.position === i + 1) ?? gap(i + 1, "transfer"),
							);
							await queue.end(job, now(), {
								disk: true,
								summary: missing
									? undefined
									: { requested: contract.count, delivered, saved: 0, members },
							});
						} else throw error;
					}
				}
				return false;
			} finally {
				await save.cleanup();
			}
		},
	};
}
