import type { TaskObservation } from "../providers/image-job";
import { type DeliveryFixture, now } from "../services/gallery/original-delivery.fixture";
import { completedPair } from "../services/queue/happywan-pair.fixture";
import { resultLinkStore } from "./job-result-links";

export const observed = now + 6000;

export async function pairLinks(f: DeliveryFixture) {
	const job = await completedPair(f.db);
	const state = { time: observed, enabled: true };
	const clock = () => state.time;
	const store = () => resultLinkStore(f.db, clock, () => state.enabled);
	return {
		job,
		state,
		store,
		record: (reply: TaskObservation, first = false, links = store()) =>
			f.db.use((db) =>
				db.transaction((tx) => links.recordPair(tx, job, reply, clock(), first), {
					behavior: "immediate",
				}),
			),
		metadata: (links = store()) =>
			f.db.use(async (db) => (await links.metadata(db, [job.id])).get(job.id) ?? []),
		disclose: (position: number, role: "primary" | "alternate" = "primary", links = store()) =>
			f.db.use((db) =>
				db.transaction((tx) => links.disclose(tx, job.id, { position, role }), {
					behavior: "immediate",
				}),
			),
	};
}
