import { isFresh } from "../../../shared/providers/inventory";
import type { ImageJob } from "../../db/image-job-store";
import type { Installation, StudioDatabase } from "../../db/installation";
import {
	cancelPairRead,
	currentPairRead,
	recordPairStatus,
	reservePairRead,
} from "../../db/pair-status";
import { statusTimeoutMs } from "../../providers/image-job";
import { readOfflineHappyWanPair } from "../../providers/toapis/video";
import { statusUpdate } from "./observation";
import { readInterval } from "./polling";
import { pollCadence } from "./providers/cadence";

// Manual fixture reads only. Keep the reservation through handoff, but
// release the database before waiting for a simulated response.
export async function refreshOfflinePair(
	installation: Installation,
	job: ImageJob,
	respond: (taskId: string) => Response | Promise<Response>,
	enabled: () => boolean,
	now: () => number,
	random: () => number,
	access: { since: number; readable: (db: Pick<StudioDatabase, "get">) => Promise<boolean> },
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
		const checkedAt = await db.transaction(
			(tx) => reservePairRead(tx, job, token, started, hold, enabled),
			{
				behavior: "immediate",
			},
		);
		if (checkedAt === null) return;
		return db.transaction(
			async (tx) => {
				const current = await currentPairRead(tx, job, token, started);
				const readable = await access.readable(tx);
				const sent = now();
				if (
					current === null ||
					!readable ||
					!enabled() ||
					!Number.isSafeInteger(sent) ||
					sent < started ||
					sent >= started + hold ||
					!isFresh(current, sent)
				) {
					await cancelPairRead(tx, job, token);
					return;
				}
				return { sent, reply: readOfflineHappyWanPair(id, respond) };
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
	const withdrawn = new Error("Pair status withdrawn");
	try {
		await installation.use((db) =>
			db.transaction(
				async (tx) => {
					const time = now();
					if (!Number.isSafeInteger(time) || time < finished) return;
					const checkedAt = await recordPairStatus(tx, job, token, time, update, enabled);
					if (checkedAt === undefined) return;
					const readable = await access.readable(tx);
					const end = now();
					if (
						!readable ||
						!enabled() ||
						!Number.isSafeInteger(end) ||
						end < time ||
						!isFresh(checkedAt, end)
					)
						throw withdrawn;
				},
				{ behavior: "immediate" },
			),
		);
	} catch (error) {
		if (error !== withdrawn) throw error;
	}
}
