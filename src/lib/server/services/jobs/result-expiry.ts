import { sql } from "drizzle-orm";
import type { Installation } from "../../db/installation";
import { resultLinkStore } from "../../db/job-result-links";
import { scheduleReadTimer } from "./polling";

// Match sweep's two actions. A past cutoff stops being actionable once the last
// ciphertext is gone. Digest history and independent cutoffs still have an end.
async function nextDeadline(installation: Installation) {
	const row = await installation.use((db) =>
		db.get<{ due: number | null }>(sql`SELECT MIN(due) AS due FROM (
			SELECT MIN(end_at) AS due FROM job_result_window
			UNION ALL SELECT MIN(end_at) FROM job_result_cutoff
			UNION ALL SELECT MIN(deadline) FROM job_result_link WHERE ciphertext IS NOT NULL
			UNION ALL SELECT MIN(cutoff) FROM job_result_window w WHERE cutoff IS NOT NULL
				AND EXISTS (SELECT 1 FROM job_result_link l WHERE l.job_id=w.job_id AND l.ciphertext IS NOT NULL)
			UNION ALL SELECT MIN(deadline) FROM job_result_cutoff c
				WHERE EXISTS (SELECT 1 FROM job_result_link l WHERE l.job_id=c.job_id AND l.ciphertext IS NOT NULL)
		)`),
	);
	return row?.due ?? null;
}

const retryMs = 30_000;

export function createResultExpiry(
	installation: Installation,
	now = Date.now,
	schedule = scheduleReadTimer,
) {
	const links = resultLinkStore(installation, now);
	let cancel: (() => void) | undefined;
	let active: Promise<void> | undefined;
	let changed = false;
	let retrying = false;
	let closed = false;

	function retry() {
		retrying = true;
		cancel = schedule(wake, retryMs);
	}

	async function check(sweep: boolean) {
		try {
			const started = sweep ? now() : null;
			if (sweep) await links.sweep();
			while (!closed) {
				// A status commit during the query invalidates its answer.
				changed = false;
				const due = await nextDeadline(installation);
				if (changed) continue;
				if (closed || due === null) return;
				// A sweep that left an already-due record must not spin.
				if (started !== null && due <= started) retry();
				else cancel = schedule(wake, Math.max(0, due - now()));
				return;
			}
		} catch {
			// Disclosure checks its own deadline. Never surface cleanup errors to Save.
			if (!closed) retry();
		} finally {
			active = undefined;
		}
	}

	function wake() {
		retrying = false;
		return refresh(true);
	}

	function refresh(sweep: boolean) {
		if (closed || retrying) return Promise.resolve();
		if (active) {
			changed = true;
			return active;
		}
		cancel?.();
		active = check(sweep);
		return active;
	}

	return {
		start: wake,
		changed: () => refresh(false),
		async close() {
			closed = true;
			cancel?.();
			await active;
		},
	};
}
