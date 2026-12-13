import type { ProviderId } from "../../../shared/providers/connections";
import type { CopyKey, DraftSlot } from "../../db/draft-batch";
import type { UploadOutcome } from "../../providers/file-upload";
import { receiptUse } from "./receipt";

export type { CopyKey } from "../../db/draft-batch";
export type Receipt = Extract<UploadOutcome, { kind: "ready" }>;
type Replacement = "expired" | "failed" | "cancelled" | "unreadable" | "first-use-only";
type Transfer = "first" | Replacement;
type Permission = { position: number; copy: number; transfer: Transfer | "share" };
export type DraftTerms = {
	batch: string;
	revision: number;
	requiresUploadConsent: boolean;
	slots: readonly Permission[];
};
export type Copy = {
	key: CopyKey;
	provider: ProviderId;
	transfer: Transfer;
	receipt?: Receipt;
	initiator?: string;
	retired?: Replacement;
};

export function retire(copy: Copy, reason: Replacement) {
	copy.receipt = undefined;
	copy.retired = reason;
}

/** A first-use-only receipt stays with its initiator even after a replacement claims. */
export function replacement(copy: Copy, now: number) {
	if (copy.receipt) {
		const use = receiptUse(copy.provider, copy.receipt, now);
		if (use === "expired") retire(copy, use);
		if (use === "first-use-only") return use;
	}
	return copy.retired;
}

/**
 * Review projects one permission per file slot. Queue can keep an earlier permission to
 * transfer the same numbered copy, even if another member has since stored its receipt.
 * It can never promote a share-only waiter to an authorizer.
 */
export function planCopies(
	batch: { id: string; provider: ProviderId; copies: Map<number, Copy> },
	files: readonly { position: number; first: number }[],
	now: number,
	accepted?: DraftTerms,
) {
	const slots: Permission[] = [];
	const status: ("upload" | "replace" | "in-progress" | "stored" | "no-expiry")[] = [];
	const assigned = new Map<number, Copy>();
	const reservations: CopyKey[] = [];
	const authorizes = new Set<number>();
	const assignments: DraftSlot[] = [];
	for (const { position, first } of files) {
		if (first === position) {
			const prior = batch.copies.get(first);
			const reason = prior ? replacement(prior, now) : "first";
			if (prior && !reason) {
				assigned.set(first, prior);
				if (accepted?.slots[slots.length]?.transfer === prior.transfer) authorizes.add(first);
			} else {
				const key = { batch: batch.id, file: first, copy: (prior?.key.copy ?? 0) + 1 };
				assigned.set(first, { key, provider: batch.provider, transfer: reason ?? "first" });
				reservations.push({ ...key });
				authorizes.add(first);
			}
		}
		const current = assigned.get(first);
		if (!current) throw new Error("Missing first slot");
		const { key, transfer, receipt } = current;
		const permission = authorizes.has(first) ? transfer : null;
		assignments.push({
			position,
			file: first,
			copy: key.copy,
			transfer: permission === "first-use-only" ? "first-use" : permission,
		});
		slots.push({ position, copy: key.copy, transfer: permission ?? "share" });
		if (current !== batch.copies.get(first)) status.push(key.copy === 1 ? "upload" : "replace");
		else if (!receipt) status.push("in-progress");
		else status.push(receipt.expiresAt === undefined ? "no-expiry" : "stored");
	}
	return { slots, status, assigned, reservations, assignments, authorizes };
}
