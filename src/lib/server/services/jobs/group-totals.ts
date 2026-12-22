import type { GroupTotals, HistoryPhase } from "../../../shared/jobs/history";
import { sumAmounts } from "../../../shared/pricing/decimal";
import type { PriceEstimate } from "../../../shared/pricing/estimate";
import type { StudioDatabase } from "../../db/installation";
import {
	type AmountRow,
	type HistoryGroup,
	type HistoryState,
	memberAmounts,
	memberPairs,
	uploadCount,
} from "../../db/job-overview";
import { nextCheckAt, readsInSpan } from "../../db/status-cycle";
import { historyCredits, mergeBilling, storedBilling } from "./settlement";

export async function groupTotals(
	tx: StudioDatabase,
	group: HistoryGroup,
	state: HistoryState,
): Promise<GroupTotals> {
	const counts: Record<HistoryPhase, number> = {
		queued: 0,
		uploading: 0,
		submitting: 0,
		tracking: 0,
		resting: 0,
		manual: 0,
		saving: 0,
		saved: 0,
		"partly saved": 0,
		completed: 0,
		failed: 0,
		rejected: 0,
		unsent: 0,
		uncertain: 0,
		paused: 0,
	};
	let total = 0;
	let verifying = false;
	let checksResumeAt: number | null = null;
	let pausedSaveExpiresAt: number | undefined;
	let reported: string | null = null;
	let estimate: string | null = null;
	let unknown = 0;
	let maximum = false;
	let toapis = false;
	let prior: AmountRow | undefined;
	function charge(row: AmountRow) {
		const billing = storedBilling(row);
		const credits = historyCredits(billing, row.video);
		if (credits !== null) {
			reported = sumAmounts([reported ?? "0", credits]);
			return;
		}
		const quote = JSON.parse(row.quote) as PriceEstimate;
		if (
			row.state === "unknown" ||
			billing?.status === "conflicting" ||
			(quote.status !== "known" && quote.status !== "maximum")
		)
			unknown++;
		else {
			estimate = sumAmounts([estimate ?? "0", quote.perRequest]);
			maximum ||= quote.status === "maximum";
		}
	}
	const pairs = await memberPairs(tx, group, state);
	for await (const row of memberAmounts(tx, group, state)) {
		total++;
		verifying ||= !!row.verifying;
		const pair = pairs?.get(row.job_id);
		let phase = pair?.phase ?? row.phase;
		if (pair) {
			if (pair.resumeAt !== null)
				checksResumeAt = Math.min(checksResumeAt ?? pair.resumeAt, pair.resumeAt);
		} else if (phase === "tracking") {
			const span = {
				d0: row.deadline,
				provider: row.provider,
				acknowledgedAt: row.submission_recorded_at,
				expiresAt: row.expires_at,
			};
			if (!readsInSpan(span, row.next_read_at, state.now)) {
				const next = nextCheckAt(span, row.next_read_at, state.now, 0);
				phase = next === null ? "manual" : "resting";
				if (next !== null) checksResumeAt = Math.min(checksResumeAt ?? next, next);
			}
		}
		if (
			phase === "paused" &&
			row.state === "completed" &&
			row.expires_at !== null &&
			row.expires_at > state.now
		)
			pausedSaveExpiresAt = Math.min(pausedSaveExpiresAt ?? row.expires_at, row.expires_at);
		counts[phase]++;
		toapis = row.provider === "toapis";
		if (row.phase === "unsent" || row.skipped) continue;
		if (!row.task_id) {
			// A ToAPIs rejection is a sent request without settlement evidence.
			if (row.state === "rejected") {
				if (toapis) unknown++;
			} else charge(row);
			continue;
		}
		if (prior) {
			if (prior.task_id !== row.task_id) charge(prior);
			else {
				const merged = mergeBilling(storedBilling(prior), storedBilling(row));
				row.billing = merged ? JSON.stringify(merged) : null;
			}
		}
		prior = row;
	}
	if (prior) charge(prior);
	// Poyo.ai prices the operation. ToAPIs provides no separate settlement
	// evidence for uploads, so count each numbered copy only once.
	const unknownUploads = toapis ? await uploadCount(tx, group) : 0;
	const credits =
		reported === null ? estimate : estimate === null ? reported : sumAmounts([reported, estimate]);
	const basis =
		estimate === null
			? reported === null
				? "none"
				: "reported"
			: reported === null
				? "estimate"
				: "part-estimate";
	return {
		total,
		counts,
		...(verifying && { verifying }),
		checksResumeAt,
		...(pausedSaveExpiresAt !== undefined && { pausedSaveExpiresAt }),
		...(pairs?.size && { timedPairs: true as const }),
		cost: {
			credits,
			reported,
			estimate,
			maximum,
			basis,
			unknown,
			unknownUploads,
			subtotal: unknown > 0 || unknownUploads > 0,
		},
	};
}
