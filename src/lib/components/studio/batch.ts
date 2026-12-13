import type { LocalCopy } from "../image-studio/local-copy.svelte.ts";
import type { Approval, Provisional, StudioComposer } from "./composer.svelte.ts";

type Permission = {
	position: number;
	copy: number;
	transfer:
		| "first"
		| "share"
		| "expired"
		| "failed"
		| "cancelled"
		| "unreadable"
		| "first-use-only";
};
type Status = "upload" | "replace" | "in-progress" | "stored" | "no-expiry";
export type BatchPlan = {
	terms: { batch: string; revision: number; requiresUploadConsent: boolean; slots: Permission[] };
	position: number;
	status: Status[];
};
export type BatchPreview = {
	expiresIn?: number;
	position: number;
	slots: Permission[];
	status: Status[];
};
export type Editor = ReturnType<StudioComposer["review"]>;
export type BatchReview = { batch?: BatchPlan } & (Provisional | { provisional?: false });
export type Accepted = Approval & { whenReady?: string };

export function reviewSlot(copy: Pick<LocalCopy, "stage" | "pendingSlot">) {
	return copy.stage ? { kind: "file" as const, stage: copy.stage } : copy.pendingSlot;
}
export function queueEnvelope(
	editor: Editor,
	terms: BatchPlan["terms"],
	{ acceptUploadCost, ...flags }: Accepted,
) {
	return { batch: { ...editor, terms, acceptUploadCost }, ...flags };
}

export function changedTerms(categories?: unknown) {
	const names = Array.isArray(categories)
		? categories.filter((name) => typeof name === "string").join(", ")
		: "";
	return names
		? `The final terms differ from what you accepted: ${names}. Check the updated Review before queuing.`
		: "The terms changed. Check the updated Review before queuing.";
}
export function copyLine({ position, copy, transfer }: Permission, status: Status) {
	const slot = `Slot ${position} · Copy ${copy}`;
	switch (status) {
		case "upload":
			return `${slot} · First upload`;
		case "in-progress":
			return `${slot} · Sharing the upload in progress`;
		case "stored":
			return `${slot} · Reusing this upload`;
		case "no-expiry":
			return `${slot} · Reusing this upload · No expiry supplied by ToAPIs`;
		case "replace": {
			const reason =
				transfer === "unreadable"
					? "the provider reported it unusable"
					: transfer === "first-use-only"
						? "only the original job could use it"
						: `the upload ${transfer === "cancelled" ? "was cancelled" : transfer}`;
			return `${slot} · Replaces copy ${copy - 1} because ${reason}.`;
		}
	}
}

type ReviewedSlot = { position: number; stage: { handle: string; deadline: number } };
type Slot = { position: number; handle: string | null };

/** Capture the request before waiting. A pending slot may finish during this round trip. */
export function reviewSlots(
	files: readonly { position: number; copy: Pick<LocalCopy, "stage"> }[],
): Slot[] {
	return files.map(({ position, copy }) => ({ position, handle: copy.stage?.handle ?? null }));
}

export function matchesReview(
	review: BatchReview & { token: string; files?: ReviewedSlot[] },
	editor: Editor | undefined,
	slots: Slot[],
) {
	if (!review?.token) return false;
	if (!editor) return !review.batch && !review.provisional && !slots.length;
	const plan = review.batch;
	const ready = slots.filter((slot) => slot.handle !== null);
	const files = review.files ?? [];
	const provisional = ready.length < slots.length;
	return (
		!!plan &&
		plan.terms.revision === editor.revision &&
		editor.attachments.length === slots.length &&
		plan.terms.slots.length === slots.length &&
		plan.status.length === slots.length &&
		slots.every((slot, i) => plan.terms.slots[i].position === slot.position) &&
		!!review.provisional === provisional &&
		(!review.provisional ||
			(Array.isArray(review.unresolved) && Number.isFinite(review.deadline))) &&
		files.length === ready.length &&
		files.every(
			({ position, stage }, index) =>
				ready[index].position === position &&
				ready[index].handle === stage.handle &&
				Number.isFinite(stage.deadline),
		)
	);
}

/** Current upload contracts are per media kind. Pending positions are an upper bound. */
export function firstUploads(
	files: readonly {
		position: number;
		copy: { stage: { digest: string; size: number; mime: string } | null };
	}[],
) {
	const groups = new Map<string | number, number[]>();
	for (const {
		position,
		copy: { stage },
	} of files) {
		const key = stage ? JSON.stringify([stage.digest, stage.size, stage.mime]) : position;
		const group = groups.get(key);
		if (group) group.push(position);
		else groups.set(key, [position]);
	}
	return [...groups.values()];
}
