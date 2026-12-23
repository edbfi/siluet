import { maxInputPositions, referenceSlotLimit } from "../../../shared/image-studio/references";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { isMuseImage2Edit } from "../../../shared/media-catalog/muse";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import { providerIds } from "../../../shared/providers/connections";
import type { InventoryKey } from "../../../shared/providers/inventory";
import { isRecord } from "../../providers/connection-check";
import { opaqueId } from "../media-staging/opaque-id";
import type { OwnerScope, StageMode } from "../media-staging/stages";
import type { PromptSnapshot } from "../prompts/snapshot";
import type { createDraftBatches, DraftScope } from "./draft-batches";
import type { DraftInput, ResolvedDraft } from "./draft-identity";
import { fileProviders } from "./file-providers";
import type { DraftTerms } from "./numbered-copies";
import type { PendingReview } from "./pending";
import type { DispatchSlot } from "./request";

export type Composer = { composer: string; revision: number; attachments: readonly string[] };
export type AcceptedComposer = Composer & { terms: DraftTerms; acceptUploadCost: boolean };

const transfers = new Set([
	"first",
	"share",
	"cancelled",
	"failed",
	"expired",
	"first-use-only",
	"unreadable",
]);
function validTerms(terms: unknown, editor: Composer): terms is DraftTerms {
	return (
		isRecord(terms) &&
		Object.keys(terms).length === 4 &&
		opaqueId(terms.batch) &&
		terms.revision === editor.revision &&
		typeof terms.requiresUploadConsent === "boolean" &&
		Array.isArray(terms.slots) &&
		terms.slots.length === editor.attachments.length &&
		terms.slots.every(
			(slot: unknown) =>
				isRecord(slot) &&
				Object.keys(slot).length === 3 &&
				typeof slot.position === "number" &&
				Number.isSafeInteger(slot.position) &&
				slot.position >= 1 &&
				slot.position <= maxInputPositions &&
				typeof slot.copy === "number" &&
				Number.isSafeInteger(slot.copy) &&
				slot.copy >= 1 &&
				typeof slot.transfer === "string" &&
				transfers.has(slot.transfer),
		)
	);
}

export function parseComposer(value: unknown, action: "review", key?: unknown): Composer | null;
export function parseComposer(
	value: unknown,
	action: "submit",
	key?: unknown,
): AcceptedComposer | null;
export function parseComposer(
	value: unknown,
	action: "review" | "submit",
	key?: unknown,
): Composer | AcceptedComposer | null;
export function parseComposer(
	value: unknown,
	action: "review" | "submit",
	key?: unknown,
): Composer | AcceptedComposer | null {
	if (!isRecord(value)) return null;
	const { composer, revision, attachments, terms, acceptUploadCost } = value;
	if (
		!opaqueId(composer) ||
		typeof revision !== "number" ||
		!Number.isSafeInteger(revision) ||
		revision < 0 ||
		!Array.isArray(attachments) ||
		attachments.length > referenceSlotLimit(key) ||
		!attachments.every(opaqueId) ||
		(isMuseImage2Edit(key) && new Set(attachments).size !== attachments.length)
	)
		return null;
	const editor = { composer, revision, attachments };
	if (action === "review") return Object.keys(value).length === 3 ? editor : null;
	return Object.keys(value).length === 5 &&
		validTerms(terms, editor) &&
		typeof acceptUploadCost === "boolean"
		? { ...editor, terms, acceptUploadCost }
		: null;
}

export const uploadCostAcceptance = "I accept the unknown cost of the new uploads.";

type Authority = Composer & { terms: DraftTerms };
const authority = ({ composer, revision, attachments, terms }: Authority) =>
	canonicalJson({ composer, revision, attachments, terms });

/** Replace the existing file signature, so dropping the batch cannot turn it into a standalone
 * Review. Progress and the predicted member number can change without altering permission. */
export function draftReview(
	batches: ReturnType<typeof createDraftBatches>,
	mac: (...parts: unknown[]) => string,
) {
	const signature = (editor: Authority, original: string) =>
		mac(
			"draft-review-v1",
			original,
			authority(editor),
			editor.terms.requiresUploadConsent ? uploadCostAcceptance : null,
		);
	return {
		signature,
		binding: (editor: AcceptedComposer, original: string) =>
			mac("draft-accepted-v1", original, authority(editor), editor.acceptUploadCost),
		issue(scope: DraftScope & Composer, draft: ResolvedDraft, original: string) {
			const batch = batches.review(scope, draft);
			if (typeof batch === "string") return batch;
			return { batch, signature: signature({ ...scope, terms: batch.terms }, original) };
		},
	};
}

export type FileScope = OwnerScope & {
	batch?: Composer | AcceptedComposer;
	pending?: PendingReview;
	whenReady?: string;
};
export function accepted(scope: FileScope): AcceptedComposer | undefined {
	return scope.batch && "terms" in scope.batch ? scope.batch : undefined;
}

export type FileIntent = {
	key: InventoryKey;
	contract: string | null;
	snapshot: () => PromptSnapshot;
	roles?: readonly string[];
	mp4Profile?: string;
};
export function fileDraft(
	editor: Composer,
	slots: readonly DispatchSlot[],
	{ key, contract, snapshot, roles, mp4Profile }: FileIntent,
	credentialRevision: number,
	cleaning: CleaningSetting,
): DraftInput | null {
	const { model, route, operation } = key;
	const provider = providerIds.find((id) => id === key.provider);
	if (!provider) return null;
	const { prompt, draft } = snapshot();
	let file = 0;
	const inputs = slots.map((slot, i) => {
		const role = roles?.[i] ?? "reference";
		if (slot.kind === "url") return { ...slot, role };
		const profile =
			slot.stage.mime === "video/mp4"
				? mp4Profile
				: slot.stage.mime === "audio/wav"
					? "wav"
					: "image";
		if (!profile) return null;
		return {
			...slot,
			role,
			attachment: editor.attachments[file++],
			profile,
			uploadContract: fileProviders[provider].uploadContract(slot.stage.mime, profile),
		};
	});
	if (file !== editor.attachments.length || !inputs.every((slot) => slot !== null)) return null;
	return {
		provider,
		model,
		route,
		operation,
		credentialRevision,
		contract,
		prompt: prompt ?? "",
		options: { ...draft.options, ...draft.text },
		cleaning,
		slots: inputs,
	};
}

/** The stage store deduplicates handles, while a batch binds every ordered file slot. */
export function slotModes<T extends StageMode & { descriptor: { handle: string } }>(
	slots: readonly DispatchSlot[],
	reviewed: readonly T[],
) {
	return slots.flatMap((slot) => {
		if (slot.kind === "url") return [];
		const checked = reviewed.find((r) => r.descriptor.handle === slot.stage.handle);
		return checked ? [checked] : [];
	});
}
