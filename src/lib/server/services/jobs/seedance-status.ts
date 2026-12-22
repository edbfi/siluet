import type { ImageJob } from "../../db/image-job-store";
import type { Installation, InstallationTransaction, StudioDatabase } from "../../db/installation";
import {
	nextProviderStart,
	queryWindowEnd,
	recordProviderStart,
	recordQueryHold,
	retimeQueryStart,
} from "../../db/provider-gate";
import { currentSeedanceRead } from "../../db/seedance-status";
import { statusTimeoutMs, type TaskObservation } from "../../providers/image-job";
import { readPoyoStatus } from "../../providers/poyo/status";
import { readInterval } from "./polling";
import { pollCadence } from "./providers/cadence";
import type { queryHolds } from "./query-holds";
import type { ProFixture } from "./seedance-submit";

const model = "seedance-1.0-pro";
const hold = statusTimeoutMs + pollCadence.poyo.initial + pollCadence.poyo.jitter;

function protect(db: StudioDatabase, until: number) {
	return db.transaction((tx) => recordQueryHold(tx, "poyo", until), { behavior: "immediate" });
}

// Direct fixture tests only. A sent read keeps its reservation, but never
// commits results, billing or Save work through ordinary status settlement.
export async function readSeedanceTrial(
	{
		installation,
		fixture,
		closed,
		credential,
		now,
		random,
		holdQuery,
	}: {
		installation: Installation;
		fixture: ProFixture;
		closed: () => boolean;
		credential: (
			job: ImageJob,
			tx: InstallationTransaction,
		) => Promise<{ key: string; revision: number; origin?: string } | null>;
		now: () => number;
		random: () => number;
		holdQuery: ReturnType<typeof queryHolds>;
	},
	job: ImageJob,
) {
	const refused = new Error("Trial read refused");
	let pending: { sent: number; reply: Promise<TaskObservation> } | undefined;
	let failure: { error: unknown } | undefined;
	function clock(floor: number) {
		try {
			const at = now();
			if (Number.isSafeInteger(at) && at >= floor) return at;
		} catch {}
		return null;
	}
	function live() {
		return !closed() && fixture.enabled();
	}
	await installation.use(async (db) => {
		try {
			await db.transaction(
				async (tx) => {
					const start = clock(0);
					if (start === null || !live()) return;
					const current = await currentSeedanceRead(tx, job, start);
					if (!current) return;
					let active: Awaited<ReturnType<typeof credential>>;
					try {
						active = await credential(job, tx);
					} catch {
						return;
					}
					if (!active?.key || active.origin !== undefined || active.revision !== job.revision)
						return;
					const mark = clock(start);
					if (
						mark === null ||
						mark >= current.closesAt ||
						!live() ||
						(await nextProviderStart(tx, "poyo", "query", mark)) > mark
					)
						return;
					const until = mark + hold;
					if (!(await current.reserve(until))) return;
					const row = await recordProviderStart(tx, "poyo", "query", mark);
					let sent = mark;
					const request = fixture.request(
						(read) =>
							readPoyoStatus(
								read,
								active.key,
								current.task,
								"video",
								{
									kind: "seedance-pro-text-original",
									model,
									distinctOutput: current.distinctOutput,
								},
								model,
							),
						() => {
							const at = clock(mark);
							if (at === null || at >= current.closesAt || until - at < statusTimeoutMs || !live())
								return false;
							sent = at;
							return true;
						},
					);
					if (!request) throw refused;
					pending = {
						sent,
						reply: request.reply.catch(
							(): TaskObservation => ({ kind: "temporary", retryAfter: null }),
						),
					};
					if (sent > mark) await retimeQueryStart(tx, "poyo", row, sent);
				},
				{ behavior: "immediate" },
			);
		} catch (error) {
			if (!pending) {
				if (error !== refused) throw error;
				return;
			}
			// The read escaped the rolled-back transaction. Try to close the
			// query window before another caller gets this connection.
			failure = { error };
			await protect(db, queryWindowEnd(pending.sent)).catch(() => {});
		}
	});
	if (!pending) return false;
	const observation = await pending.reply;
	const observed = clock(pending.sent) ?? pending.sent;
	const until = holdQuery("poyo", observation, observed, readInterval(job, random));
	if (failure) {
		const deadline = Math.max(queryWindowEnd(pending.sent), until);
		// Surface the failure that lost the reservation, even if this hold fails too.
		await installation.use((db) => protect(db, deadline)).catch(() => {});
		throw failure.error;
	}
	if (until > observed) await installation.use((db) => recordQueryHold(db, "poyo", until));
	return true;
}
