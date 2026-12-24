import type { Installation } from "../../db/installation";
import type { nanoParentIn } from "../../db/nano-continuation";

// Only a live reader can wake another claim. A lost or orphaned reservation
// remains sealed and cannot be bypassed, even after its predicted read time.
const readers = new Map<
	string,
	{ installation: Installation; parent: string; settled: AbortSignal }
>();
export type NanoReadWait = { reason: "parent-read"; settled: AbortSignal; until: number };
export function pendingNanoRead(
	installation: Installation,
	now: number,
	parent: NonNullable<Awaited<ReturnType<typeof nanoParentIn>>>,
	until = Infinity,
): NanoReadWait | undefined {
	const { job, reservation, cutoff } = parent;
	const reader = reservation && reservation === job.read_token && readers.get(reservation);
	if (
		reader &&
		reader.installation === installation &&
		reader.parent === job.id &&
		!reader.settled.aborted &&
		job.next_read_at !== null &&
		now < Math.min(cutoff, job.next_read_at, until)
	)
		return {
			reason: "parent-read",
			settled: reader.settled,
			until: Math.min(until, cutoff, job.next_read_at),
		};
}

export function trackNanoRead(
	token: string,
	installation: Installation,
	parent: string,
	settled: AbortSignal,
) {
	readers.set(token, { installation, parent, settled });
	settled.addEventListener("abort", () => readers.delete(token), { once: true });
}

/** Always re-enter the original transaction and check its gates after waking. */
export async function awaitNanoRead(
	read: NanoReadWait,
	clock: () => number,
	signal?: AbortSignal,
	until = Infinity,
) {
	const remaining = Math.min(read.until, until) - clock();
	if (remaining <= 0 || signal?.aborted) return false;
	const wake = AbortSignal.any([
		read.settled,
		AbortSignal.timeout(remaining),
		...(signal ? [signal] : []),
	]);
	if (!wake.aborted)
		await new Promise<void>((resolve) =>
			wake.addEventListener("abort", () => resolve(), { once: true }),
		);
	return read.settled.aborted && !signal?.aborted;
}
