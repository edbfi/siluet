import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import {
	type InventoryKey,
	type InventoryScope,
	type ModelAccess,
	modelAccessAt,
} from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import type { Installation, StudioDatabase } from "../../db/installation";
import { inventoryAccess } from "../../db/inventory-store";
import {
	type Acceptance,
	acceptanceTerms,
	acceptedDisclosure,
	provisionalTokens,
} from "./acceptance";
import { busy, invalid, stale, unavailable } from "./admission/answer";
import type { DraftDispatch } from "./admission/coordinator";
import { checkedDraft } from "./draft-identity";
import {
	accepted,
	draftReview,
	type FileIntent,
	type FileScope,
	fileDraft,
	slotModes,
} from "./draft-review";
import type { DraftTerms } from "./numbered-copies";
import type { FileDispatch } from "./request";
import type { StagedFiles } from "./staged-files";

/** One issuer per queue. A Review binds the same batch and pending copy terms for either medium. */
export function fileReviewIssuer(
	db: Installation,
	mac: (...parts: unknown[]) => string,
	now: () => number,
	batches: DraftDispatch["batches"] | undefined,
) {
	const pendingTokens = provisionalTokens(mac, now);
	const reviewBatch = batches && draftReview(batches, mac);
	function signedFor(scope: FileScope, original: string, categories?: string) {
		const editor = accepted(scope);
		return pendingTokens.finalSignature(
			editor && reviewBatch ? reviewBatch.signature(editor, original) : original,
			categories,
		);
	}
	function boundFor(scope: FileScope, original: string) {
		const editor = accepted(scope);
		const binding = editor && reviewBatch ? reviewBatch.binding(editor, original) : original;
		return scope.whenReady === undefined
			? binding
			: mac("when-ready-accepted-v1", binding, scope.whenReady);
	}
	/** Call inside db.use so current access checks, batch projection and signing stay together. */
	function issuePending(
		scope: FileScope,
		live: { slots: FileDispatch["slots"] },
		intent: FileIntent,
		revision: number,
		setting: CleaningSetting,
		terms: Acceptance,
	) {
		const pending = scope.pending;
		if (!pending) return invalid;
		const editor = scope.batch;
		if (batches && !editor) return stale();
		const input = editor && fileDraft(editor, live.slots, intent, revision, setting);
		if (editor && (!input || !batches || accepted(scope))) return invalid;
		const batch =
			editor && input && batches ? batches.provisional({ ...scope, ...editor }, input) : undefined;
		if (typeof batch === "string") return batch === "busy" ? busy : stale();
		if (batch?.existing) pending.unresolved.push("existing batch");
		const digests = acceptanceTerms(
			mac,
			scope,
			live.slots,
			intent,
			revision,
			setting,
			terms,
			batch?.terms,
		);
		return { batch, ...pendingTokens.issue(scope, live.slots, digests) };
	}
	/** Stage validation and signing can straddle a manual listing check or key replacement. */
	function confirmListing(scope: InventoryScope, key: InventoryKey, access: ModelAccess | null) {
		if (!access) return undefined;
		return async (tx: StudioDatabase) => {
			const snapshot = await inventoryAccess(
				tx,
				{ origin: toapisOrigin, scope, key, readable: access.revision },
				now(),
			);
			const current = modelAccessAt(snapshot, now());
			return (
				current.revision === access.revision &&
				current.state === access.state &&
				current.failure === access.failure &&
				current.checkedAt === access.checkedAt &&
				current.basis === access.basis
			);
		};
	}
	async function issue<T extends { token: string; files: StagedFiles["files"] }>(
		scope: FileScope,
		live: { slots: FileDispatch["slots"] },
		intent: FileIntent,
		revision: number | undefined,
		setting: CleaningSetting,
		modes: Parameters<typeof slotModes>[1],
		terms: Acceptance,
		answer: T,
		beforeIssue?: (tx: StudioDatabase) => Promise<boolean>,
	) {
		if (batches && !scope.batch) return stale();
		async function grant<R>(sign: () => R) {
			if (!scope.batch && !beforeIssue) return sign();
			return db.use(async (tx) => (beforeIssue && !(await beforeIssue(tx)) ? stale() : sign()));
		}
		const pending = scope.pending;
		if (pending) {
			if (revision === undefined) return unavailable;
			const sign = () => issuePending(scope, live, intent, revision, setting, terms);
			const proof = await grant(sign);
			if ("error" in proof) return proof;
			const disclosure = acceptedDisclosure(terms, setting.enabled);
			return {
				...answer,
				...proof,
				...("editDisclosure" in answer
					? { editDisclosure: disclosure }
					: { uploadDisclosure: disclosure }),
				files: answer.files.filter(({ stage }) => !pending.handles.has(stage.handle)) as T["files"],
			};
		}
		function finalize(token: string, batch?: DraftTerms) {
			if (
				revision === undefined ||
				!answer.files.some(({ stage }) => stage.generation !== undefined)
			)
				return token;
			return pendingTokens.final(
				token,
				acceptanceTerms(mac, scope, live.slots, intent, revision, setting, terms, batch),
			);
		}
		if (!scope.batch)
			return grant(() => ({ ...answer, token: finalize(answer.token), batch: undefined }));
		if (!reviewBatch || accepted(scope)) return invalid;
		if (revision === undefined) return unavailable;
		const input = fileDraft(scope.batch, live.slots, intent, revision, setting);
		if (!input) return invalid;
		const draft = checkedDraft(input, slotModes(live.slots, modes));
		const target = { ...scope, ...scope.batch };
		const start = answer.token.lastIndexOf(".") + 1;
		const result = await grant(() => reviewBatch.issue(target, draft, answer.token.slice(start)));
		if (typeof result === "string") return result === "busy" ? busy : stale();
		if ("error" in result) return result;
		return {
			...answer,
			token: finalize(answer.token.slice(0, start) + result.signature, result.batch.terms),
			batch: result.batch,
		};
	}

	return {
		issue,
		issuePending,
		confirmListing,
		signedFor,
		boundFor,
		verifyPending: pendingTokens.verify,
	};
}
