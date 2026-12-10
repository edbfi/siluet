import type { DetailValue } from "../../../shared/diagnostics/event";
import { fileUploadRoutes, type StageDescriptor } from "../../../shared/image-studio/file-edit";
import type { SeedreamProvider } from "../../../shared/image-studio/seedream-options";
import {
	fileAttemptStore,
	type StopFileJob,
	startFileUpload,
	undoFileUpload,
} from "../../db/file-attempt";
import type { Installation } from "../../db/installation";
import {
	nextPoyoUploadStart,
	recordPoyoUploadStart,
	undoPoyoUploadStart,
} from "../../db/poyo-upload-window";
import { readUploadHold, recordUploadHold, submitCooldown } from "../../db/provider-gate";
import type { CheckFetch } from "../../providers/connection-check";
import { guardFilePost } from "../../providers/file-post";
import type { UploadOutcome } from "../../providers/file-upload";
import {
	createUploadFacts,
	type UploadFacts,
	type UploadPostBounds,
	UploadTransportError,
} from "../../providers/upload-post";
import type { RecordInput } from "../diagnostics/redaction";
import { fileSendBoundary } from "./send-boundary";
import type { UploadProgress } from "./transfer";
import {
	backoffMs,
	fileCapMs,
	sentAttemptLimit,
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
	readonly signal?: AbortSignal;
};
export type PinPost = (endpoint: string, bound: number | UploadPin) => Promise<CheckFetch>;
export type Upload = (
	provider: SeedreamProvider,
	key: string,
	file: Pick<StageDescriptor, "mime" | "size">,
	bytes: Uint8Array<ArrayBuffer>,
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
			/** A `Retry-After` over 10 minutes came with the receipt: the job stops until then. */
			throttledUntil?: number;
	  })
	| { kind: "stop"; end: StopFileJob };

export type UploadContext = {
	readonly db: Installation;
	readonly owner: string;
	readonly id: string;
	readonly provider: SeedreamProvider;
	readonly key: string;
	readonly model: string | null;
	readonly files: number;
	readonly pin: PinPost;
	readonly upload: Upload;
	readonly progress: UploadProgressMap;
	readonly record: (event: RecordInput) => void;
	readonly now: () => number;
	readonly random: () => number;
	readonly sleep: Sleep;
	readonly signal?: AbortSignal;
	readonly closing: () => boolean;
	/** The first earlier receipt that has expired by `at` (now by default), if any. */
	readonly expired: (at?: number) => { reason: "expired-link"; slot: number } | undefined;
	/** Records the expired slot's `upload.failed`, so the event names that slot. */
	readonly expiredLink: (slot: number) => void;
	/** Every URL the call holds, so diagnostics can hide it. */
	readonly urls: () => string[];
};

type BoundaryStop =
	| { reason: "interrupted" }
	| { reason: "expired-link"; slot: number }
	| { reason: "limit" }
	| { reason: "cooldown" | "hold" | "window"; until: number };

/**
 * Upload one file under SPEC-upload-activity §5: wait outside the send lock for any hold,
 * submit cooldown and, on Poyo.ai, room in the window; pin; pass the send boundary; classify the
 * outcome; and retry only the table's retryable rows, with backoff, up to 6 attempts.
 * Proven-unsent failures use no retry until 10 minutes after the first try, and an ordinary one
 * after that. Before every attempt, and again under the send lock and at handoff, earlier
 * receipts' expiry, the 90-minute cap and shutdown are rechecked; a wait that would end at or
 * after the cap or an earlier receipt's expiry stops at once instead.
 * Every attempt is recorded in diagnostics.
 */
export async function uploadWithRetries(
	ctx: UploadContext,
	file: { position: number; stage: StageDescriptor; bytes: Uint8Array<ArrayBuffer> },
): Promise<UploadRun> {
	const { db, owner, id, provider, now, record } = ctx;
	const { position, stage, bytes } = file;
	const phases = fileAttemptStore(db, owner);
	const endpoint = fileUploadRoutes[provider];
	const bounds = uploadBounds(provider, bytes.length);
	const base = { position, files: ctx.files, mime: stage.mime, bytes: bytes.length };
	let firstTry: number | undefined;
	/** The 90-minute cap: the next attempt starts before this, or the file stops. */
	let capAt = Number.POSITIVE_INFINITY;
	/** Sent attempts: each one is uncertain until a receipt settles it. */
	let sent = 0;
	/** Proven-unsent failures past the 10-minute window, each using a retry. */
	let lateUnsent = 0;
	let failures = 0;
	let retryAt = 0;
	let waiting: string | undefined;
	let started = false;

	const event = (
		type: string,
		facts: UploadFacts | null,
		attempt: number | null,
		detail: Record<string, DetailValue | undefined>,
	) => {
		const kept: Record<string, DetailValue> = { ...base };
		for (const [name, value] of Object.entries({
			...(facts && {
				resolveMs: facts.resolveMs,
				firstPullMs: facts.firstPullMs,
				sendMs: facts.sendMs,
				receiptMs: facts.receiptMs,
				timeoutMs: facts.timeoutMs,
			}),
			...detail,
			// A terminal event counts the retries this file used: each sent attempt after its
			// first sent one, and each not-sent failure past 10 minutes.
			...((type === "upload.failed" || type === "upload.succeeded") && {
				retriesUsed: Math.min(sentAttemptLimit - 1, sent > 0 ? sent - 1 + lateUnsent : lateUnsent),
			}),
		}))
			if (value !== undefined && value !== null) kept[name] = value;
		const response = facts?.status != null || facts?.headers.has("cf-ray");
		record({
			type,
			provider,
			model: ctx.model,
			ids: { job: id, request: crypto.randomUUID() },
			attempt: attempt === null ? null : { n: attempt, of: sentAttemptLimit },
			http:
				facts && attempt !== null
					? { method: "POST", endpoint, status: facts.status, ms: facts.ms ?? 0 }
					: null,
			detail: kept,
			...(response &&
				facts && {
					response: {
						headers: Object.fromEntries(facts.headers),
						contentType: facts.headers.get("content-type"),
						body: facts.body,
					},
				}),
			// The attempt's own receipt URL is hidden too, whether or not the job can use it.
			sensitive: { credential: ctx.key, urls: [...ctx.urls(), ...receiptUrls(facts?.body)] },
		});
	};
	const stop = (
		end: StopFileJob,
		facts: UploadFacts | null,
		attempt: number | null,
		reason: string,
		detail: Record<string, DetailValue | undefined> = {},
	): UploadRun => {
		event("upload.failed", facts, attempt, {
			reason,
			...(end.outcome && { outcome: end.outcome }),
			...detail,
		});
		return { kind: "stop", end };
	};
	/**
	 * SPEC-upload-activity §5: a proven-unsent failure is free until 10 minutes after the first
	 * try and uses one of the 5 retries after that; true once this file has none left.
	 */
	const spentUnsent = () => {
		if (now() >= (firstTry ?? now()) + unsentRetryMs) lateUnsent++;
		return sent + lateUnsent >= sentAttemptLimit;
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
	const between = (): UploadRun | undefined => {
		if (ctx.closing()) return stop(interrupted(), null, null, "shutdown");
		const overdue = ctx.expired();
		if (overdue) return expiredLink(overdue.slot);
		if (now() >= capAt) return late();
	};
	const gates = (time: number) =>
		db.use(async (tx) => {
			const hold = await readUploadHold(tx, provider);
			const cooldown = await submitCooldown(tx, provider);
			const window = provider === "poyo" ? await nextPoyoUploadStart(tx, time) : 0;
			return { hold: Math.max(hold, cooldown), window };
		});
	const wait = async (until: number, kind: "window" | "hold" | "backoff") => {
		ctx.progress.wait(id, {
			position,
			total: bytes.length,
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
		if (until > time) {
			// A wait that ends at or past the cap, or an earlier receipt's expiry, stops now.
			if (until >= capAt) return late();
			const doomed = ctx.expired(until);
			if (doomed) return expiredLink(doomed.slot);
			await wait(
				until,
				until === gate.hold ? "hold" : until === gate.window ? "window" : "backoff",
			);
			continue;
		}
		// 2. Resolve and pin: the 30-second connect bound starts here.
		if (firstTry === undefined) {
			firstTry = now();
			capAt = firstTry + fileCapMs;
		}
		const facts = createUploadFacts();
		const read = await ctx
			.pin(endpoint, { bounds, facts, signal: ctx.signal })
			.catch((error: unknown) => error);
		if (!isTransport(read)) {
			const dns =
				(read instanceof UploadTransportError && read.failure === "dns") || facts.failure === "dns";
			if (!dns) return stop(unreached(), facts, null, "policy");
			const outcome = transportOutcome("dns", true, false);
			if (spentUnsent()) return stop(unreached(), facts, null, "dns", { sent: false });
			retryAt = now() + backoffMs(++failures, ctx.random);
			event("upload.attempt.failed", facts, null, {
				reason: outcome.reason,
				sent: false,
				retryInMs: retryAt - now(),
			});
			continue;
		}
		// 3. The send boundary rechecks the hold, cooldown and window under the lock.
		const guard = guardFilePost(read, (): BoundaryStop | undefined =>
			ctx.closing()
				? { reason: "interrupted" }
				: (ctx.expired() ?? (now() >= capAt ? { reason: "limit" } : undefined)),
		);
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
				const hold = await readUploadHold(tx, provider);
				if (hold > at) return { reason: "hold", until: hold };
				if (provider === "poyo") {
					const next = await nextPoyoUploadStart(tx, at);
					if (next > at) return { reason: "window", until: next };
				}
				if (!(await startFileUpload(tx, id, owner, position, at))) return { reason: "interrupted" };
				attemptStart = at;
				if (provider === "poyo") windowStart = await recordPoyoUploadStart(tx, at);
			},
			() => {
				const sink = ctx.progress.start(id, {
					position,
					total: bytes.length,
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
					await undoFileUpload(tx, id, owner, position, at);
					if (windowStart !== null) await undoPoyoUploadStart(tx, windowStart, at);
				},
			},
		);
		if (handoff.stop) {
			const reason = handoff.stop.reason;
			// A gate that closed meanwhile is a wait, and the next attempt pins afresh.
			if (reason === "cooldown" || reason === "hold" || reason === "window") continue;
			if (reason === "destination") continue;
			if (reason === "limit") return late();
			if (reason === "expired-link") return expiredLink(handoff.stop.slot);
			return stop(interrupted(), null, null, "shutdown");
		}
		const attempt = sent + 1;
		if (!started) {
			started = true;
			event("upload.started", null, attempt, {});
		}
		const outcome = await drain(
			handoff.receipt.catch(() => ({ kind: "unknown" }) as const),
			ctx.signal,
		);
		const unsent = outcome.kind === "unknown" && outcome.sent === false;
		if (!unsent) sent = attempt;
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
		if (hold?.until) await db.use((tx) => recordUploadHold(tx, provider, hold.until as number));
		const detail = {
			bytesRead,
			retryAfterMs: hold?.retryAfterMs ?? undefined,
		};
		if (outcome.kind === "ready") {
			return {
				...outcome,
				...(hold?.throttled && hold.until !== null && { throttledUntil: hold.until }),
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
				{ outcome: "rejected", rejection: outcome.reason },
				facts,
				attempt,
				outcome.reason,
				detail,
			);
		if (outcome.kind === "stored") {
			const stopReason = outcome.reason === "expired-link" ? "expired-link" : "unusable";
			return stop(
				{ outcome: "unusable", stop: stopReason, slot: position },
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
			unsent,
			windowStart,
			attemptStart,
		};
		const numbered = unsent ? null : attempt;
		const sentDetail = { ...detail, sent: unsent ? false : undefined };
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
		if (unsent ? spentUnsent() : sent + lateUnsent >= sentAttemptLimit)
			return stop(
				unsent ? { ...failed, ...unreached() } : failed,
				facts,
				numbered,
				reason,
				sentDetail,
			);
		if (
			!(await phases.retrying(id, position, {
				uncertain: !unsent,
				start: attemptStart,
				end,
				windowStart,
			}))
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

/**
 * Every URL candidate in a response body: each string under a key naming a URL, and each
 * `scheme://` link in any other string, so an unusable, expired or unjudged receipt's link and
 * its query values hide.
 */
function receiptUrls(body: Uint8Array | null | undefined): string[] {
	if (!body?.length) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(body));
	} catch {
		return [];
	}
	const found: string[] = [];
	const walk = (value: unknown, key: string, depth: number) => {
		if (typeof value === "string") {
			if (/url/i.test(key)) found.push(value);
			else found.push(...embeddedLinks(value));
		} else if (value && typeof value === "object" && depth < 8)
			for (const [name, entry] of Object.entries(value)) walk(entry, name, depth + 1);
	};
	walk(parsed, "", 0);
	return found;
}

/** A scheme's start: each one opens a new link, so adjacent links split. */
const schemeStart = /[a-z][a-z\d+.-]*:\/\//giu;
const openers = new Map([
	[")", "("],
	["]", "["],
	["}", "{"],
]);
const count = (text: string, char: string) => text.split(char).length - 1;

/**
 * The `scheme://` links in a receipt's prose, registered as sensitive values only. Each ends at
 * whitespace, a quote, an angle bracket or the next scheme, so neither markup nor an adjacent
 * link joins it, and without trailing sentence punctuation or a closing bracket it does not open.
 */
function embeddedLinks(text: string): string[] {
	const links: string[] = [];
	for (const piece of text.split(/[\s<>"']+/u)) {
		const starts = [...piece.matchAll(schemeStart)].map((match) => match.index);
		for (const [i, from] of starts.entries()) {
			let link = piece.slice(from, starts[i + 1]);
			for (;;) {
				const last = link.at(-1) ?? "";
				const opener = openers.get(last);
				if (/[.,;:!?]/u.test(last) || (opener && count(link, last) > count(link, opener)))
					link = link.slice(0, -1);
				else break;
			}
			if (!link.endsWith("://")) links.push(link);
		}
	}
	return links;
}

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
