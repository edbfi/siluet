import { sumAmounts } from "../../../shared/pricing/decimal";
import { hasCorrelation, type ImageJob, isVideoJob } from "../../db/image-job-store";
import { decimalText, type TaskBilling } from "../../providers/image-job";

export function storedBilling(
	job: Pick<ImageJob, "billing" | "business_id"> &
		(Pick<ImageJob, "video_terms"> | { video: number }),
): BillingEvidence | null {
	if (!job.billing) return null;
	const billing = JSON.parse(job.billing) as BillingEvidence;
	if (!hasCorrelation(job) && (billing.status === "settled" || billing.status === "refunded")) {
		if (billing.credits === null || billing.usd === null) {
			// A video can settle in one unit even without a business ID. Images and refunds need both.
			const partialVideo =
				billing.status === "settled" &&
				("video" in job ? job.video : isVideoJob(job)) &&
				(billing.credits ?? billing.usd) !== null;
			return partialVideo ? billing : { status: "unknown" };
		}
		if (
			billing.status === "refunded" &&
			(/[1-9]/.test(billing.credits) || /[1-9]/.test(billing.usd))
		)
			return { status: "conflicting" };
	}
	return billing;
}

// Only a partial video settlement can carry earlier evidence in its missing unit.
// This bounded decimal is used only to check conflicts and retain the reported credit subtotal.
export type BillingEvidence = TaskBilling & { otherUnitAmount?: string };

export function displayedBilling(billing: BillingEvidence | null): TaskBilling | null {
	if (!billing) return null;
	const { otherUnitAmount: _, ...reported } = billing;
	return reported;
}

function observedAmounts(billing: TaskBilling | null) {
	if (billing?.status !== "settled" && billing?.status !== "refunded") return null;
	const credits = billing.credits === null ? null : sumAmounts([billing.credits]);
	const usd = billing.usd === null ? null : sumAmounts([billing.usd]);
	if (credits === null && usd === null) return null;
	if (billing.status === "refunded" && (credits !== "0" || usd !== "0")) return null;
	return { status: billing.status, credits, usd };
}

function completeAmount(billing: TaskBilling | null) {
	const amounts = observedAmounts(billing);
	if (!amounts || amounts.credits === null || amounts.usd === null) return null;
	return { credits: amounts.credits, usd: amounts.usd };
}

function comparisonAmounts(billing: BillingEvidence | null) {
	const amounts = observedAmounts(billing);
	const other = decimalText(billing?.otherUnitAmount);
	if (!amounts || other === null) return amounts;
	return { ...amounts, credits: amounts.credits ?? other, usd: amounts.usd ?? other };
}

/** History totals one unit. A later USD-only read cannot erase settled video credits. */
export function historyCredits(billing: BillingEvidence | null, video: number) {
	if (billing?.status === "reported") return billing.credits;
	if (video && billing?.status === "settled") return comparisonAmounts(billing)?.credits ?? null;
	return completeAmount(billing)?.credits ?? null;
}

function mergeAmounts(
	last: BillingEvidence | null,
	current: BillingEvidence | null,
): BillingEvidence | null {
	if (current?.status === "pending" && (last?.status === "settled" || last?.status === "refunded"))
		return last;
	if (!current || current.status === "unknown") return last ?? current;
	if (last?.status === "conflicting") return last;
	const a = comparisonAmounts(last);
	const b = comparisonAmounts(current);
	if (!a || !b) return current;
	if (
		a.status !== b.status ||
		(a.credits !== null && b.credits !== null && a.credits !== b.credits) ||
		(a.usd !== null && b.usd !== null && a.usd !== b.usd)
	)
		return { status: "conflicting" };
	if (current.status === "settled" && (current.credits === null || current.usd === null)) {
		// Prefer a coherent observation. Never construct one from two single-unit reads.
		if (completeAmount(last)) return last;
		const other = current.credits === null ? a.credits : a.usd;
		if (other !== null) return { ...current, otherUnitAmount: other };
	}
	return current;
}

export function mergeBilling(
	last: BillingEvidence | null,
	current: BillingEvidence | null,
	terminalConflict = false,
): BillingEvidence | null {
	const merged: BillingEvidence | null = terminalConflict
		? { status: "conflicting" }
		: mergeAmounts(last, current);
	const totalTokens = current?.totalTokens ?? last?.totalTokens;
	return merged && totalTokens !== undefined ? { ...merged, totalTokens } : merged;
}

export function taskSettlement(
	jobs: readonly {
		skipped: ImageJob["skipped"];
		taskId: string | null;
		billing: TaskBilling | null;
	}[],
	closed: boolean,
) {
	const tasks = new Map<string, BillingEvidence | null>();
	let complete = closed;
	for (const job of jobs) {
		if (job.skipped) continue;
		if (!job.taskId) {
			complete = false;
			continue;
		}
		tasks.set(job.taskId, mergeBilling(tasks.get(job.taskId) ?? null, job.billing));
	}
	const amounts = [...tasks.values()].map(completeAmount).filter((amount) => amount !== null);
	complete = complete && amounts.length === tasks.size;
	if (!complete && !amounts.length) return { complete, credits: null, usd: null };
	return {
		complete,
		credits: sumAmounts(amounts.map((a) => a.credits)),
		usd: sumAmounts(amounts.map((a) => a.usd)),
	};
}
