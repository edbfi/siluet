import { pairRemoval } from "../../db/pair-removal";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { originalStorage, stopKey } from "./original-storage";
import type { PairRead } from "./pair-delivery";
import { currentPairFile } from "./pair-detail";

export function pendingPairRemoval(installation: RuntimeInstallation, access: PairRead) {
	const { closing } = runtimeEntry(installation);
	return async (signal: AbortSignal) => {
		const live = () => !signal.aborted && !closing.signal.aborted && access.enabled();
		if (!(signal instanceof AbortSignal) || !live()) return false;
		return (await pairRemoval(installation, live).hasPending()) && live();
	};
}

export function jointRemoval(
	installation: RuntimeInstallation,
	access: PairRead,
	discard: (id: string) => Promise<void>,
	from: "jobs" | "gallery",
) {
	const entry = runtimeEntry(installation);
	const originals = originalStorage(installation);
	return async (
		id: string,
		position: number,
		revision: string,
		mode: "remove-both" | "retry",
		signal: AbortSignal,
	): Promise<"refused" | "pending" | "complete"> => {
		const live = () => !signal.aborted && !entry.closing.signal.aborted && access.enabled();
		if (!(signal instanceof AbortSignal) || !live() || entry.pairRemovals.has(id)) return "refused";
		let complete = false;
		entry.pairRemovals.add(id);
		try {
			const records = pairRemoval(installation, live);
			const intent = await records
				.fence(
					id,
					position,
					revision,
					mode,
					() => {
						// Stop even already-buffered reads before the asynchronous COMMIT.
						for (const reader of entry.pairReaders.get(id) ?? []) reader.abort();
					},
					from === "gallery" ? (file) => currentPairFile(installation, file) : undefined,
				)
				.catch(() => undefined);
			if (!intent) return "refused";
			// The committed hold outlives the request. Never join a worker under use().
			for (const charge of intent.charges)
				if (charge.kind === "transfer")
					entry.pairTransfers.get(`${id}/${stopKey(charge)}`)?.abort();
			const result = await originals
				.jointRemoval(live)
				.finish(id)
				.catch(() => undefined);

			if (!entry.closing.signal.aborted && (result === undefined || result === "quarantined"))
				entry.pairRemovalFailures.add(id);
			else entry.pairRemovalFailures.delete(id);
			complete = result === "complete";
		} finally {
			entry.pairRemovals.delete(id);
		}
		// Record any failed unlink before discard wakes the worker.
		await discard(id);
		return complete ? "complete" : "pending";
	};
}
