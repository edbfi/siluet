import { isFresh } from "../../../shared/providers/inventory";
import type { ImageJob } from "../../db/image-job-store";
import type { Installation, StudioDatabase } from "../../db/installation";
import { resultLinkStore } from "../../db/job-result-links";
import { type RecoverySnapshot, recoverablePair } from "../../db/pair-recovery";
import {
	cancelPairRead,
	currentPairRead,
	recordPairStatus,
	reservePairRead,
} from "../../db/pair-status";
import { statusTimeoutMs } from "../../providers/image-job";
import { readOfflineHappyWanPair } from "../../providers/toapis/video";
import { statusUpdate } from "./observation";
import type { pairHandoffs } from "./pair-handoff";
import { readInterval } from "./polling";
import { pollCadence } from "./providers/cadence";

// Fixture Refresh and explicit restart recovery only. Keep the reservation through handoff, but
// release the database before waiting for a simulated response.
export async function refreshOfflinePair(
	installation: Installation,
	job: ImageJob,
	respond: (taskId: string) => Response | Promise<Response>,
	enabled: () => boolean,
	now: () => number,
	random: () => number,
	access: { since: number; readable: (db: Pick<StudioDatabase, "get">) => Promise<boolean> },
	committed?: ReturnType<typeof pairHandoffs>["committed"],
	recovery?: {
		take: (snapshot: RecoverySnapshot) => boolean;
	},
) {
	const id = job.task_id;
	if (!id || !enabled()) return;
	const token = crypto.randomUUID();
	const cadence = pollCadence.toapis;
	const hold = statusTimeoutMs + cadence.initial + cadence.jitter;
	const request = await installation.use(async (db) => {
		const started = now();
		if (
			!Number.isSafeInteger(started) ||
			started < access.since ||
			job.submission_recorded_at === null ||
			started < job.submission_recorded_at
		)
			return;
		const reserved = await db.transaction(
			(tx) => reservePairRead(tx, job, token, started, hold, enabled, !!recovery),
			{
				behavior: "immediate",
			},
		);
		if (!reserved) return;
		const { snapshot } = reserved;
		return db.transaction(
			async (tx) => {
				const current = await currentPairRead(tx, job, token, started, snapshot);
				const readable = await access.readable(tx);
				const sent = now();
				if (
					current === null ||
					!readable ||
					!enabled() ||
					!Number.isSafeInteger(sent) ||
					sent < started ||
					sent >= started + hold ||
					!isFresh(current, sent) ||
					(recovery &&
						(!snapshot || !recoverablePair(job, snapshot, sent) || !recovery.take(snapshot)))
				) {
					await cancelPairRead(tx, job, token);
					return;
				}
				return { sent, snapshot, reply: readOfflineHappyWanPair(id, respond) };
			},
			{ behavior: "immediate" },
		);
	});
	if (!request) return;
	const observation = await request.reply;
	const finished = now();
	if (!Number.isSafeInteger(finished) || finished < request.sent) return;
	const interval = readInterval(job, random);
	const { update } = statusUpdate(job, observation, finished, interval);
	update.nextReadAt = Math.max(update.nextReadAt, observation.queryAfter ?? 0);
	// Link storage has a private savepoint. Withdrawal of the whole
	// fixture must also roll back status, both intents and their FIFO ranks.
	const withdrawn = new Error("Pair status withdrawn");
	let latest = finished;
	const current = () => {
		const time = now();
		if (!Number.isSafeInteger(time) || time < latest || !enabled()) latest = Infinity;
		else latest = time;
		return latest;
	};
	const links = resultLinkStore(installation, current, () => current() !== Infinity);
	try {
		return await installation.use(async (db) => {
			const result = await db.transaction(
				async (tx) => {
					const time = current();
					if (time === Infinity) return;
					const recorded = await recordPairStatus(
						tx,
						job,
						token,
						time,
						update,
						enabled,
						observation,
						finished,
						links.recordPair,
						request.snapshot && { snapshot: request.snapshot, sent: request.sent },
					);
					if (recorded && !(await access.readable(tx))) throw withdrawn;
					const end = current();
					if (end === Infinity || (recorded && !isFresh(recorded.checkedAt, end))) throw withdrawn;
					return recorded;
				},
				{ behavior: "immediate" },
			);
			// Publish after commit and before a queued worker can inspect either rank.
			if (result && committed && enabled())
				committed({ ...result, previous: job, observedAt: finished, reply: observation, latest });
			return result?.completion?.expiryChanged;
		});
	} catch (error) {
		if (error !== withdrawn) throw error;
	}
}
