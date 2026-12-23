import { sql } from "drizzle-orm";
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

const unconfirmed = { kind: "continuation-unconfirmed" } as const;
const cooldown = (until: number) => ({ kind: "cooldown", until }) as const;
const cadence = pollCadence.toapis;

/** No upload slot or SQL transaction is held while waiting for the ordinary query cadence. */
async function reserve(
	tx: InstallationTransaction,
	context: NanoContext,
	claim: NanoClaim,
	runtime: Runtime,
	deadline: number,
) {
	const grant = await nanoGrantIn(tx, context, claim);
	if (!grant) return unconfirmed;
	const { job, cutoff, reservation } = grant.parent;
	const now = context.now();
	if (runtime.signal.aborted || !isFresh(grant.listedAt, now) || now >= Math.min(cutoff, deadline))
		return unconfirmed;
	const gate = await tx.get<{ until: number }>(
		sql`SELECT query_after AS until FROM provider_gate WHERE provider='toapis'`,
	);
	if (gate && gate.until > now) return cooldown(gate.until);
	const at = Math.max(readAllowedAt(job), await nextProviderStart(tx, "toapis", "query", now));
	if (at >= Math.min(cutoff, deadline)) return unconfirmed;
	if (at > now) return { kind: "wait", ms: at - now } as const;
	if (reservation) return unconfirmed;
	const token = crypto.randomUUID();
	const until = now + statusTimeoutMs + cadence.initial + cadence.jitter;
	if (!(await changeNanoHistory(tx, job, null, { from: null, to: token }))) return unconfirmed;
	await tx.run(
		sql`UPDATE image_job SET read_token=${token},next_read_at=${until} WHERE id=${job.id}`,
	);
	await recordProviderStart(tx, "toapis", "query", now);
	return {
		kind: "read",
		job,
		token,
		started: now,
		listedAt: grant.listedAt,
		cutoff,
		credential: { key: grant.credential.key, origin: toapisOrigin },
	} as const;
}

export async function checkNanoParent(
	installation: Installation,
	context: NanoContext,
	claim: NanoClaim,
	runtime: Runtime,
	deadline: number,
) {
	for (;;) {
		const reserved = await installation.use((db) =>
			db.transaction((tx) => reserve(tx, context, claim, runtime, deadline), {
				behavior: "immediate",
			}),
		);
		if (reserved.kind === "wait") {
			await runtime.wait(reserved.ms, runtime.signal);
			continue;
		}
		if (reserved.kind !== "read") return reserved;
		const { job, token, credential, started } = reserved;
		// The reservation must commit before the GET. If the listing expired during
		// that write, release our unused reservation without recording a failed read.
		const sent = context.now();
		if (
			runtime.signal.aborted ||
			!isFresh(reserved.listedAt, sent) ||
			sent >= Math.min(reserved.cutoff, deadline)
		) {
			await installation.use((db) =>
				db.transaction(
					async (tx) => {
						if (await changeNanoHistory(tx, job, null, { from: token, to: null }))
							await tx.run(
								sql`UPDATE image_job SET read_token=NULL,next_read_at=${job.next_read_at} WHERE id=${job.id} AND read_token=${token}`,
							);
					},
					{ behavior: "immediate" },
				),
			);
			return unconfirmed;
		}
		const reply = await runtime.api.continuation(credential, job.task_id);
		const now = context.now();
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
					return !!(await tx.get(sql`UPDATE image_job SET read_token=NULL,next_read_at=${Math.max(hold, update.nextReadAt)},read_failures=${update.failures}
				WHERE id=${job.id} AND read_token=${token} RETURNING id`));
				},
				{ behavior: "immediate" },
			),
		);
		// Exhausting the query window only delays later reads. Submissions have a separate gate.
		if (reply.kind === "unconfirmed" && (reply.limited || retryAt > now) && hold > now)
			return cooldown(hold);
		if (!current || runtime.signal.aborted || now >= deadline || now - started >= statusTimeoutMs)
			return unconfirmed;
		if (reply.kind === "refused") return { kind: "continuation-refused" } as const;
		return reply.kind === "available" ? ({ kind: "available" } as const) : unconfirmed;
	}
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
	const answer = await checkNanoParent(installation, context, claim, runtime, deadline).catch(
		() => unconfirmed,
	);
	if (answer.kind !== "available")
		return stop(answer.kind, answer.kind === "cooldown" ? answer.until : null);
	const gate = createSubmitGate(installation, context.now, runtime.random);
	const outcome = await gate(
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
				return !!grant && !grant.parent.reservation && !runtime.signal.aborted;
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
					const body = { ...grant.request.body };
					const metadata = body.metadata;
					delete body.metadata;
					body.previous_task_id = grant.parent.job.task_id;
					if (metadata) body.metadata = metadata;
					runtime.sent?.();
					return {
						time,
						receipt: runtime.api.submit(grant.credential.key, { ...grant.request, body }),
					};
				},
				finish: (time) => time,
			},
		},
	);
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
