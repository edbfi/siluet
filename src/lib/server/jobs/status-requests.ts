import { type Driver, type DriverContext, ProviderError } from "../../core/driver";
import type { Diagnostics } from "../diagnostics";
import { driverContext } from "../driver-context";
import type { Network } from "../net/network";
import type { ProviderKeys } from "../provider-keys";
import { holdStarts, takeStart } from "../rate-limits";
import type { Storage } from "../storage/storage";
import type { KeyRefusals } from "./key-refusals";
import { changeJob, type Job } from "./table";

type Reply<T> =
	| { outcome: "answered"; answer: T; key: string }
	| { outcome: "no-key" | "unauthorized" | "unavailable" };

/** Checks, lookups and charges share one limit. Only a task that still runs can delay locking. */
export function createStatusRequests({
	storage,
	keys,
	refusals,
	diagnostics,
	network,
	now,
	signal,
}: {
	storage: Storage;
	keys: Pick<ProviderKeys, "credential">;
	refusals: Pick<KeyRefusals, "note">;
	diagnostics: Diagnostics;
	network?: Network;
	now: () => number;
	signal: AbortSignal;
}) {
	/** Null when the job has already been put off or the studio is stopping. */
	return async function status<T>(
		job: Job,
		driver: Driver,
		purpose: "task" | "charge",
		ask: (context: DriverContext) => Promise<T>,
	): Promise<Reply<T> | null> {
		const credential = await keys.credential(driver.id);
		if (!credential) return { outcome: "no-key" };
		const field = purpose === "task" ? "actAt" : "chargeAt";
		const lane = { provider: driver.id, kind: "status" } as const;
		const taken = await storage.transaction(async (tx) => {
			const start = await takeStart(tx, lane, driver.limits.status, now());
			if (!start.taken) await changeJob(tx, job.id, [job.state], { [field]: start.retryAt });
			return start.taken;
		});
		if (!taken) return null;

		const { key, revision } = credential;
		try {
			const answer = await ask(
				driverContext(driver, { key, signal, network, diagnostics, job: job.id }),
			);
			if (purpose === "task") refusals.note(job.id, revision, false);
			return { outcome: "answered", answer, key };
		} catch (error) {
			if (signal.aborted) return null;
			if (error instanceof ProviderError && error.reason === "throttled")
				await storage.transaction((tx) =>
					holdStarts(tx, lane, now() + (error.retryAfterMs ?? driver.limits.status.perMs)),
				);
			if (error instanceof ProviderError && error.reason === "unauthorized") {
				if (purpose === "task") refusals.note(job.id, revision, true);
				return { outcome: "unauthorized" };
			}
			return { outcome: "unavailable" };
		}
	};
}
export type StatusRequests = ReturnType<typeof createStatusRequests>;
