import { sql, TransactionRollbackError } from "drizzle-orm";
import type { buildToapisDerivedTemplate } from "../../../shared/image-studio/toapis-derived";
import { isFresh } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { imageJobStore, skipImageSend } from "../../db/image-job-store";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { changeNanoHistory } from "../../db/nano-continuation";
import {
	nextProviderStart,
	recordProviderStart,
	recordQueryHold,
	retryTime,
} from "../../db/provider-gate";
import { readAllowedAt } from "../../db/status-cycle";
import { statusTimeoutMs, submitTimeoutMs } from "../../providers/image-job";
import type { createToapisImage } from "../../providers/toapis/image";
import { statusUpdate } from "../jobs/observation";
import { readInterval } from "../jobs/polling";
import { pollCadence } from "../jobs/providers/cadence";
import type { queryHolds } from "../jobs/query-holds";
import { type NanoClaim, type NanoContext, nanoGrantIn } from "./nano-continuation";
import { type NanoReadWait, pendingNanoRead, trackNanoRead } from "./nano-reads";

export { type NanoReadWait, pendingNanoRead } from "./nano-reads";

import { createSubmitGate } from "./submit-gate";

type Runtime = {
	sent?: () => void;
	reserved?: (time: number) => void;
	api: ReturnType<typeof createToapisImage>;
	holdQuery: ReturnType<typeof queryHolds>;
	random: () => number;
	wait: (ms: number, signal: AbortSignal) => Promise<void>;
	signal: AbortSignal;
};

export type NanoGrant = (
	tx: InstallationTransaction,
) => Promise<
	| Pick<NonNullable<Awaited<ReturnType<typeof nanoGrantIn>>>, "parent" | "credential" | "listedAt">
	| undefined
>;
export type NanoPreflight = (
	grant: NanoGrant,
	deadline: number,
	signal: AbortSignal,
) => ReturnType<typeof checkNanoParent>;
const unconfirmed = { kind: "continuation-unconfirmed" } as const;
const cooldown = (until: number) => ({ kind: "cooldown", until }) as const;
const cadence = pollCadence.toapis;
// Leave time for a timed-out reader to commit its outcome and wake its siblings.
export const nanoReadWindow = statusTimeoutMs + cadence.initial + cadence.jitter;

/** Always re-enter the original transaction and check its gates after waking. */
export async function awaitNanoRead(
	read: NanoReadWait,
	clock: () => number,
	signal?: AbortSignal,
	until = Infinity,
) {
	const remaining = Math.min(read.until, until) - clock();
	if (remaining <= 0 || signal?.aborted) return false;
	const wake = AbortSignal.any([
		read.settled,
		AbortSignal.timeout(remaining),
		...(signal ? [signal] : []),
	]);
	if (!wake.aborted)
		await new Promise<void>((resolve) =>
			wake.addEventListener("abort", () => resolve(), { once: true }),
		);
	return read.settled.aborted && !signal?.aborted;
}

/** No upload slot or SQL transaction is held while waiting for the ordinary query cadence. */
async function reserve(
	tx: InstallationTransaction,
	clock: () => number,
	eligible: NanoGrant,
	runtime: Runtime,
	deadline: number,
	token: string,
	installation: Installation,
	settled: AbortSignal,
) {
	const grant = await eligible(tx);
	if (!grant) return unconfirmed;
	const { job, cutoff, reservation } = grant.parent;
	const now = clock();
	if (runtime.signal.aborted || !isFresh(grant.listedAt, now) || now >= Math.min(cutoff, deadline))
		return unconfirmed;
	const gate = await tx.get<{ until: number }>(
		sql`SELECT query_after AS until FROM provider_gate WHERE provider='toapis'`,
	);
	if (gate && gate.until > now) return cooldown(gate.until);
	if (reservation) return pendingNanoRead(installation, now, grant.parent, deadline) ?? unconfirmed;
	const at = Math.max(readAllowedAt(job), await nextProviderStart(tx, "toapis", "query", now));
	if (at >= Math.min(cutoff, deadline)) return unconfirmed;
	if (at > now) return { kind: "wait", ms: at - now } as const;
	const until = now + nanoReadWindow;
	if (!(await changeNanoHistory(tx, job, null, { from: null, to: token }))) return unconfirmed;
	if (
		!(await tx.get(
			sql`UPDATE image_job SET read_token=${token},next_read_at=${until} WHERE id=${job.id} RETURNING id`,
		))
	)
		tx.rollback();
	await recordProviderStart(tx, "toapis", "query", now);
	trackNanoRead(token, installation, job.id, settled);
	return {
		kind: "read",
		job,
		started: now,
		listedAt: grant.listedAt,
		cutoff,
		credential: { key: grant.credential.key, origin: toapisOrigin },
	} as const;
}

export async function checkNanoParent(
	installation: Installation,
	clock: () => number,
	eligible: NanoGrant,
	runtime: Runtime,
	deadline: number,
) {
	const settled = new AbortController();
	const token = crypto.randomUUID();
	try {
		for (;;) {
			const reserved = await installation.use((db) =>
				db.transaction(
					(tx) =>
						reserve(tx, clock, eligible, runtime, deadline, token, installation, settled.signal),
					{
						behavior: "immediate",
					},
				),
			);
			if ("reason" in reserved) {
				if (!(await awaitNanoRead(reserved, clock, runtime.signal))) return unconfirmed;
				continue;
			}
			if (reserved.kind === "wait") {
				await runtime.wait(reserved.ms, runtime.signal);
				continue;
			}
			if (reserved.kind !== "read") return reserved;
			const { job, credential, started } = reserved;
			// The reservation must commit before the GET. If the listing expired during
			// that write, release our unused reservation without recording a failed read.
			const sent = clock();
			if (
				runtime.signal.aborted ||
				!isFresh(reserved.listedAt, sent) ||
				sent >= Math.min(reserved.cutoff, deadline)
			) {
				await installation.use((db) =>
					db.transaction(
						async (tx) => {
							if (
								(await changeNanoHistory(tx, job, null, { from: token, to: null })) &&
								!(await tx.get(
									sql`UPDATE image_job SET read_token=NULL,next_read_at=${job.next_read_at} WHERE id=${job.id} AND read_token=${token} RETURNING id`,
								))
							)
								tx.rollback();
						},
						{ behavior: "immediate" },
					),
				);
				return unconfirmed;
			}
			const reply = await runtime.api.continuation(credential, job.task_id);
			const now = clock();
			const interval = readInterval(job, runtime.random);
			const observation = {
				kind: reply.kind === "unconfirmed" && !reply.readable ? "temporary" : "paused",
				reason: "unknown-status",
				retryAfter: reply.retryAfter,
				limited: reply.limited,
				queryAfter: reply.queryAfter,
			} as const;
			const retryAt = retryTime(reply.retryAfter, now);
			const hold = Math.max(runtime.holdQuery("toapis", observation, now, interval), retryAt);
			if (hold > now) await installation.use((db) => recordQueryHold(db, "toapis", hold));
			const { update } = statusUpdate(job, observation, now, interval);
			const current = await installation.use((db) =>
				db.transaction(
					async (tx) => {
						if (!(await changeNanoHistory(tx, job, reply.expiresAt, { from: token, to: null })))
							return false;
						// Keep the signed reservation if the matching token cannot be released.
						if (
							!(await tx.get(sql`UPDATE image_job SET read_token=NULL,next_read_at=${Math.max(hold, update.nextReadAt)},read_failures=${update.failures}
						WHERE id=${job.id} AND read_token=${token} RETURNING id`))
						)
							tx.rollback();
						return true;
					},
					{ behavior: "immediate" },
				),
			);
			// Exhausting the query window only delays later reads. Submissions have a separate gate.
			if (reply.kind === "unconfirmed" && (reply.limited || retryAt > now) && hold > now)
				return cooldown(hold);
			if (!current || now >= deadline || now - started >= statusTimeoutMs) return unconfirmed;
			if (reply.kind === "refused") return { kind: "continuation-refused" } as const;
			return reply.kind === "available" && !runtime.signal.aborted
				? ({ kind: "available" } as const)
				: unconfirmed;
		}
	} catch (error) {
		if (error instanceof TransactionRollbackError) return unconfirmed;
		throw error;
	} finally {
		settled.abort();
	}
}

/** Insert the verified parent only at handoff, before any metadata. */
export function continuedRequest(
	request: ReturnType<typeof buildToapisDerivedTemplate>,
	task: string,
) {
	const body = { ...request.body };
	const metadata = body.metadata;
	delete body.metadata;
	body.previous_task_id = task;
	if (metadata) body.metadata = metadata;
	return { ...request, body };
}

/** Only the winner of the editor claim can start the preflight or a submission. */
export async function dispatchNano(
	installation: Installation,
	context: NanoContext,
	claim: NanoClaim,
	runtime: Runtime,
) {
	const store = imageJobStore(installation, context.now);
	const started = context.now();
	const deadline = claim.created + submitTimeoutMs;
	if (!(await store.beginDispatch(claim.id, "toapis", started))) return;
	runtime.reserved?.(started);
	const stop = (
		reason: "continuation-unconfirmed" | "continuation-refused" | "cooldown",
		until: number | null = null,
	) =>
		installation.use((db) =>
			db.transaction((tx) => skipImageSend(tx, claim.id, reason, context.now(), until, started), {
				behavior: "immediate",
			}),
		);
	const answer = await checkNanoParent(
		installation,
		context.now,
		(tx) => nanoGrantIn(tx, context, claim),
		runtime,
		deadline,
	).catch(() => unconfirmed);
	if (answer.kind !== "available")
		return stop(answer.kind, answer.kind === "cooldown" ? answer.until : null);
	const gate = createSubmitGate(installation, context.now, runtime.random);
	// Only allowed can request a wait, before any submit reservation or handoff.
	const wait = Symbol();
	const send = async () => {
		let reader: NanoReadWait | undefined;
		return gate(
			"toapis",
			deadline,
			1,
			() => {
				throw new Error("Missing continuation handoff");
			},
			{
				job: claim.id,
				allowed: async (tx) => {
					const grant = await nanoGrantIn(tx, context, claim);
					const time = context.now();
					if (
						!grant ||
						runtime.signal.aborted ||
						!isFresh(grant.listedAt, time) ||
						time >= Math.min(deadline, grant.parent.cutoff)
					)
						return false;
					if (!grant.parent.reservation) return true;
					reader = pendingNanoRead(installation, time, grant.parent, deadline);
					if (reader) throw wait;
					return false;
				},
				blocked: (tx, reason, until) =>
					skipImageSend(
						tx,
						claim.id,
						reason === "cooldown" ? reason : "continuation-unconfirmed",
						context.now(),
						until,
						started,
					),
				offlineHandoff: {
					async verified(db) {
						const grant = await db.transaction((tx) => nanoGrantIn(tx, context, claim));
						const time = context.now();
						if (
							!grant ||
							grant.parent.reservation ||
							runtime.signal.aborted ||
							!isFresh(grant.listedAt, time) ||
							time >= Math.min(deadline, grant.parent.cutoff)
						)
							return null;
						const request = continuedRequest(grant.request, grant.parent.job.task_id);
						runtime.sent?.();
						return {
							time,
							receipt: runtime.api.submit(grant.credential.key, request),
						};
					},
					finish: (time) => time,
				},
			},
		).catch((error: unknown) => {
			if (error === wait && reader) return reader;
			throw error;
		});
	};
	let outcome = await send();
	while ("reason" in outcome) {
		if (
			!(await awaitNanoRead(outcome, context.now, runtime.signal)) ||
			context.now() >= outcome.until
		)
			return stop("continuation-unconfirmed");
		outcome = await send();
	}
	if ("blocked" in outcome) return;
	return store.recordSubmission(
		claim.id,
		outcome.result,
		outcome.finished,
		cadence.initial,
		outcome.retryAt,
		undefined,
		async (tx) =>
			!!(await tx.get(sql`SELECT 1 FROM image_job
		WHERE id=${claim.id} AND binding=${claim.binding} AND contract=${claim.contract} AND dispatch_started_at=${started}`)),
	);
}
