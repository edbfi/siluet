import { timingSafeEqual } from "node:crypto";
import { derivedWording } from "../../../../shared/image-studio/catalog-review";
import { continuationNotice } from "../../../../shared/image-studio/continued";
import { fileDisclosure } from "../../../../shared/image-studio/file-edit";
import { queueEvidenceProblem } from "../../../../shared/media-catalog/filtering";
import {
	accessLine,
	type InventoryKey,
	modelAccessAt,
} from "../../../../shared/providers/inventory";
import { toapisOrigin } from "../../../../shared/providers/toapis-origin";
import { imageCredentialAccess } from "../../../db/image-credential-access";
import { inventoryAccess } from "../../../db/inventory-store";
import { nanoBindingPrefix } from "../../../db/nano-continuation";
import { type Inventory, sameStaleListing } from "../../providers/inventory";
import { acknowledgementMatches, requiresAcknowledgement } from "../../queue/acknowledgement";
import {
	type DerivedRows,
	derivedImageContract,
	derivedRows,
	type ImageContracts,
	recheckImageEvidence,
} from "../../queue/derived";
import type { NanoPreflight } from "../../queue/nano-dispatch";
import { parseReviewToken } from "../acceptance";
import { acceptedFileBinding, derivedFileBinding, r1bReviewSignature } from "../accepted-binding";
import { type Answer, closing, invalid, stale, unavailable } from "../admission/answer";
import type { FileScope } from "../draft-review";
import { reviewStages } from "../pending";
import type { FileQueueContext } from "../queue";
import type { DerivedFileRequest, FileRequest } from "../request";
import { sizeRefusal } from "../staged-files";
import { nanoFileAdmission } from "./nano";
import {
	recordPendingReference,
	renewedReferences,
	shapeRefusal,
	uploadRefusal,
} from "./references";
import { resolveImage } from "./resolution";
import { imageReviewBinding } from "./review-binding";
import { derivedIntent, derivedSend, imageClaim, seedreamIntent } from "./submission";

/** D4 blocks the row. File Reviews bind no D4 wording yet, so only a declared row can queue. */
const filteringBlocked = (live: FileRequest) =>
	queueEvidenceProblem(live.entry.evidence, live.input.provider) !== null;

export type ImageFileOptions = {
	checkNano?: NanoPreflight;
	/** Runs a ToAPIs Review's automatic check on a stale snapshot. Without it, Review only reads. */
	inventory?: Pick<Inventory, "review">;
	/** Where derived rows resolve, and what their Review binds; tests stand in for a re-pin. */
	rows?: DerivedRows;
	/** Where a derived image row's contract digest resolves; tests stand in for a re-pin. */
	contracts?: ImageContracts;
	wording?: typeof derivedWording;
	/** What a file Review discloses about its uploads; tests stand in for an earlier wording. */
	disclosure?: typeof fileDisclosure;
};

export function createImageFileQueue(
	{
		db,
		credential,
		now,
		stages,
		loadFeeds,
		readCleaning,
		manualPins,
		mac,
		replayer,
		batches,
		admission: { admit, supervise, isClosed },
		reviews: { issue, confirmListing, signedFor, boundFor, verifyPending },
	}: FileQueueContext,
	{
		inventory,
		checkNano,
		rows = derivedRows,
		contracts = derivedImageContract,
		wording = derivedWording,
		disclosure: disclose = fileDisclosure,
	}: ImageFileOptions,
) {
	const nano =
		batches && checkNano ? nanoFileAdmission({ db, now, credential, mac }, checkNano) : undefined;
	const { imageSignature, seedreamTerms, derivedTerms } = imageReviewBinding(
		mac,
		now,
		disclose,
		batches,
		manualPins,
	);
	/** Only an opened Review may refresh a stale listing. Keep the revision read before pricing. */
	async function toapisAccess(key: InventoryKey, revision: number, refresh = true) {
		const checked = refresh && inventory ? await inventory.review(key, "image") : null;
		return currentAccess(key, revision, checked);
	}

	async function currentAccess(
		key: InventoryKey,
		revision: number,
		checked: Awaited<ReturnType<Inventory["review"]>> | null,
	) {
		const access = await db.use((tx) =>
			inventoryAccess(tx, { origin: toapisOrigin, scope: "image", key, readable: revision }, now()),
		);
		const skipped = !!checked?.skipped && sameStaleListing(checked.access, access);
		return { access, skipped };
	}

	async function submit(scope: FileScope, live: FileRequest): Promise<Answer> {
		const match = parseReviewToken(live.token, `file${live.version}`);
		if (!match) return invalid;
		const { id, terms, categories, signed, token } = match;
		const binding = boundFor(scope, acceptedFileBinding(mac, scope.owner, token, live));
		const { lookup, replay } = replayer(
			scope,
			id,
			binding,
			live.input.provider === "toapis"
				? () => boundFor(scope, acceptedFileBinding(mac, scope.owner, token, live, "legacy-toapis"))
				: undefined,
		);
		// An identical replay of a claimed Review is answered before the setting or scratch is
		// read, so it survives a later setting change, expiry, restart and upgrade.
		const prior = await lookup();
		if (prior) return replay(prior);
		if (live.replayOnly) return invalid;
		const verifies = (expected: string) =>
			timingSafeEqual(Buffer.from(signed), Buffer.from(expected));
		// The upgrade retired every R1b stage, so an unused R1b Review can only be stale.
		if (live.version === 2)
			return !categories &&
				verifies(r1bReviewSignature(mac, id, terms, scope.owner, scope.session, live))
				? stale()
				: invalid;
		if (!verifies(signedFor(scope, imageSignature(id, terms, scope, live), categories)))
			return invalid;
		const proof = verifyPending(scope, live.slots, categories);
		if (proof?.error) return proof;
		// After a claimed job's replay, before any stage is read or transferred.
		if (filteringBlocked(live)) return invalid;
		return admit(scope, {
			proof,
			id,
			terms,
			binding,
			live,
			lookup,
			replay,
			termsNow: (revision, feeds, setting, modes, access) =>
				seedreamTerms(live, revision, feeds, setting, modes, access),
			...seedreamIntent(live),
			send: live,
			...imageClaim(live),
		});
	}

	/**
	 * Replay a claimed Review even if a re-pin removed its row. Only a new claim resolves
	 * the current row and validates the template against both schemas. A missing row or
	 * a narrowed schema makes the Review stale before any stage is claimed.
	 */
	async function submitDerived(scope: FileScope, live: DerivedFileRequest): Promise<Answer> {
		const tooMany = uploadRefusal(live);
		if (tooMany) return tooMany;
		const match = parseReviewToken(live.token, "derived-file1");
		if (!match) return invalid;
		const { id, terms, categories, signed, token } = match;
		const binding =
			(live.continues ? nanoBindingPrefix : "") +
			boundFor(scope, derivedFileBinding(mac, scope.owner, token, live));
		const { lookup, replay } = replayer(scope, id, binding);
		const prior = await lookup();
		if (prior) return replay(prior);
		if (
			!timingSafeEqual(
				Buffer.from(signed),
				Buffer.from(signedFor(scope, imageSignature(id, terms, scope, live), categories)),
			)
		)
			return invalid;
		const proof = verifyPending(scope, live.slots, categories);
		if (proof?.error) return proof;
		const resolved = resolveImage(live, rows, contracts, wording, manualPins);
		if (!resolved) return stale();
		if (resolved === "blocked") return invalid;
		// Only a new claim checks the acknowledgement: present exactly when the row is closed-absent.
		if (!acknowledgementMatches(live.acknowledgeD4, resolved.row.d4)) return invalid;
		const relation =
			live.continues && nano ? await db.use((tx) => nano.relationship(tx, live)) : undefined;
		if (live.continues && (!relation || !scope.batch)) return stale();
		const resolve = () => {
			const current = resolveImage(live, rows, contracts, wording, manualPins);
			return current && current !== "blocked" && current.row.contract === resolved.row.contract
				? current
				: null;
		};
		return admit(scope, {
			proof,
			id,
			terms,
			binding,
			live,
			lookup,
			replay,
			termsNow: (revision, feeds, setting, modes, access) => {
				const current = relation || recheckImageEvidence(live.key) ? resolve() : resolved;
				if (!current) return null;
				return derivedTerms(live, current, revision, feeds, setting, modes, access, relation);
			},
			...derivedIntent(live, resolved, relation),
			references: resolved.row.references,
			send: {
				...derivedSend(live, resolved),
				...(relation &&
					nano && { nano: nano.dispatch(live, relation, id, binding, resolve, resolved) }),
			},
			...imageClaim(live),
		});
	}

	async function reviewDerived(scope: FileScope, live: DerivedFileRequest) {
		const tooMany = uploadRefusal(live);
		if (tooMany) return tooMany;
		const resolved = resolveImage(live, rows, contracts, wording, manualPins);
		if (!resolved || resolved === "blocked") return invalid;
		const tooLarge = sizeRefusal(live, resolved.row.references);
		if (tooLarge) return tooLarge;
		const [saved, feeds, setting] = await Promise.all([
			credential(
				live.input.provider,
				undefined,
				imageCredentialAccess(live.input.provider, live.key.model),
			),
			loadFeeds(now()),
			readCleaning().catch(() => null),
		]);
		if (!saved || !setting) return unavailable;
		const relation =
			live.continues && nano
				? await db.use((tx) => nano.relationship(tx, live, saved.revision))
				: undefined;
		if (live.continues && (!relation || !scope.batch)) return invalid;
		const result = await reviewStages(
			stages,
			scope,
			live.files.map(({ stage }) => stage),
			setting,
		);
		if ("stale" in result) return stale(result.stale.map((index) => live.files[index].position));
		const pending = scope.pending;
		if (pending) recordPendingReference(live, resolved, pending);
		const badShape = shapeRefusal(
			live,
			result.reviewed,
			resolved.row.references,
			live.key,
			pending?.handles,
		);
		if (badShape) return badShape;
		// M6 Review reads the saved listing. Check again in Review or Settings is the separate
		// owner action that refreshes it. Queue still requires a fresh listing for this key.
		const evidence =
			live.input.provider === "toapis"
				? await toapisAccess(
						live.key,
						saved.revision,
						!relation && !scope.pending && !resolved.qwenWebp,
					)
				: null;
		const reviewed = renewedReferences(live, result.reviewed);
		const access = evidence && modelAccessAt(evidence.access, now());
		const terms = derivedTerms(
			reviewed,
			resolved,
			saved.revision,
			feeds,
			setting,
			result.reviewed,
			access,
			relation,
		);
		if (!terms) return stale(reviewed.files.map(({ position }) => position));
		const line = access && accessLine(access, live.input.model, evidence?.skipped);
		const id = crypto.randomUUID();
		const listing = confirmListing("image", live.key, access);
		const answer = await issue(
			scope,
			reviewed,
			derivedIntent(reviewed, resolved, relation),
			saved?.revision,
			setting,
			result.reviewed,
			terms,
			{
				files: reviewed.files.map(({ position, stage }) => ({ position, stage })),
				token: [
					"derived-file1",
					id,
					terms.terms,
					imageSignature(id, terms.terms, scope, reviewed),
				].join("."),
				quote: terms.quote,
				editDisclosure: terms.disclosure,
				wording: resolved.bound,
				...(relation && { notice: continuationNotice(relation.continues) }),
				...(line && {
					access: { state: line.state, text: line.text },
					blockers: line.queues ? [] : [line.text],
				}),
				requiresConsent: terms.requiresConsent,
				acceptUnknown: false,
				requiresAcknowledgement: requiresAcknowledgement(resolved.row.d4),
			},
			relation && nano
				? async (tx) =>
						!!(await listing?.(tx)) &&
						(await nano.relationship(tx, reviewed, saved.revision))?.parentDigest ===
							relation.parentDigest
				: listing,
		);
		if ("error" in answer) return answer;
		return access && modelAccessAt(access, now()).state !== access.state ? stale() : answer;
	}

	return {
		async review(scope: FileScope, live: FileRequest | DerivedFileRequest) {
			if (isClosed()) return closing;
			if ("derived" in live) return reviewDerived(scope, live);
			// R1b's single-file Review is gone; open tabs reload to review files.
			if (live.version !== 3 || live.replayOnly) return invalid;
			if (typeof live.token === "string" && live.token.startsWith("file2.")) return invalid;
			if (filteringBlocked(live)) return invalid;
			const tooLarge = sizeRefusal(live);
			if (tooLarge) return tooLarge;
			const provider = live.input.provider;
			const pending = scope.pending;
			if (
				pending &&
				!pending.ratioChosen &&
				provider === "toapis" &&
				live.slots[0]?.kind === "file" &&
				pending.handles.has(live.slots[0].stage.handle) &&
				["tier", "resolution"].includes(String(live.draft.options.sizeMode))
			)
				pending.unresolved.push("aspect ratio");
			const [saved, feeds, setting] = await Promise.all([
				credential(provider, undefined, imageCredentialAccess(provider, live.input.model)),
				loadFeeds(now()),
				readCleaning().catch(() => null),
			]);
			if (!saved || !setting) return unavailable;
			const checked =
				provider === "toapis" && inventory && !scope.pending
					? await inventory.review(live.entry.key, "image")
					: null;
			const result = await reviewStages(
				stages,
				scope,
				live.files.map(({ stage }) => stage),
				setting,
			);
			if ("stale" in result) return stale(result.stale.map((index) => live.files[index].position));
			const evidence =
				provider === "toapis" ? await currentAccess(live.entry.key, saved.revision, checked) : null;
			const reviewed = renewedReferences(live, result.reviewed);
			const access = evidence && modelAccessAt(evidence.access, now());
			const terms = seedreamTerms(
				reviewed,
				saved.revision,
				feeds,
				setting,
				result.reviewed,
				access,
			);
			if (!terms) return stale(reviewed.files.map(({ position }) => position));
			const line = access && accessLine(access, live.input.model, evidence?.skipped);
			const id = crypto.randomUUID();
			const answer = await issue(
				scope,
				reviewed,
				seedreamIntent(reviewed),
				saved?.revision,
				setting,
				result.reviewed,
				terms,
				{
					files: reviewed.files.map(({ position, stage }) => ({ position, stage })),
					token: ["file3", id, terms.terms, imageSignature(id, terms.terms, scope, reviewed)].join(
						".",
					),
					quote: terms.quote,
					editDisclosure: terms.disclosure,
					requiresConsent: terms.requiresConsent,
					acceptUnknown: false,
					access: line && { state: line.state, text: line.text },
					blockers: line && !line.queues ? [line.text] : [],
				},
				confirmListing("image", live.entry.key, access),
			);
			if ("error" in answer) return answer;
			return access && modelAccessAt(access, now()).state !== access.state ? stale() : answer;
		},
		// While shutting down, Queue sends nothing and answers `closing`, never a refusal,
		// so a Retry of a claimed request stays available for after the restart.
		submit: (scope: FileScope, live: FileRequest | DerivedFileRequest) =>
			isClosed()
				? Promise.resolve(closing)
				: supervise("derived" in live ? submitDerived(scope, live) : submit(scope, live)),
	};
}
