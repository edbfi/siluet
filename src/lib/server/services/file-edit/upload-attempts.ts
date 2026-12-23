import { sentAttemptLimit } from "../../../shared/activity/activity";
import type { DetailValue } from "../../../shared/diagnostics/event";
import type { StagedMediaDescriptor } from "../../../shared/media-staging/descriptor";
import type { ProviderId } from "../../../shared/providers/connections";
import {
	fileAttemptStore,
	type StopFileJob,
	startFileUpload,
	undoFileUpload,
} from "../../db/file-attempt";
import type { Installation } from "../../db/installation";
import { readUploadHold, recordUploadHold, submitCooldown } from "../../db/provider-gate";
import { availableReviewSignerIn } from "../../db/review-signature";
import type { CheckFetch } from "../../providers/connection-check";
import { guardFilePost } from "../../providers/file-post";
import type { UploadOutcome } from "../../providers/file-upload";
import {
	createUploadFacts,
	type UploadFacts,
	type UploadPostBounds,
	UploadTransportError,
} from "../../providers/upload-post";
import { ChangedStage, type StageChunks } from "../media-staging/stage-readers";
import { jobSealsInput } from "../queue/contracts/sealed-input";
import { awaitNanoRead, type NanoReadWait } from "../queue/nano-dispatch";
import type { draftAttempts } from "./draft-attempts";
import { fileProviders } from "./file-providers";
import { fileSendBoundary } from "./send-boundary";
import type { UploadProgress } from "./transfer";
import { createUploadEvents, type UploadEventContext } from "./upload-events";
import {
	backoffMs,
	fileCapMs,
	transportOutcome,
	unsentRetryMs,
	uploadBounds,
	uploadHold,
} from "./upload-policy";
import type { UploadProgressMap } from "./upload-progress";

/** What an upload's pin takes: the attempt's bounds, its facts sink and the shutdown. */
export type UploadPin = {
	readonly bounds: UploadPostBounds;
	readonly facts: UploadFacts;
	readonly now: () => number;
	readonly signal?: AbortSignal;
};
export type PinPost = (endpoint: string, bound: number | UploadPin) => Promise<CheckFetch>;
export type Upload = (
	provider: ProviderId,
	key: string,
	file: Pick<StagedMediaDescriptor, "mime" | "size">,
	bytes: Uint8Array<ArrayBuffer> | StageChunks,
	read: CheckFetch,
	progress: UploadProgress,
) => Promise<UploadOutcome>;
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** Wait `ms`, or less if the signal aborts: every wait wakes at once on shutdown. */
export const sleep: Sleep = (ms, signal) =>
	new Promise((resolve) => {
		if (signal?.aborted) return resolve();
		const done = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, Math.max(0, ms));
		signal?.addEventListener("abort", done, { once: true });
	});

/** A POST in flight at shutdown settles unknown after this drain bound. */
export const shutdownDrainMs = 5000;

type Ready = Extract<UploadOutcome, { kind: "ready" }>;
/** Reports the file's last attempt once the dispatcher has judged its receipt. */
export type Verdict = {
	succeeded(): void;
	/** Confirmed storage the job cannot use (row 11): the slot settles `unusable`. */
	failed(reason: string): void;
};
export type UploadRun =
	| (Ready & {
			verdict: Verdict;
			/** A response for this file was unsafe (SPEC-upload-activity §6): later events withhold. */
			unsafe: boolean;
			/** A `Retry-After` over 10 minutes came with the receipt: the job stops until then. */
			throttledUntil?: number;
			/** A failed gate write stops the job after the dispatcher validates this receipt. */
			pendingHold?: number;
	  })
	| { kind: "stop"; end: StopFileJob };

/** Keep the observed deadline for fenced local recovery, never a new POST. */
export class UploadHoldWriteError extends Error {
	constructor(
		readonly end: StopFileJob,
		cause: unknown,
	) {
		super("Upload hold write failed.", { cause });
	}
}

export type UploadContext = UploadEventContext & {
	readonly copy?: ReturnType<typeof draftAttempts>;
	readonly db: Installation;
	readonly owner: string;
	readonly pin: PinPost;
	readonly upload: Upload;
	readonly progress: UploadProgressMap;
	readonly now: () => number;
	readonly random: () => number;
	readonly sleep: Sleep;
	readonly signal?: AbortSignal;
	readonly closing: () => boolean;
	/** The first earlier receipt that has expired by `at` (now by default), if any. */
	readonly expired: (at?: number) => { reason: "expired-link"; slot: number } | undefined;
	/** Records the expired slot's `upload.failed`, so the event names that slot. */
	readonly expiredLink: (slot: number) => void;
};

type BoundaryStop =
	| NanoReadWait
	| { reason: "interrupted" | "signing-key" | "continuation-unconfirmed" }
	| { reason: "expired-link"; slot: number }
	| { reason: "limit" }
	| { reason: "cooldown" | "hold" | "window"; until: number };

/**
 * Upload one file under SPEC-upload-activity §5: wait outside the send lock for any hold,
 * submit cooldown and, on Poyo.ai, room in the window; pin; pass the send boundary; classify the
 * outcome; and retry only the table's retryable rows, with backoff, up to 6 attempts.
 * The first attempt is never a retry. Proven-unsent failures use no retry until 10 minutes after
 * the first try, and an ordinary one after that. Before every attempt, and again under the send
 * lock and at handoff, earlier receipts' expiry, the 90-minute cap and shutdown are rechecked; a
 * wait that would end at or after the cap or an earlier receipt's expiry stops at once instead.
 * Every attempt is recorded in diagnostics.
 */
export async function uploadWithRetries(
	ctx: UploadContext,
	file: {
		position: number;
		stage: StagedMediaDescriptor;
		source: Uint8Array<ArrayBuffer> | (() => Promise<StageChunks>);
	},
): Promise<UploadRun> {
	const { db, owner, id, provider, now, copy } = ctx;
	const { position, stage, source } = file;
	const phases = fileAttemptStore(db, owner);
	const { uploadEndpoint, uploadWindow } = fileProviders[provider];
	const endpoint = uploadEndpoint(stage.mime);
	const bounds = uploadBounds(provider, stage.size);
	let firstTry: number | undefined;
	/** The 90-minute cap: the next attempt starts before this, or the file stops. */
	let capAt = Number.POSITIVE_INFINITY;
	/** Sent attempts: each one is uncertain until a receipt settles it. */
	let sent = 0;
	/** Attempts that reached an outcome, a failed lookup included. */
	let tries = 0;
	/** The retries this file used, as `charge` counts them. */
	let retries = 0;
	let failures = 0;
	let retryAt = 0;
	let waiting: string | undefined;
	let started = false;
	const { judge, event } = createUploadEvents(
		ctx,
		{ position, stage, endpoint, copy: copy?.number },
		() => ({ sent, retries }),
	);
	const stop = (
		end: StopFileJob,
		facts: UploadFacts | null,
		attempt: number | null,
		reason: string,
		detail: Record<string, DetailValue | undefined> = {},
	): UploadRun => {
		event("upload.failed", facts, attempt, {
			reason,
			...(end.outcome && { outcome: end.unsent && !sent ? "unsent" : end.outcome }),
			...detail,
		});
		return { kind: "stop", end };
	};
	if (!endpoint)
		return stop({ stop: "unusable", slot: position }, null, null, "policy", {
			sent: false,
			outcome: "unsent",
		});
	/**
	 * SPEC-upload-activity §5: count one attempt's outcome. The file's first attempt is never a
	 * retry. Every later one uses a retry, except a proven-unsent one until 10 minutes after the
	 * first try. True once this file has used its 5 retries, so it makes at most 6 such attempts.
	 */
	const charge = (wasSent: boolean) => {
		const free = !wasSent && now() < (firstTry ?? now()) + unsentRetryMs;
		const used = tries++ > 0 && !free;
		if (used) retries++;
		copy?.count(used);
		return retries >= sentAttemptLimit - 1;
	};
	/** "Stopped before it was sent" fits only a slot with no sent attempt. */
	const interrupted = (): StopFileJob => (sent > 0 ? {} : { stop: "interrupted", slot: position });
	/** "Could not reach the provider" fits only a slot with no sent attempt too. */
	const unreached = (): StopFileJob => (sent > 0 ? {} : { stop: "destination", slot: position });
	/** Past the 90-minute cap: the slot follows the one terminal rule, keeping its uncertainty. */
	const late = () => stop(interrupted(), null, null, "cap");
	/**
	 * An earlier receipt expired: this file's open record closes with its own outcome, and the
	 * expired slot's own event ends the record.
	 */
	const expiredLink = (slot: number): UploadRun => {
		if (started || failures > 0)
			event("upload.failed", null, null, {
				reason: "expired",
				// A stop between attempts names its file; "never sent" is for an attempt.
				...(sent > 0 && { outcome: "unknown" }),
			});
		ctx.expiredLink(slot);
		return { kind: "stop", end: { stop: "expired-link", slot } };
	};
	/** A stop between attempts: the slot follows the one terminal rule. */
	const lost = () =>
		stop({ stop: "continuation-unconfirmed", slot: position }, null, null, "interrupted");
	const between = (): UploadRun | undefined => {
		if (ctx.closing()) return stop(interrupted(), null, null, "shutdown");
		if (copy?.continuationLost()) return lost();
		const overdue = ctx.expired();
		if (overdue) return expiredLink(overdue.slot);
		if (now() >= capAt) return late();
	};
	const gates = (time: number) =>
		db.use(async (tx) => {
			const hold = await readUploadHold(tx, provider);
			const cooldown = await submitCooldown(tx, provider);
			const window = uploadWindow ? await uploadWindow.next(tx, time) : 0;
			return { hold: Math.max(hold, cooldown), window };
		});
	const wait = async (until: number, kind: "window" | "hold" | "backoff") => {
		ctx.progress.wait(id, {
			position,
			total: stage.size,
			attempt: Math.min(sent + 1, sentAttemptLimit),
			wait: kind,
			until,
		});
		if (kind !== "backoff" && waiting !== `${kind}:${until}`)
			event("upload.waiting", null, null, { wait: kind, retryInMs: Math.max(0, until - now()) });
		waiting = `${kind}:${until}`;
		await ctx.sleep(until - now(), ctx.signal);
	};

	for (;;) {
		const halted = between();
		if (halted) return halted;
		// 1. Wait outside the send lock for any hold, cooldown, the window and the backoff.
		const time = now();
		const gate = await gates(time);
		// The read is asynchronous: recheck before sleeping on its gates or resolving.
		const crossed = between();
		if (crossed) return crossed;
		const until = Math.max(retryAt, gate.hold, gate.window);
		if (copy && !(await copy.needed(Math.max(until, now()))))
			return stop(interrupted(), null, null, "cancelled");
		if (until > time) {
			// A wait that ends at or past the cap, or an earlier receipt's expiry, stops now.
			if (copy?.continuationLost(until)) return lost();
			if (until >= capAt) return late();
			const doomed = ctx.expired(until);
			if (doomed) return expiredLink(doomed.slot);
			await wait(
				until,
				until === gate.hold ? "hold" : until === gate.window ? "window" : "backoff",
			);
			continue;
		}
		const authorized = await phases.canPrepare(id, !!copy);
		const beforePin = between();
		if (beforePin) return beforePin;
		if (!authorized) return stop(interrupted(), null, null, "cancelled");
		// 2. Resolve and pin: the 30-second connect bound starts here.
		if (firstTry === undefined) {
			firstTry = now();
			capAt = firstTry + fileCapMs;
		}
		const facts = createUploadFacts();
		const read = await ctx
			.pin(endpoint, { bounds, facts, now, signal: ctx.signal })
			.catch((error: unknown) => error);
		if (!isTransport(read)) {
			if (ctx.closing()) return stop(interrupted(), facts, null, "shutdown");
			if (copy?.continuationLost()) return lost();
			const dns =
				(read instanceof UploadTransportError && read.failure === "dns") || facts.failure === "dns";
			if (!dns) return stop(unreached(), facts, null, "policy");
			const outcome = transportOutcome("dns", true, false);
			const exhausted = charge(false);
			if (copy && !(await copy.dns(firstTry))) return stop(interrupted(), facts, null, "shutdown");
			if (exhausted) return stop(unreached(), facts, null, "dns", { sent: false });
			if (!copy && !(await phases.dnsBackoff(id, position, now())))
				return stop(interrupted(), facts, null, "shutdown");
			retryAt = now() + backoffMs(++failures, ctx.random);
			event("upload.attempt.failed", facts, null, {
				reason: outcome.reason,
				sent: false,
				retryInMs: retryAt - now(),
			});
			continue;
		}
		const gateStop = between();
		if (gateStop) return gateStop;
		let bytes: Uint8Array<ArrayBuffer> | StageChunks;
		try {
			bytes = typeof source === "function" ? await source() : source;
		} catch (error) {
			const changed = error instanceof ChangedStage;
			return stop(
				changed ? { stop: "stage-changed", slot: position } : interrupted(),
				null,
				null,
				changed ? "stage-changed" : "body-read",
				sent ? { outcome: "unknown" } : { outcome: "unsent", sent: false },
			);
		}
		const disk = bytes instanceof Uint8Array ? undefined : bytes;
		// 3. The send boundary rechecks the hold, cooldown and window under the lock.
		const guard = guardFilePost(read, (): BoundaryStop | undefined => {
			if (ctx.closing()) return { reason: "interrupted" };
			if (copy?.continuationLost()) return { reason: "continuation-unconfirmed" };
			if (copy?.expired(now())) return { reason: "interrupted" };
			return ctx.expired() ?? (now() >= capAt ? { reason: "limit" } : undefined);
		});
		let windowStart: number | null = null;
		let attemptStart = 0;
		let bytesRead = 0;
		const handoff = await fileSendBoundary<UploadOutcome, BoundaryStop>(
			db,
			provider,
			"upload",
			now,
			async (tx, at) => {
				if (ctx.closing()) return { reason: "interrupted" };
				// Without the signing key this upload could never lead to a request.
				if (jobSealsInput(ctx) && !(await availableReviewSignerIn(tx)))
					return { reason: "signing-key" };
				const hold = await readUploadHold(tx, provider);
				if (hold > at) return { reason: "hold", until: hold };
				if (uploadWindow) {
					const next = await uploadWindow.next(tx, at);
					if (next > at) return { reason: "window", until: next };
				}
				const started = await (copy
					? copy.begin(tx, at, firstTry ?? at, tries > 0)
					: startFileUpload(tx, id, owner, position, at));
				if (typeof started === "object") return started;
				if (started === "continuation-unconfirmed") return { reason: started };
				if (!started) return { reason: "interrupted" };
				attemptStart = at;
				if (uploadWindow) windowStart = await uploadWindow.record(tx, at);
			},
			() => {
				const sink = ctx.progress.start(id, {
					position,
					total: stage.size,
					attempt: sent + 1,
				});
				return ctx.upload(provider, ctx.key, stage, bytes, guard.read, {
					onSent: (count) => {
						bytesRead = count;
						sink.onSent(count);
					},
					onProduced: sink.onProduced,
				});
			},
			{
				check: guard.check,
				undo: async (tx, at) => {
					if (copy) await copy.undo(tx, at);
					else await undoFileUpload(tx, id, owner, position, at);
					if (uploadWindow && windowStart !== null) await uploadWindow.undo(tx, windowStart, at);
				},
			},
		).catch(async (error) => {
			await disk?.close().catch(() => {});
			throw error;
		});
		if (handoff.stop) {
			copy?.refused();
			await disk?.close().catch(() => {});
			const reason = handoff.stop.reason;
			// A gate that closed meanwhile is a wait, and the next attempt pins afresh.
			if (reason === "cooldown" || reason === "hold" || reason === "window") continue;
			if (reason === "destination") continue;
			if (reason === "parent-read") {
				if (await awaitNanoRead(handoff.stop, now, ctx.signal, capAt)) continue;
				// Reconcile every dependent before attributing the stop to this copy.
				// A later reused receipt may have expired while the parent was busy.
				if (copy && !(await copy.needed(now())))
					return stop(interrupted(), null, null, "cancelled");
				return between() ?? lost();
			}
			if (reason === "continuation-unconfirmed") return lost();
			if (reason === "limit") return late();
			if (reason === "expired-link") return expiredLink(handoff.stop.slot);
			return stop(interrupted(), null, null, reason === "signing-key" ? "interrupted" : "shutdown");
		}
		const attempt = sent + 1;
		if (!started) {
			started = true;
			event("upload.started", null, attempt, { requestStartedAt: facts.requestStartedAt });
		}
		const outcome = await drain(
			handoff.receipt.catch(() => ({ kind: "unknown" }) as const),
			ctx.signal,
		);
		const unsafe = judge(facts);
		const unsent =
			(outcome.kind === "unknown" || outcome.kind === "stage-changed") && outcome.sent === false;
		if (!unsent) sent = attempt;
		const spent = charge(!unsent);
		// Every response may carry a hold, even on a file's final attempt.
		const hold =
			facts.status !== null
				? uploadHold(
						provider,
						{
							status: facts.status,
							reason: outcome.kind === "unknown" ? outcome.reason : undefined,
							headers: facts.headers,
						},
						now(),
					)
				: null;
		const detail = {
			bytesRead,
			retryAfterMs: hold?.retryAfterMs ?? undefined,
		};
		let pendingHold: number | undefined;
		const holdUntil = hold?.until;
		if (holdUntil) {
			try {
				await db.use((tx) => recordUploadHold(tx, provider, holdUntil));
			} catch {
				// Stop after classifying this attempt. Settlement saves the deadline with its outcome.
				pendingHold = holdUntil;
			}
		}
		if (outcome.kind === "stage-changed")
			return stop(
				{
					stop: "stage-changed",
					pendingHold,
					slot: position,
					outcome: "unknown",
					unsent,
					windowStart,
					attemptStart,
				},
				facts,
				unsent ? null : attempt,
				"stage-changed",
				{ ...detail, ...(unsent && { sent: false }) },
			);
		if (outcome.kind === "ready") {
			return {
				...outcome,
				pendingHold,
				...(hold?.throttled && hold.until !== null && { throttledUntil: hold.until }),
				unsafe,
				verdict: {
					succeeded: () =>
						event("upload.succeeded", facts, attempt, { ...detail, outcome: "stored" }),
					failed: (reason) =>
						event("upload.failed", facts, attempt, { ...detail, outcome: "unusable", reason }),
				},
			};
		}
		if (outcome.kind === "rejected")
			return stop(
				{ outcome: "rejected", rejection: outcome.reason, pendingHold },
				facts,
				attempt,
				outcome.reason,
				detail,
			);
		if (outcome.kind === "stored") {
			const stopReason = outcome.reason === "expired-link" ? "expired-link" : "unusable";
			return stop(
				{ outcome: "unusable", stop: stopReason, slot: position, pendingHold },
				facts,
				attempt,
				outcome.reason === "expired-link" ? "expired" : "unusable",
				detail,
			);
		}
		const reason = outcome.reason ?? "reset";
		const end = now();
		const failed: StopFileJob = {
			outcome: "unknown",
			pendingHold,
			unsent,
			windowStart,
			attemptStart,
		};
		const numbered = unsent ? null : attempt;
		const sentDetail = { ...detail, sent: unsent ? false : undefined };
		if (pendingHold !== undefined) return stop(failed, facts, numbered, reason, sentDetail);
		// A stop: no retry for this row, shutdown, a throttle past 10 minutes, or no retry left.
		if (!outcome.retry || ctx.closing())
			return stop(
				{ ...failed, ...(ctx.closing() && interrupted()) },
				facts,
				numbered,
				ctx.closing() ? "shutdown" : reason,
				sentDetail,
			);
		if (hold?.throttled)
			return stop(
				{ ...failed, stop: "cooldown", slot: position, until: hold.until },
				facts,
				numbered,
				"throttled",
				sentDetail,
			);
		if (spent)
			return stop(
				unsent ? { ...failed, ...unreached() } : failed,
				facts,
				numbered,
				reason,
				sentDetail,
			);
		if (
			!(await (copy
				? copy.retry(unsent, end, windowStart)
				: phases.retrying(id, position, {
						uncertain: !unsent,
						start: attemptStart,
						end,
						windowStart,
					})))
		)
			return stop(interrupted(), facts, numbered, "shutdown", sentDetail);
		retryAt = end + backoffMs(++failures, ctx.random);
		const next = Math.max(retryAt, hold?.until ?? 0);
		event("upload.attempt.failed", facts, numbered, {
			...sentDetail,
			reason,
			retryInMs: next - end,
		});
	}
}

const isTransport = (value: unknown): value is CheckFetch => typeof value === "function";

/** Settle a receipt, or `unknown` once the shutdown's drain bound has passed. */
function drain(receipt: Promise<UploadOutcome>, signal?: AbortSignal) {
	if (!signal) return receipt;
	return new Promise<UploadOutcome>((resolve) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = () => {
			timer = setTimeout(
				() => resolve({ kind: "unknown", row: 12, retry: false, reason: "shutdown" }),
				shutdownDrainMs,
			);
		};
		if (signal.aborted) late();
		else signal.addEventListener("abort", late, { once: true });
		void receipt.then((outcome) => {
			clearTimeout(timer);
			signal.removeEventListener("abort", late);
			resolve(outcome);
		});
	});
}
