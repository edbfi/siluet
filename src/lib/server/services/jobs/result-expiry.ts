import { sql } from "drizzle-orm";
import type { Installation } from "../../db/installation";
import { resultLinkStore } from "../../db/job-result-links";
import { hasFailedWanExclusions, onWanExclusionCleanup } from "../../db/wan-disclosures";
import { scheduleReadTimer } from "./polling";

// Match sweep's two actions. A past cutoff stops being actionable once the last
// ciphertext is gone. Digest history and independent cutoffs still have an end.
// A history that waits for the installation key has no time of its own: any later sweep takes it.
async function nextDeadline(installation: Installation, unread: readonly string[]) {
	const timed = sql`job_id NOT IN (SELECT value FROM json_each(${JSON.stringify(unread)}))`;
	const row = await installation.use((db) =>
		db.get<{ due: number | null }>(sql`SELECT MIN(due) AS due FROM (
			SELECT MIN(end_at) AS due FROM job_result_window WHERE ${timed}
			UNION ALL SELECT MIN(end_at) FROM job_result_cutoff WHERE ${timed}
			UNION ALL SELECT MIN(deadline) FROM job_result_link WHERE ciphertext IS NOT NULL
			UNION ALL SELECT MIN(j.link_expires_at) FROM job_result_link l
				JOIN image_job j ON j.id=l.job_id WHERE l.ciphertext IS NOT NULL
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
	let armedFor = Infinity;
	let exclusionDue = Infinity;
	let unread: readonly string[] = [];

	function arm(due: number) {
		cancel?.();
		armedFor = due;
		cancel = schedule(wake, Math.max(0, due - now()));
	}

	// A failed redirect write changes no SQL deadline. Keep the first retry
	// through later Save failures and status commits, respecting earlier expiry.
	const unsubscribe = onWanExclusionCleanup(installation, (reason) => {
		if (reason === "cutoff") return void refresh(false);
		if (retrying) return;
		exclusionDue = Math.min(exclusionDue, now() + retryMs);
		if (!active && exclusionDue < armedFor) arm(exclusionDue);
	});

	function retry() {
		retrying = true;
		cancel = schedule(wake, retryMs);
	}

	async function check(sweep: boolean) {
		try {
			const started = sweep ? now() : null;
			if (sweep) {
				unread = await links.sweep();
				// A refused cutoff can coexist with successful ordinary cleanup.
				exclusionDue = hasFailedWanExclusions(installation) ? now() + retryMs : Infinity;
			}
			while (!closed) {
				// A status commit during the query invalidates its answer.
				changed = false;
				const due = Math.min((await nextDeadline(installation, unread)) ?? Infinity, exclusionDue);
				if (changed) continue;
				if (closed || due === Infinity) return;
				// A sweep that left an already-due record must not spin.
				if (started !== null && due <= started) retry();
				else arm(due);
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
		cancel = undefined;
		armedFor = Infinity;
		active = check(sweep);
		return active;
	}

	return {
		start: wake,
		changed: () => refresh(false),
		async close() {
			closed = true;
			unsubscribe();
			cancel?.();
			await active;
			await links.drainWanExclusions();
		},
	};
}
