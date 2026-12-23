import { isFresh } from "../../../shared/providers/inventory";
import type { Installation } from "../../db/installation";
import { cancelPairRead } from "../../db/pair-status";
import { recordProviderStart, recordQueryHold, retimeQueryStart } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import {
	currentSeedanceLookup,
	recordSeedanceLookup,
	reserveSeedanceLookup,
	seedanceLookupAccess,
} from "../../db/seedance-pair-lookup";
import { statusTimeoutMs } from "../../providers/image-job";
import { readOfflineSeedancePair } from "../../providers/toapis/video";
import { readInterval } from "./polling";
import { pollCadence } from "./providers/cadence";
import type { queryHolds } from "./query-holds";

type Fixture = {
	enabled: () => boolean;
	now: () => number;
	random: () => number;
	holdQuery: ReturnType<typeof queryHolds>;
	respond: (business: string) => Response | Promise<Response>;
};

// Direct tests only. Never dispatch a submission or read an attached task.
export async function lookupOfflineSeedancePair(
	installation: Installation,
	id: string,
	{ enabled, now, random, holdQuery, respond }: Fixture,
) {
	if (!enabled()) return;
	const credentials = providerStore(installation);
	const token = crypto.randomUUID();
	const cadence = pollCadence.toapis;
	const request = await installation.use(async (db) => {
		const start = now();
		const until = start + statusTimeoutMs + cadence.initial + cadence.jitter;
		const reserved = await db.transaction(
			(tx) => reserveSeedanceLookup(tx, credentials, id, start, token, until, enabled),
			{ behavior: "immediate" },
		);
		if (!reserved) return;
		const refused = new Error("Unsent Seedance lookup");
		return db
			.transaction(
				async (tx) => {
					const current = await currentSeedanceLookup(tx, credentials, reserved, start);
					if (!current) throw refused;
					const allowed = (time: number, floor: number) =>
						enabled() &&
						Number.isSafeInteger(time) &&
						time >= floor &&
						// Leave the full request timeout and minimum cooldown before another reservation.
						time <= until - statusTimeoutMs - cadence.initial &&
						isFresh(current.checkedAt, time);
					const mark = now();
					if (!allowed(mark, start)) throw refused;
					const row = await recordProviderStart(tx, "toapis", "query", mark);
					const sent = now();
					if (!allowed(sent, mark)) throw refused;
					const reply = readOfflineSeedancePair({ ...current, taskId: null }, respond);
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
	const withdrawn = new Error("Seedance lookup withdrawn");
	try {
		await installation.use((db) =>
			db.transaction(
				async (tx) => {
					const time = now();
					if (!Number.isSafeInteger(time) || time < finished || !enabled()) return;
					const result = await recordSeedanceLookup(
						tx,
						credentials,
						request.reserved,
						time,
						reply,
						interval,
					);
					if (!result) return;
					const access = await seedanceLookupAccess(tx, credentials, result, time);
					const end = now();
					if (
						!access ||
						!enabled() ||
						!Number.isSafeInteger(end) ||
						end < time ||
						!isFresh(access.checkedAt, end)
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
