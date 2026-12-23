import { isFresh } from "../../../shared/providers/inventory";
import type { Installation } from "../../db/installation";
import { cancelPairRead } from "../../db/pair-status";
import { recordProviderStart, recordQueryHold, retimeQueryStart } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import {
	currentSeedancePairRead,
	recheckSeedanceRead,
	recordSeedancePairRead,
	reserveSeedancePairRead,
} from "../../db/seedance-pair-lookup";
import { statusTimeoutMs } from "../../providers/image-job";
import { readOfflineSeedancePair } from "../../providers/toapis/video";
import type { seedancePairHandoffs } from "./pair-handoff";
import { readInterval } from "./polling";
import { pollCadence } from "./providers/cadence";
import type { queryHolds } from "./query-holds";

type Fixture = {
	enabled: () => boolean;
	now: () => number;
	random: () => number;
	holdQuery: ReturnType<typeof queryHolds>;
	committed?: ReturnType<typeof seedancePairHandoffs>["committed"];
	respond: (target: string) => Response | Promise<Response>;
};

// Direct tests only. Never resubmit or fall back from task ID to business ID.
export function lookupOfflineSeedancePair(
	installation: Installation,
	id: string,
	fixture: Fixture,
) {
	return readPair(installation, id, "lookup", fixture);
}

export function pollOfflineSeedancePair(installation: Installation, id: string, fixture: Fixture) {
	return readPair(installation, id, "automatic", fixture);
}

async function readPair(
	installation: Installation,
	id: string,
	purpose: "lookup" | "automatic",
	{ enabled, now, random, holdQuery, respond, committed }: Fixture,
) {
	if (!enabled()) return;
	const credentials = providerStore(installation);
	const token = crypto.randomUUID();
	// Reserve before loading the job, allowing for the longer interval on a running video.
	// An actual reply uses the interval for the state at reservation.
	const cadence =
		purpose === "automatic"
			? (pollCadence.toapis.runningVideo ?? pollCadence.toapis)
			: pollCadence.toapis;
	const request = await installation.use(async (db) => {
		const start = now();
		const until = start + statusTimeoutMs + cadence.initial + cadence.jitter;
		const reserved = await db.transaction(
			(tx) => reserveSeedancePairRead(tx, credentials, id, start, token, until, enabled, purpose),
			{ behavior: "immediate" },
		);
		if (!reserved) return;
		const refused = new Error("Unsent Seedance read");
		return db
			.transaction(
				async (tx) => {
					const current = await currentSeedancePairRead(tx, credentials, reserved, start);
					if (!current) throw refused;
					const allowed = (time: number, floor: number) =>
						enabled() &&
						Number.isSafeInteger(time) &&
						time >= floor &&
						(reserved.closesAt === undefined || time < reserved.closesAt) &&
						// Leave the full request timeout and minimum cooldown before another reservation.
						time <= until - statusTimeoutMs - cadence.initial &&
						isFresh(current.checkedAt, time);
					const mark = now();
					if (!allowed(mark, start)) throw refused;
					const row = await recordProviderStart(tx, "toapis", "query", mark);
					const sent = now();
					if (!allowed(sent, mark)) throw refused;
					const reply = readOfflineSeedancePair(current, respond);
					if (sent > mark) await retimeQueryStart(tx, "toapis", row, sent);
					return { sent, reply, reserved };
				},
				{ behavior: "immediate" },
			)
			.catch(async (error) => {
				if (error !== refused) throw error;
				await cancelPairRead(db, reserved.job, token, until);
			});
	});
	if (!request) return;
	// Release the database while the fixture replies. Retain the query hold
	// independently of the job, including on clock or access failure.
	const reply = await request.reply;
	const finished = now();
	const valid = Number.isSafeInteger(finished) && finished >= request.sent;
	const observed = valid ? finished : request.sent;
	const interval = readInterval(request.reserved.job, random);
	const until = holdQuery("toapis", reply, observed, interval);
	if (until > observed) await installation.use((db) => recordQueryHold(db, "toapis", until));
	if (!valid || !enabled()) return;
	const withdrawn = new Error("Seedance read withdrawn");
	try {
		await installation.use(async (db) => {
			const staged = await db.transaction(
				async (tx) => {
					const time = now();
					if (!Number.isSafeInteger(time) || time < finished || !enabled()) return;
					const result = await recordSeedancePairRead(
						tx,
						credentials,
						request.reserved,
						time,
						reply,
						interval,
					);
					if (!result) return;
					const access = await recheckSeedanceRead(tx, credentials, result.row, time);
					const end = now();
					if (
						!access ||
						!enabled() ||
						!Number.isSafeInteger(end) ||
						end < time ||
						!isFresh(access.checkedAt, end)
					)
						throw withdrawn;
					if (result.completion?.armed?.length) return { ...result, latest: end };
				},
				{ behavior: "immediate" },
			);
			// Keep the original observation private. Publish only after commit,
			// before a queued reader can see either staging rank.
			if (staged && enabled())
				committed?.({ ...staged, previous: request.reserved.job, observedAt: finished, reply });
		});
	} catch (error) {
		if (error !== withdrawn) throw error;
	}
}
