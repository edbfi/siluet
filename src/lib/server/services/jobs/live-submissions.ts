// Turso excludes other processes. Share only job IDs across handles and dev reloads.
// A process exit forgets them, so a real crash still allows business-ID recovery.
type Check = "sending" | "withheld";
const key = Symbol.for("siluet.live-task-privacy-checks");
type Checks = Map<string, Map<string, Check>>;
const host = process as typeof process & { [key]?: Checks };
host[key] ??= new Map();
const live = host[key];

export function pendingTaskChecks(installation: string) {
	return Array.from(live.get(installation)?.keys() ?? []);
}

export function awaitingPrivacyHold(installation: string, id: string) {
	return live.get(installation)?.get(id) === "withheld";
}

export function releaseTaskCheck(installation: string, id: string) {
	const jobs = live.get(installation);
	if (jobs?.delete(id) && !jobs.size) live.delete(installation);
}

/** Only the winner of beginDispatch can own this job. */
export function protectSubmission(installation: string, id: string) {
	const jobs = live.get(installation) ?? new Map<string, Check>();
	jobs.set(id, "sending");
	live.set(installation, jobs);
	return {
		withhold() {
			jobs.set(id, "withheld");
		},
		[Symbol.dispose]() {
			if (jobs.get(id) === "sending") releaseTaskCheck(installation, id);
		},
	};
}
