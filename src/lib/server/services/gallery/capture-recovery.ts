import { captureDiskFull } from "./capture";

type PendingCapture = {
	cleanup?: () => Promise<void>;
	claim?: { token: string; disk: boolean; settle(disk: boolean): Promise<void> };
	settleAt?: number;
};

/** A partial file and its Save claim can outlive a transfer slot independently.
 * A late quota error must still stop automatic downloads. */
export function captureRecovery(now: () => number, delay: number) {
	const pending = new Map<string, PendingCapture>();

	async function settle(id: string, entry: PendingCapture, closing = false) {
		const { claim } = entry;
		if (entry.cleanup) {
			try {
				await entry.cleanup();
				entry.cleanup = undefined;
			} catch (error) {
				if (claim && captureDiskFull(error)) claim.disk = true;
			}
		}
		// At shutdown this is the last cleanup attempt. Leave any remaining
		// file charged for startup, but settle the claim before leaving.
		if (claim && (!entry.cleanup || claim.disk || closing)) {
			// A busy worker can wake repeatedly. Only shutdown retries the write early.
			if (!closing && entry.settleAt !== undefined && entry.settleAt > now()) return entry.settleAt;
			try {
				await claim.settle(claim.disk);
				entry.claim = undefined;
			} catch (error) {
				if (captureDiskFull(error)) claim.disk = true;
				entry.settleAt = now() + delay;
				return entry.settleAt;
			}
		}
		if (entry.cleanup) return now() + delay;
		pending.delete(id);
	}

	return {
		has: (id: string) => pending.has(id),
		keep(id: string, entry: PendingCapture) {
			pending.set(id, entry);
		},
		tokens() {
			return [...pending.values()].flatMap(({ claim }) => (claim ? [claim.token] : []));
		},
		async retry(active: ReadonlyMap<string, unknown>, waiting: number[]) {
			const cleaning = new Set<string>();
			for (const [id, entry] of pending) {
				if (active.has(id)) continue;
				const next = await settle(id, entry);
				if (next !== undefined) {
					cleaning.add(id);
					waiting.push(next);
				}
			}
			return cleaning;
		},
		async close() {
			for (const [id, entry] of pending) await settle(id, entry, true);
		},
	};
}
