import type { SQL } from "drizzle-orm";
import type { HistoryFilter } from "../../../shared/jobs/history";
import { providerStore } from "../../db/provider-store";
import { createActivity } from "../activity/activity";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import type { createJobTracking } from "./tracking";

export type Jobs = ReturnType<typeof createJobTracking>;
export const filters = ["active", "attention", "saved"] satisfies HistoryFilter[];
export const write = (f: DeliveryFixture, query: SQL) => f.db.use((db) => db.run(query));
export const pairActivityReader = (f: DeliveryFixture, jobs: Jobs, time: () => number) =>
	createActivity(
		f.db,
		{ read: () => undefined },
		providerStore(f.db).jobReadability,
		time,
		jobs.pairActivity,
	);
