import type { ImageJob } from "../../db/image-job-store";
import type { Installation, InstallationTransaction, StudioDatabase } from "../../db/installation";
import {
	nextProviderStart,
	queryWindowEnd,
	recordProviderStart,
	recordQueryHold,
	retimeQueryStart,
} from "../../db/provider-gate";
import { currentSeedanceRead, recordSeedanceStatus } from "../../db/seedance-status";
import { statusTimeoutMs, type TaskObservation } from "../../providers/image-job";
import { readPoyoStatus } from "../../providers/poyo/status";
import { statusUpdate } from "./observation";
import { readInterval } from "./polling";
import { pollCadence } from "./providers/cadence";
import type { queryHolds } from "./query-holds";
import type { ProFixture } from "./seedance-submit";

const model = "seedance-1.0-pro";
const hold = statusTimeoutMs + pollCadence.poyo.initial + pollCadence.poyo.jitter;

function protect(db: StudioDatabase, until: number) {
	return db.transaction((tx) => recordQueryHold(tx, "poyo", until), { behavior: "immediate" });
}

// Direct fixture tests only. Completion needs an atomic first Save, so a
// completed reply keeps the reservation for a later observation.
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
	input: ImageJob,
) {
	const job = Object.freeze({ ...input });
	const refused = new Error("Trial read refused");
	let pending:
		| {
				token: string;
				until: number;
				key: string;
				closesAt: number;
				sent: number;
				reply: Promise<TaskObservation>;
		  }
		| undefined;
	let failure: { error: unknown } | undefined;
	function clock(floor: number) {
		try {
			const at = now();
			if (Number.isSafeInteger(at) && at >= floor) return at;
		} catch {}
		return null;
	}
	async function currentKey(tx: InstallationTransaction) {
		try {
			const active = await credential(job, tx);
			if (active?.key && active.origin === undefined && active.revision === job.revision)
				return active.key;
		} catch {
			return;
		}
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
					const active = await currentKey(tx);
					if (!active) return;
					const mark = clock(start);
					if (
						mark === null ||
						mark >= current.closesAt ||
						!live() ||
						(await nextProviderStart(tx, "poyo", "query", mark)) > mark
					)
						return;
					const until = mark + hold;
					const reservation = await current.reserve(until);
					if (!reservation) return;
					const row = await recordProviderStart(tx, "poyo", "query", mark);
					let sent = mark;
					const request = fixture.request(
						(read) =>
							readPoyoStatus(
								read,
								active,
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
						...reservation,
						key: active,
						closesAt: current.closesAt,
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
	const observed = clock(pending.sent);
	const holdAt = observed ?? pending.sent;
	const interval = readInterval(job, random);
	const until = holdQuery("poyo", observation, holdAt, interval);
	if (failure) {
		const deadline = Math.max(queryWindowEnd(pending.sent), until);
		// Surface the failure that lost the reservation, even if this hold fails too.
		await installation.use((db) => protect(db, deadline)).catch(() => {});
		throw failure.error;
	}
	if (until > holdAt) await installation.use((db) => recordQueryHold(db, "poyo", until));
	if (
		observed === null ||
		!live() ||
		(observation.kind === "observed" && observation.state === "completed")
	)
		return true;
	const read = pending;
	const { update } = statusUpdate(job, observation, observed, interval, read.closesAt);
	try {
		await installation.use((db) =>
			db.transaction(
				async (tx) => {
					const start = clock(observed);
					if (start === null || !live()) return;
					const active = await currentKey(tx);
					const mark = clock(start);
					if (!active || active !== read.key || mark === null || !live()) return;
					if (await recordSeedanceStatus(tx, job, read, observed, update)) {
						if (clock(mark) === null || !live()) throw refused;
					}
				},
				{ behavior: "immediate" },
			),
		);
	} catch (error) {
		if (error !== refused) throw error;
	}
	return true;
}
