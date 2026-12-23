import { createHash } from "node:crypto";
import { fileDispatchLimit } from "../../../shared/activity/activity";
import { isKlingElementKey } from "../../../shared/gallery/kling-image-set";
import { slotLabel } from "../../../shared/image-studio/references";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { isMuseImage2Edit, isMuseImage2EditJob } from "../../../shared/media-catalog/muse";
import { isFlashEditKey } from "../../../shared/media-catalog/registry";
import type { ProviderId } from "../../../shared/providers/connections";
import { seedanceReferenceKind } from "../../../shared/video-studio/seedance-references";
import { contractSources, validFilePositions } from "../../db/file-positions";
import { extensionUploadModel } from "../../providers/toapis/file-edit";
import type { OwnerScope } from "../media-staging/stages";
import { type DraftInput, draftIdentity, type ResolvedDraft } from "./draft-identity";
import {
	type Copy,
	type CopyKey,
	type DraftTerms,
	planCopies,
	type Receipt,
	replacement,
	retire,
} from "./numbered-copies";
import { receiptDestination } from "./receipt";

export type DraftScope = OwnerScope & { composer: string; revision: number };
type Batch = {
	id: string;
	fingerprint: string;
	family: string;
	members: number;
	provider: ProviderId;
	credentialRevision: number;
	files: ReturnType<typeof draftIdentity>["files"];
	copies: Map<number, Copy>;
	/** Mini, Flash edit and extension replacements must not revive any earlier receipt, even after
	 * a failed replacement. Discard retired URLs and keep only batch-local hashes. */
	receiptHashes?: Set<string>;
};
function receiptHash(url: string) {
	return createHash("sha256").update(receiptDestination(url)).digest("hex");
}
type Proposal = Pick<Batch, "id" | "provider" | "credentialRevision" | "family">;
type Composer = OwnerScope & {
	revision: number;
	open?: Batch;
	target?: Batch;
	proposal?: Proposal;
};

function validSlots(draft: DraftInput) {
	const { slots } = draft;
	if (!slots.length) return true;
	if (!validFilePositions(draft, slots.length, slots.filter((slot) => slot.kind === "file").length))
		return false;
	if (isMuseImage2EditJob(draft))
		return isMuseImage2Edit(draft) && slots.every((slot) => slot.role === "reference");
	const roles = contractSources(draft.contract, slots.length, draft.operation);
	if (!roles || !("elementViews" in roles)) return true;
	return (
		isKlingElementKey(draft) && slots.every((slot, i) => slot.role === slotLabel(i + 1, roles))
	);
}

/** A provisional target has no bytes, copies or membership. Only a final Review
 * can turn it into a claimable batch with a verified fingerprint. */
function familyOf({ slots, ...draft }: DraftInput) {
	const ordered = slots.map((slot) =>
		slot.kind === "url"
			? { ...slot, url: slot.url.trim() }
			: {
					kind: slot.kind,
					role: slot.role,
					attachment: slot.attachment,
					profile: slot.profile,
					uploadContract: slot.uploadContract,
				},
	);
	return createHash("sha256")
		.update(canonicalJson({ ...draft, slots: ordered }))
		.digest("hex");
}

const key = ({ owner, session, composer }: DraftScope) =>
	JSON.stringify([owner, session, composer]);

function signedTerms(batch: Proposal, revision: number, slots: DraftTerms["slots"]): DraftTerms {
	return {
		batch: batch.id,
		revision,
		slots,
		requiresUploadConsent:
			batch.provider === "toapis" && slots.some(({ transfer }) => transfer !== "share"),
	};
}

/**
 * One per installation. The caller authenticates the composer, signs terms alongside the
 * resolved request and cost disclosure, and checks exact durable replay before a first claim.
 * Serialize mutations with the fenced membership and stage transaction through commit/abort.
 */
export function createDraftBatches(maxComposers: number, now = Date.now) {
	const composers = new Map<string, Composer>();
	const live = new Map<
		string,
		{ assigned: Map<number, Copy>; authorizes: Set<number>; receiptHashes?: Set<string> }
	>();
	let closed = false;
	if (!Number.isSafeInteger(maxComposers) || maxComposers < 1)
		throw new RangeError("Invalid limit");

	// One timer, without references to individual URLs or closed batches. It only drops
	// idle receipts. Review, Queue and handoff still check the clock themselves.
	let expiry: ReturnType<typeof setTimeout> | undefined;
	let nextExpiry = Infinity;
	function schedule(deadline: number) {
		if (deadline >= nextExpiry) return;
		clearTimeout(expiry);
		nextExpiry = deadline;
		const delay = Math.min(2_147_483_647, Math.max(1, deadline - now()));
		expiry = setTimeout(expire, delay).unref();
	}
	function expire() {
		nextExpiry = Infinity;
		const time = now();
		function check(copy: Copy) {
			const deadline = copy.receipt?.expiresAt;
			if (deadline === undefined || !Number.isFinite(deadline)) return;
			if (deadline <= time) replacement(copy, time);
			else schedule(deadline);
		}
		for (const { open } of composers.values()) open?.copies.forEach(check);
		for (const { assigned } of live.values()) assigned.forEach(check);
	}

	/** Observe authenticated edits even when preparation or Review cannot finish. */
	function observe(scope: DraftScope) {
		const { owner, session, revision } = scope;
		if (closed || !Number.isSafeInteger(revision) || revision < 0) return "changed";
		const id = key(scope);
		const current = composers.get(id);
		if (!current) {
			if (composers.size >= maxComposers) return "busy";
			composers.set(id, { owner, session, revision });
		} else if (current.revision > revision) return "changed";
		else if (current.revision < revision) {
			current.revision = revision;
			current.target = undefined;
			current.proposal = undefined;
		}
		return "ok";
	}

	function provisional(scope: DraftScope, draft: DraftInput) {
		const observed = observe(scope);
		if (observed !== "ok") return observed;
		const composer = composers.get(key(scope));
		if (!composer || !validSlots(draft)) return "changed";
		const family = familyOf(draft);
		if (composer.proposal?.family !== family)
			composer.proposal = {
				family,
				id: crypto.randomUUID(),
				provider: draft.provider,
				credentialRevision: draft.credentialRevision,
			};
		const slots = draft.slots.flatMap((slot, i) =>
			slot.kind === "file" ? [{ position: i + 1, copy: 1, transfer: "first" as const }] : [],
		);
		return {
			existing: composer.open?.family === family,
			terms: signedTerms(composer.proposal, scope.revision, slots),
			status: slots.map(() => "upload" as const),
			position: 1,
		};
	}

	function review(scope: DraftScope, draft: ResolvedDraft) {
		const observed = observe(scope);
		if (observed !== "ok") return observed;
		const composer = composers.get(key(scope));
		if (!composer || !validSlots(draft)) return "changed";
		const { fingerprint, files } = draftIdentity(draft);
		if (composer.target?.fingerprint !== fingerprint) {
			const family = familyOf(draft);
			const { provider, model, route, operation } = draft;
			const trackUrls =
				seedanceReferenceKind(draft) === "video" ||
				isFlashEditKey({ provider, model, route, operation }) ||
				!!extensionUploadModel(draft);
			composer.target =
				composer.open?.fingerprint === fingerprint
					? composer.open
					: {
							fingerprint,
							family,
							id: composer.proposal?.family === family ? composer.proposal.id : crypto.randomUUID(),
							members: 0,
							provider: draft.provider,
							credentialRevision: draft.credentialRevision,
							files,
							copies: new Map(),
							receiptHashes: files.length && trackUrls ? new Set() : undefined,
						};
		}
		composer.proposal = undefined;
		const batch = composer.target;
		const { slots, status } = planCopies(batch, files, now());
		return {
			terms: signedTerms(batch, scope.revision, slots),
			status,
			position: batch.members + 1,
		};
	}

	function prepare(
		scope: DraftScope,
		draft: ResolvedDraft,
		terms: DraftTerms,
		job: string,
		acceptUploadCost = false,
	) {
		const observed = observe(scope);
		if (observed !== "ok") return observed;
		const id = key(scope);
		const composer = composers.get(id);
		const batch = composer?.target;
		if (!batch || !validSlots(draft)) return "changed";
		const { fingerprint, files } = draftIdentity(draft);
		if (fingerprint !== batch.fingerprint) return "changed";
		if (live.size >= fileDispatchLimit || live.has(job)) return "busy";
		const { slots, reservations, assignments, assigned, authorizes } = planCopies(
			batch,
			files,
			now(),
			terms,
		);
		const current = signedTerms(batch, scope.revision, slots);
		if (
			canonicalJson(terms) !== canonicalJson(current) ||
			(current.requiresUploadConsent && !acceptUploadCost)
		)
			return "changed";
		const position = batch.members + 1;
		let pending = true;
		return {
			position,
			reservations,
			assignments,
			commit() {
				if (!pending || composers.get(id)?.target !== batch || batch.members + 1 !== position)
					throw new Error("Invalid draft commit");
				pending = false;
				batch.members = position;
				composer.open = batch;
				batch.copies = new Map(assigned);
				live.set(job, { assigned, authorizes, receiptHashes: batch.receiptHashes });
			},
			abort() {
				pending = false;
			},
		};
	}

	function assignment(job: string, key: CopyKey) {
		const copy = live.get(job)?.assigned.get(key.file);
		return copy?.key.batch === key.batch && copy.key.copy === key.copy ? copy : undefined;
	}

	/** A later model failure can identify an open copy after its member released dispatch. */
	function find(key: CopyKey) {
		for (const { open } of composers.values()) {
			if (open?.id !== key.batch) continue;
			const current = open.copies.get(key.file);
			if (current?.key.copy === key.copy) return current;
			break;
		}
		for (const job of live.keys()) {
			const prior = assignment(job, key);
			if (prior) return prior;
		}
	}

	return {
		observe,
		/** A tab expects its last claim to match. Never observe an edit, issue terms or
		 * retire a real receipt here, even when the planner notices expiry. */
		preview(scope: DraftScope, batch: string) {
			const current = composers.get(key(scope));
			const open = current?.open;
			if (!current || current.revision > scope.revision || open?.id !== batch) return null;
			const copies = new Map<number, Copy>();
			for (const [first, copy] of open.copies) copies.set(first, { ...copy });
			const time = now();
			const { slots, status, assigned } = planCopies({ ...open, copies }, open.files, time);
			let deadline = Infinity;
			for (const { receipt } of assigned.values())
				deadline = Math.min(deadline, receipt?.expiresAt ?? Infinity);
			return {
				position: open.members + 1,
				slots,
				status,
				...(Number.isFinite(deadline) && { expiresIn: deadline - time }),
			};
		},
		provisional,
		review,
		prepare,
		/** All members assigned the same numbered copy share this key object, even after expiry. */
		copyKey(key: CopyKey): Readonly<CopyKey> | undefined {
			return find(key)?.key;
		},
		hasReceiptUrl(job: string, url: string) {
			return live.get(job)?.receiptHashes?.has(receiptHash(url)) ?? false;
		},
		/** Only the fenced grant's initiating job may publish a slot-validated receipt. */
		store(key: CopyKey, job: string, receipt: Receipt) {
			const copy = assignment(job, key);
			const member = live.get(job);
			if (!copy || !member?.authorizes.has(key.file) || copy.receipt || copy.retired) return false;
			if (member.receiptHashes) {
				const hash = receiptHash(receipt.url);
				if (member.receiptHashes.has(hash)) return false;
				member.receiptHashes.add(hash);
			}
			copy.receipt = { ...receipt };
			copy.initiator = job;
			const reason = replacement(copy, now());
			if (!reason && receipt.expiresAt !== undefined) schedule(receipt.expiresAt);
			return reason !== "expired";
		},
		/** Recheck immediately at handoff. The operation must still accept every filled slot. */
		read(job: string, key: CopyKey) {
			const copy = assignment(job, key);
			if (!copy) return null;
			const reason = replacement(copy, now());
			if (!copy.receipt || (reason && copy.initiator !== job)) return null;
			return { ...copy.receipt };
		},
		/** Only a verified provider attribution may retire a stored receipt as unreadable. */
		retire(key: CopyKey, reason: "failed" | "cancelled" | "unreadable" | "expired") {
			const copy = find(key);
			// The idle timer can discard the URL during a retirement transaction.
			// Keep the reason committed by the database for the next signed Review.
			if (copy?.retired === "expired" && reason === "unreadable") {
				retire(copy, reason);
				return true;
			}
			if (
				!copy ||
				copy.retired ||
				Boolean(copy.receipt) !== (reason === "unreadable" || reason === "expired")
			)
				return false;
			retire(copy, reason);
			return true;
		},
		/** Release after dispatch AND any granted transfer settle. */
		release(job: string) {
			const member = live.get(job);
			if (!member) return;
			for (const copy of member.assigned.values())
				if (copy.initiator === job && replacement(copy, now()) === "first-use-only")
					retire(copy, "first-use-only");
			live.delete(job);
		},
		close(scope: DraftScope) {
			composers.delete(key(scope));
		},
		retireSessions(digests: ReadonlySet<string>) {
			for (const [id, current] of composers) if (digests.has(current.session)) composers.delete(id);
		},
		closeOlderCredentials(provider: ProviderId, currentRevision: number) {
			for (const current of composers.values()) {
				for (const field of ["open", "target", "proposal"] as const) {
					const batch = current[field];
					if (batch?.provider === provider && batch.credentialRevision < currentRevision)
						current[field] = undefined;
				}
			}
		},
		shutdown() {
			closed = true;
			clearTimeout(expiry);
			composers.clear();
			live.clear();
		},
	};
}
