import { type Driver, ProviderError } from "../../core/driver";
import type { Diagnostics } from "../diagnostics";
import { driverContext } from "../driver-context";
import type { Network } from "../net/network";
import { holdStarts, takeStart } from "../rate-limits";
import type { Storage } from "../storage/storage";
import { changeJob, type Job } from "./table";

/** Questions to a provider about its tasks. Checks, lookups and charges share one limit. */
export function createStatusRequests({
	storage,
	diagnostics,
	network,
	now,
	signal,
}: {
	storage: Storage;
	diagnostics: Diagnostics;
	network?: Network;
	now: () => number;
	signal: AbortSignal;
}) {
	return {
		/** Take a start for a status check, or put the job off until one is free. */
		async mayCheck(driver: Driver, job: Job, field: "actAt" | "chargeAt" = "actAt") {
			return storage.transaction(async (tx) => {
				const lane = { provider: driver.id, kind: "status" } as const;
				const start = await takeStart(tx, lane, driver.limits.status, now());
				if (!start.taken) await changeJob(tx, job.id, [job.state], { [field]: start.retryAt });
				return start.taken;
			});
		},
		contextFor: (driver: Driver, key: string, job: Job) =>
			driverContext(driver, { key, signal, network, diagnostics, job: job.id }),
		/** Ask nothing for a while if this error says that the provider wants that. */
		slowDown: (driver: Driver, error: unknown) =>
			error instanceof ProviderError && error.reason === "throttled"
				? storage.transaction((tx) =>
						holdStarts(
							tx,
							{ provider: driver.id, kind: "status" },
							now() + (error.retryAfterMs ?? driver.limits.status.perMs),
						),
					)
				: undefined,
	};
}
export type StatusRequests = ReturnType<typeof createStatusRequests>;
