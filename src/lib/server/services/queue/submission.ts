import { sql } from "drizzle-orm";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import type { DerivedWording } from "../../../shared/image-studio/derived-review";
import { editDisclosure } from "../../../shared/image-studio/edit-disclosure";
import { reviewPriceExpiry } from "../../../shared/image-studio/review-price";
import { zImageDisclosure } from "../../../shared/image-studio/z-image";
import { queueEvidenceProblem } from "../../../shared/media-catalog/filtering";
import type { ImageQueueRow, ReadQueueRow } from "../../../shared/media-catalog/queue-row";
import { seedreamRoutes } from "../../../shared/media-catalog/registry";
import { nanoStandardOperation } from "../../../shared/media-catalog/toapis-nano";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import type { ProviderId } from "../../../shared/providers/connections";
import {
	accessLine,
	accessQueues,
	type ModelAccess,
	modelAccessAt,
} from "../../../shared/providers/inventory";
import { credentialPermitsImage, imageCredentialAccess } from "../../db/image-credential-access";
import type { ImageJob } from "../../db/image-job-store";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { inventoryAccess } from "../../db/inventory-store";
import { imagePollWindowMs } from "../../db/poll-windows";
import { readPromptStorageIn } from "../../db/prompt-storage";
import { nextProviderStart } from "../../db/provider-gate";
import type { providerStore } from "../../db/provider-store";
import type { ReviewedImageRequest } from "../../providers/image-job";
import type { ReviewManualPins } from "../../providers/poyo/review-manuals";
import { currentNanoEvidence } from "../../providers/toapis/nano-evidence";
import type { RecordEvent } from "../diagnostics/recorder";
import type { CaptureBudget } from "../gallery/capture";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import type { PromptClaims } from "../prompts/claims";
import { bodySnapshot, fieldSnapshot } from "../prompts/snapshot";
import { type Inventory, sameStaleListing } from "../providers/inventory";
import {
	acceptedBinding,
	acknowledgementMatches,
	d4Blocked,
	requiresAcknowledgement,
} from "./acknowledgement";
import type { BatchAuthorization } from "./batch-dispatch";
import { derivedImageOutput, imageJobContract } from "./contract";
import { dispatchProof } from "./contracts/image-dispatch";
import {
	authenticSeedreamClaim,
	hasOriginalClaim,
	originalBinding,
	originalClaim,
	originalLayerBinding,
	originalSetBinding,
} from "./contracts/original-claim";
import { claimSigner, type Sign } from "./contracts/sealed-input";
import { authenticTrialReplay } from "./contracts/single-claim";
import {
	type DerivedLiveRequest,
	type DerivedRows,
	derivedImageContract,
	derivedRows,
	type ImageContracts,
	recheckImageEvidence,
	resolveDerived,
} from "./derived";
import { createQueueDrafts, type Editor, type QueueDrafts } from "./draft-queue";
import { type NanoDispatch, nanoAdmission } from "./nano-admission";
import { positionedContractFor } from "./positioned-contract";
import type { LiveRequest } from "./request";
import { batchDisclosureVersion, reviewBinding } from "./review-binding";
import {
	isProductionSeedream,
	productionReviewId,
	productionToken,
	reviewSigner,
	tokenFormat,
} from "./review-signature";

const invalid = { error: "invalid" } as const;
const stale = { error: "stale" } as const;
/** Shutdown has stopped admission; nothing was claimed or sent. */
const closing = { error: "closing" } as const;

type SingleDispatch = (
	id: string,
	provider: ProviderId,
	key: string,
	request: ReviewedImageRequest,
	proof?: string,
) => Promise<void>;

/** Where derived rows resolve and what their Review binds; tests stand in for a re-pin here. */
export type DerivedQueueOptions = {
	readonly rows?: DerivedRows;
	readonly wording?: (
		row: ImageQueueRow,
		options?: Readonly<Record<string, unknown>>,
		references?: number,
		localGif?: boolean,
		elementViews?: readonly number[],
	) => DerivedWording;
	/** Runs a ToAPIs Review's automatic check on a stale snapshot. Without it, Review only reads. */
	readonly inventory?: Pick<Inventory, "review">;
	/** Where an image row's contract digest resolves; tests stand in for a re-pin here. */
	readonly contracts?: ImageContracts;
	readonly manualPins?: ReviewManualPins;
	readonly captureLimits?: CaptureBudget;
	/** Records diagnostic events. */
	readonly record?: RecordEvent;
	/** Saves each new claim's prompt, and stops admission at shutdown. */
	readonly prompts?: PromptClaims;
	readonly drafts?: QueueDrafts;
};

const inventoryOrigin = seedreamRoutes.toapis.origin;

export async function createSubmissionQueue(
	installation: Installation,
	credential: ReturnType<typeof providerStore>["credential"],
	dispatcher:
		| SingleDispatch
		| {
				dispatch: SingleDispatch;
				dispatchNano?: NanoDispatch;
				dispatchBatch: (auth: BatchAuthorization) => Promise<void>;
		  },
	loadFeeds: (now: number) => Promise<PricingFeeds> = loadStudioPricingFeeds,
	now = Date.now,
	discloseEdit = editDisclosure,
	discloseZImage = zImageDisclosure,
	{
		rows = derivedRows,
		wording = derivedWording,
		inventory,
		contracts = derivedImageContract,
		manualPins,
		captureLimits,
		record,
		prompts,
		drafts,
	}: DerivedQueueOptions = {},
) {
	const { dispatch, dispatchBatch } =
		typeof dispatcher === "function"
			? { dispatch: dispatcher, dispatchBatch: undefined }
			: dispatcher;
	const bindWith = (sign: Sign) =>
		reviewBinding(sign, discloseEdit, discloseZImage, manualPins, captureLimits);
	const { signature, reviewTerms, digest, derivedSignature, derivedTerms } = bindWith(
		await reviewSigner(installation),
	);
	const members = createQueueDrafts(installation, digest, drafts, now);
	const nano = nanoAdmission(
		installation,
		members,
		{ now, credential, rows, contracts, pins: currentNanoEvidence },
		loadFeeds,
		prompts,
		typeof dispatcher === "function" ? undefined : dispatcher.dispatchNano,
	);
	const listingUnavailable = (access: ModelAccess | null) =>
		access && !accessQueues(modelAccessAt(access, now()));
	const shippedDraft = (live: LiveRequest, credentialRevision: number) => ({
		...live.entry.key,
		body: live.request.body,
		credentialRevision,
		contract: live.entry.profile,
	});
	const catalogDraft = (
		{ row, request }: NonNullable<ReturnType<typeof resolveDerived>>,
		credentialRevision: number,
	) => ({ ...row.key, body: request.body, credentialRevision, contract: row.contract });
	// Image Reviews bind no D4 wording yet, so only a declared row can queue here.
	const blocked = (live: LiveRequest) =>
		live.replayOnly || queueEvidenceProblem(live.entry.evidence, live.entry.key.provider) !== null;
	/** Refresh before locking. Sign with the saved key's current listing after editor reads. */
	async function issueImage<T extends { token: string }>(
		owner: string,
		editor: Editor | undefined,
		draft: ReturnType<typeof shippedDraft | typeof catalogDraft>,
		automatic: boolean,
		render: (access: ModelAccess | null, skipped: boolean, pricedAt: number) => T,
	) {
		const { provider, model, route, operation } = draft;
		const key = { provider, model, route, operation };
		const checked =
			provider === "toapis" && inventory && automatic ? await inventory.review(key, "image") : null;
		let access: ModelAccess | null = null;
		const expired = () => access && modelAccessAt(access, now()).state !== access.state;
		const answer = await members.issue(owner, editor, draft, async (tx) => {
			const snapshot =
				provider === "toapis"
					? await inventoryAccess(
							tx,
							{
								origin: inventoryOrigin,
								scope: "image",
								key,
								readable: draft.credentialRevision,
							},
							now(),
						)
					: null;
			const time = now();
			access = snapshot && modelAccessAt(snapshot, time);
			const skipped = !!checked?.skipped && sameStaleListing(checked.access, access);
			return render(access, skipped, time);
		});
		if ("error" in answer) return answer;
		return expired() ? stale : answer;
	}

	async function reviewShipped(
		owner: string,
		live: LiveRequest,
		editor?: Editor,
		automatic = true,
	) {
		if (blocked(live) || (editor && (live.count !== 1 || live.retryLimit !== 0))) return invalid;
		const provider = live.input.provider;
		const [saved, feeds] = await Promise.all([
			credential(provider, undefined, imageCredentialAccess(provider, live.input.model)),
			loadFeeds(now()),
		]);
		if (!saved) return stale;
		const draft = shippedDraft(live, saved.revision);
		return issueImage(owner, editor, draft, automatic, (access, skipped, pricedAt) => {
			const { terms, original, ...display } = reviewTerms(
				live,
				feeds,
				saved.revision,
				pricedAt,
				access,
			);
			const line = access && accessLine(access, live.input.model, skipped);
			const id = original && "issuer" in original ? productionReviewId() : crypto.randomUUID();
			return {
				token: [id, terms, signature(id, terms, owner, live)].join("."),
				...display,
				acceptUnknown: false,
				access: line && { state: line.state, text: line.text },
				blockers: line && !line.queues ? [line.text] : [],
			};
		});
	}

	const reviewWording = (row: ImageQueueRow, live: DerivedLiveRequest) =>
		wording(
			row,
			live.draft.options,
			live.draft.references?.length ?? 0,
			false,
			live.draft.elementViews,
		);
	const derivedBlocked = (row: ReadQueueRow, bound: DerivedWording) =>
		d4Blocked(row.d4, bound.d4, row.key.provider);
	const derivedCredential = (live: DerivedLiveRequest) =>
		credential(
			live.key.provider,
			undefined,
			imageCredentialAccess(live.key.provider, live.key.model),
		);

	async function reviewDerived(
		owner: string,
		live: DerivedLiveRequest,
		editor?: Editor,
		automatic = true,
	) {
		if (live.continues !== undefined) return nano.review(owner, live, live.continues, editor);
		const resolved = resolveDerived(live, rows, contracts, manualPins);
		if (!resolved) return invalid;
		const bound = reviewWording(resolved.row, live);
		if (derivedBlocked(resolved.row, bound)) return invalid;
		const [saved, feeds] = await Promise.all([derivedCredential(live), loadFeeds(now())]);
		if (!saved) return stale;
		const draft = catalogDraft(resolved, saved.revision);
		return issueImage(owner, editor, draft, automatic, (access, skipped, pricedAt) => {
			const line = access && accessLine(access, live.key.model, skipped);
			const {
				terms,
				original: _original,
				...display
			} = derivedTerms(
				{ ...live, row: resolved.row },
				resolved.request,
				bound,
				feeds,
				saved.revision,
				pricedAt,
				access,
			);
			const id = crypto.randomUUID();
			return {
				token: [id, terms, derivedSignature(id, terms, owner, live)].join("."),
				...display,
				acceptUnknown: false,
				...(line && {
					access: { state: line.state, text: line.text },
					blockers: line.queues ? [] : [line.text],
				}),
				// A closed-absent row queues only with its own acknowledgement beside any consent.
				requiresAcknowledgement: requiresAcknowledgement(resolved.row.d4),
			};
		});
	}

	/**
	 * The signature comes first and needs no row. A claimed Review then replays from storage, even
	 * after a re-pin removed or narrowed its row. Only a new claim resolves the current row,
	 * rebuilds and re-validates the body, and requires the reviewed terms.
	 */
	async function submitDerived(owner: string, input: DerivedLiveRequest, editor?: Editor) {
		const live = structuredClone(input);
		if (live.continues !== undefined) return nano.submit(owner, live, live.continues, editor);
		const match = typeof live.token === "string" && tokenFormat.exec(live.token);
		if (!match) return invalid;
		const [, id, terms, signed] = match;
		const binding = members.verify(
			editor,
			signed,
			derivedSignature(id, terms, owner, live),
			acceptedBinding(digest, signed, live.acceptUnknown, live.acknowledgeD4),
		);
		if (!binding) return invalid;
		const existing = sql`SELECT binding FROM image_job WHERE id=${id}`;
		const replay = (row: { binding: string }) =>
			row.binding === binding ||
			row.binding === originalSetBinding(binding) ||
			row.binding === originalLayerBinding(binding)
				? { jobId: id }
				: invalid;
		const prior = await installation.use((db) => db.get<{ binding: string }>(existing));
		if (prior) return replay(prior);
		const resolved = resolveDerived(live, rows, contracts, manualPins);
		if (!resolved) return stale;
		const { row, request, options } = resolved;
		const bound = reviewWording(row, live);
		if (derivedBlocked(row, bound)) return invalid;
		// Only a new claim checks the acknowledgement: present exactly when the row is closed-absent.
		if (!acknowledgementMatches(live.acknowledgeD4, row.d4)) return invalid;
		const [saved, feeds] = await Promise.all([derivedCredential(live), loadFeeds(now())]);
		const ticket = prompts?.enter();
		if (ticket === null) return closing;
		const claimed = await members
			.claim(owner, editor, id, catalogDraft(resolved, saved?.revision ?? 0), async (tx) => {
				const concurrent = await tx.get<{ binding: string }>(existing);
				if (concurrent) return replay(concurrent);
				if (!saved) return stale;
				const current = await tx.get<{
					revision: number;
				}>(sql`SELECT c.revision FROM provider_credential c
						WHERE c.provider=${live.key.provider} AND c.ciphertext IS NOT NULL AND ${credentialPermitsImage(live.key.model)}`);
				if (current?.revision !== saved.revision) return stale;
				const time = now();
				const access =
					live.key.provider === "toapis"
						? await inventoryAccess(
								tx,
								{
									origin: inventoryOrigin,
									scope: "image",
									key: live.key,
									readable: saved.revision,
								},
								time,
							)
						: null;
				if (listingUnavailable(access)) return stale;
				const until = await nextProviderStart(tx, live.key.provider, "submit", time);
				if (listingUnavailable(access)) return stale;
				const recheck = recheckImageEvidence(live.key);
				const latest = recheck ? resolveDerived(live, rows, contracts, manualPins) : resolved;
				if (!latest || latest.row.contract !== row.contract) return stale;
				const reviewed = derivedTerms(
					{ ...live, row: latest.row },
					latest.request,
					recheck ? reviewWording(latest.row, live) : bound,
					feeds,
					saved.revision,
					time,
					access,
				);
				if (reviewed.terms !== terms) return stale;
				if (reviewed.requiresConsent && !live.acceptUnknown) return invalid;
				if (until > time) return { error: "cooldown" as const, until };
				const { format, count } = derivedImageOutput(request);
				const positioned = positionedContractFor(request);
				if (
					reviewed.original &&
					positioned &&
					resolveDerived(live, rows, contracts, manualPins)?.row.contract !== row.contract
				)
					return stale;
				const signer = await claimSigner(tx, digest, !!reviewed.original, (sign) =>
					bindWith(sign).derivedSignature(id, terms, owner, live),
				);
				if (typeof signer !== "function") return signer;
				const storedBinding = reviewed.original
					? positioned
						? originalLayerBinding(binding)
						: originalSetBinding(binding)
					: binding;
				const contract = reviewed.original
					? originalClaim(signer, id, saved.revision, storedBinding, reviewed.original)
					: positioned
						? JSON.stringify(positioned)
						: imageJobContract(
								row.key,
								row.contract,
								format,
								resolved.sources,
								count,
								(live.draft.references?.length ?? 0) + (live.draft.guides?.length ?? 0),
							);
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,state,created_at,model,operation,poll_deadline,contract)
						VALUES(${id},${storedBinding},${live.key.provider},${saved.revision},${JSON.stringify(reviewed.quote)},${Number(live.acceptUnknown)},'submitting',${time},${row.key.model},${row.key.operation},${time + imagePollWindowMs[live.key.provider]},${contract})`);
				return {
					key: saved.key,
					listedAt: access?.checkedAt ?? undefined,
					storage: prompts && (await readPromptStorageIn(tx)),
					quoteExpiry:
						reviewed.original || nanoStandardOperation(row.key) || resolved.sources
							? reviewPriceExpiry(reviewed.quote)
							: undefined,
				};
			})
			// The save is queued before the claim leaves admission, so shutdown drains it.
			.then((result) => {
				if ("storage" in result && result.storage)
					prompts?.save(id, result.storage, () =>
						fieldSnapshot("image", row.key, request.body, options, row.fields),
					);
				return result;
			})
			.finally(() => ticket?.leave());
		if (!("key" in claimed) || claimed.key === undefined) {
			if (!("error" in claimed) || claimed.error !== "stale") return claimed;
			const fresh = await reviewDerived(owner, live, editor, false);
			return "token" in fresh ? { error: "stale" as const, review: fresh } : stale;
		}
		// Only the transaction that inserted the job can dispatch.
		await members.dispatch(id, () => dispatch(id, live.key.provider, claimed.key, request));
		return { jobId: id };
	}

	function review(
		owner: string,
		live: DerivedLiveRequest,
		editor?: Editor,
	): ReturnType<typeof reviewDerived>;
	function review(
		owner: string,
		live: LiveRequest,
		editor?: Editor,
	): ReturnType<typeof reviewShipped>;
	function review(
		owner: string,
		live: LiveRequest | DerivedLiveRequest,
		editor?: Editor,
	): ReturnType<typeof reviewDerived> | ReturnType<typeof reviewShipped>;
	function review(owner: string, live: LiveRequest | DerivedLiveRequest, editor?: Editor) {
		return "derived" in live
			? reviewDerived(owner, live, editor)
			: reviewShipped(owner, live, editor);
	}
	function submit(
		owner: string,
		live: DerivedLiveRequest,
		editor?: Editor,
	): ReturnType<typeof submitDerived>;
	function submit(
		owner: string,
		live: LiveRequest,
		editor?: Editor,
	): ReturnType<typeof submitShipped>;
	function submit(
		owner: string,
		live: LiveRequest | DerivedLiveRequest,
		editor?: Editor,
	): ReturnType<typeof submitDerived> | ReturnType<typeof submitShipped>;
	function submit(owner: string, live: LiveRequest | DerivedLiveRequest, editor?: Editor) {
		return "derived" in live
			? submitDerived(owner, live, editor)
			: submitShipped(owner, live, editor);
	}
	return { observe: members.observe, review, submit };

	async function submitShipped(owner: string, input: LiveRequest, editor?: Editor) {
		const live = structuredClone(input);
		const match =
			typeof live.token === "string" &&
			(tokenFormat.exec(live.token) ?? productionToken.exec(live.token));
		if (!match) return invalid;
		const [, id, terms, signed] = match;
		const production = isProductionSeedream(id);
		const batch = live.count !== 1 || live.retryLimit !== 0;
		if (
			production &&
			(batch ||
				live.input.provider !== "poyo" ||
				live.input.operation !== "generate" ||
				live.entry.modelId !== "seedream-5.5")
		)
			return invalid;
		const accepted = digest("accepted-v1", signed, live.acceptUnknown);
		const currentBinding = members.verify(
			editor,
			signed,
			signature(id, terms, owner, live),
			accepted,
		);
		// Only earlier ToAPIs edits and batches signed the former endpoint. Their signatures can
		// authenticate an existing claim, but must never reach admission.
		const binding =
			currentBinding ??
			(live.input.provider === "toapis" && (batch || live.input.operation === "edit")
				? members.verify(editor, signed, signature(id, terms, owner, live, "legacy"), accepted)
				: null);
		if (!binding) return invalid;
		// Check accepted requests before current catalog, key, and quote eligibility.
		const replay = async (tx: Pick<InstallationTransaction, "get">) => {
			if (batch) {
				const row = await tx.get<{ binding: string }>(
					sql`SELECT binding FROM image_batch WHERE id=${id}`,
				);
				if (!row) return;
				return row.binding === binding ? { jobId: id } : invalid;
			}
			const job = await tx.get<ImageJob & { binding: string }>(
				sql`SELECT * FROM image_job WHERE id=${id}`,
			);
			if (!job) return;
			if (!hasOriginalClaim(job)) return job.binding === binding ? { jobId: id } : invalid;
			if (job.binding !== originalBinding(binding)) return invalid;
			const authenticate = production ? authenticSeedreamClaim : authenticTrialReplay;
			return (await authenticate(job, async () => digest)) ? { jobId: id } : invalid;
		};
		const prior = await installation.use(replay);
		if (prior) return prior;
		if (!currentBinding) {
			const fresh = await reviewShipped(owner, live, editor, false);
			return "token" in fresh ? { error: "stale" as const, review: fresh } : stale;
		}
		if (blocked(live) || (editor && (live.count !== 1 || live.retryLimit !== 0))) return invalid;

		const provider = live.input.provider;
		const [saved, feeds] = await Promise.all([
			credential(provider, undefined, imageCredentialAccess(provider, live.input.model)),
			loadFeeds(now()),
		]);
		const ticket = prompts?.enter();
		if (ticket === null) return closing;
		const draft = batch ? null : shippedDraft(live, saved?.revision ?? 0);
		const claimed = await members
			.claim(owner, editor, id, draft, async (tx) => {
				const concurrent = await replay(tx);
				if (concurrent) return concurrent;
				if (!saved) return stale;
				const current = await tx.get<{
					revision: number;
				}>(sql`SELECT c.revision FROM provider_credential c
					WHERE c.provider=${provider} AND c.ciphertext IS NOT NULL AND ${credentialPermitsImage(live.input.model)}`);
				if (current?.revision !== saved.revision) return stale;
				const time = now();
				// Only a fresh listing for this origin and revision can queue.
				const access: ModelAccess | null =
					provider === "toapis"
						? await inventoryAccess(
								tx,
								{
									origin: inventoryOrigin,
									scope: "image",
									key: live.entry.key,
									readable: saved.revision,
								},
								time,
							)
						: null;
				if (listingUnavailable(access)) return stale;
				const reviewed = reviewTerms(live, feeds, saved.revision, time, access);
				if (
					reviewed.terms !== terms ||
					production !== !!(reviewed.original && "issuer" in reviewed.original)
				)
					return stale;
				if (reviewed.requiresConsent && !live.acceptUnknown) return invalid;
				let signer = digest;
				if (batch) {
					if (!dispatchBatch || live.entry.modelId !== "seedream-5.5") return invalid;
					await tx.run(sql`INSERT INTO image_batch(id,binding,provider,revision,quote,accepted_unknown,model,operation,
								terms_digest,disclosure_version,request_count,retry_limit,created_at,deadline)
								VALUES(${id},${binding},${provider},${saved.revision},${JSON.stringify(reviewed.quote)},${Number(live.acceptUnknown)},
								${live.input.model},${live.input.operation},${terms},${batchDisclosureVersion},${live.count},${live.retryLimit},${time},${time + 120_000})`);
				} else {
					const until = await nextProviderStart(tx, provider, "submit", time);
					if (listingUnavailable(access)) return stale;
					if (until > time) return { error: "cooldown" as const, until };
					const current = await claimSigner(tx, digest, !!reviewed.original, (sign) =>
						bindWith(sign).signature(id, terms, owner, live),
					);
					if (typeof current !== "function") return current;
					signer = current;
					// A Poyo.ai image job recovers from its stored contract; ToAPIs keeps the shipped path.
					const storedBinding = reviewed.original ? originalBinding(binding) : binding;
					const contract = reviewed.original
						? originalClaim(signer, id, saved.revision, storedBinding, reviewed.original)
						: provider === "poyo"
							? imageJobContract(
									live.entry.key,
									null,
									"outputFormat" in live.input ? live.input.outputFormat : undefined,
								)
							: null;
					await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,state,created_at,model,operation,poll_deadline,contract)
					VALUES(${id},${storedBinding},${provider},${saved.revision},${JSON.stringify(reviewed.quote)},${Number(live.acceptUnknown)},'submitting',${time},${live.input.model},${live.entry.key.operation},${time + imagePollWindowMs[provider]},${contract})`);
				}
				return {
					key: saved.key,
					listedAt: access?.checkedAt ?? undefined,
					proof: production
						? dispatchProof(
								signer,
								{
									id,
									revision: saved.revision,
									binding: originalBinding(binding),
									quote: JSON.stringify(reviewed.quote),
									accepted_unknown: Number(live.acceptUnknown),
								},
								saved.key,
								live.request,
							)
						: undefined,
					quoteExpiry: reviewed.original && reviewPriceExpiry(reviewed.quote),
					revision: saved.revision,
					deadline: time + 120_000,
					access,
					storage: prompts && (await readPromptStorageIn(tx)),
				};
			})
			// A single job and a live batch save under the claim's ID, before the claim leaves
			// admission. A batch's count and retry limit are outside the body, so outside the draft.
			.then((result) => {
				if ("storage" in result && result.storage)
					prompts?.save(id, result.storage, () =>
						bodySnapshot(
							"image",
							{ provider, model: live.input.model, operation: live.entry.key.operation },
							live.request.body,
						),
					);
				return result;
			})
			.finally(() => ticket?.leave());
		if (!("key" in claimed) || claimed.key === undefined) {
			if (!("error" in claimed) || claimed.error !== "stale") return claimed;
			const fresh = await reviewShipped(owner, live, editor, false);
			return "token" in fresh ? { error: "stale" as const, review: fresh } : stale;
		}
		// Only the transaction that inserted the job can dispatch.
		if (batch && dispatchBatch) {
			let reported = false;
			const reportInterruption = () => {
				if (reported) return;
				reported = true;
				console.error("Image batch dispatch interrupted.");
				record?.({ type: "app.batch.interrupted", provider, ids: { job: id } });
			};
			void dispatchBatch({
				id,
				deadline: claimed.deadline,
				count: live.count,
				retryLimit: live.retryLimit,
				key: claimed.key,
				provider,
				request: live.request,
				reportInterruption,
				// The access evidence captured at claim: a later check does not stop this batch.
				checkTerms: async () => {
					const feeds = await loadFeeds(now());
					return () =>
						reviewTerms(live, feeds, claimed.revision, now(), claimed.access).terms === terms;
				},
			}).catch(reportInterruption);
		} else
			await members.dispatch(id, () =>
				dispatch(id, provider, claimed.key, live.request, claimed.proof),
			);
		return { jobId: id };
	}
}
