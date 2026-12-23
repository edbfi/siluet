import { sql } from "drizzle-orm";
import { isKlingElementKey, isKlingImageEdit } from "../../../../shared/gallery/kling-image-set";
import {
	localReferenceLimit,
	referenceSlotLimit,
	slotLabel,
} from "../../../../shared/image-studio/references";
import { reviewPriceExpiry } from "../../../../shared/image-studio/review-price";
import { isMuseImage2Edit } from "../../../../shared/media-catalog/muse";
import { seedreamRoutes } from "../../../../shared/media-catalog/registry";
import type { PricingFeeds } from "../../../../shared/pricing/feeds";
import { accessQueues, type InventoryScope, isFresh } from "../../../../shared/providers/inventory";
import { isKling45 } from "../../../../shared/video-studio/kling45";
import { isMuseVideoStart } from "../../../../shared/video-studio/muse-video";
import { isPixverseV7 } from "../../../../shared/video-studio/pixverse";
import { claimFileSlots } from "../../../db/file-attempt";
import { fileDispatchFull } from "../../../db/file-dispatch";
import { contractSources } from "../../../db/file-positions";
import { credentialPermitsImage, imageCredentialAccess } from "../../../db/image-credential-access";
import type { InstallationTransaction } from "../../../db/installation";
import { currentSnapshot, inventoryAccess, inventoryListedSql } from "../../../db/inventory-store";
import { readCleaningIn } from "../../../db/media-cleaning";
import { imagePollWindowMs, videoClaimWindowMs } from "../../../db/poll-windows";
import { type PromptStorage, readPromptStorageIn } from "../../../db/prompt-storage";
import { submitCooldown } from "../../../db/provider-gate";
import type { providerStore } from "../../../db/provider-store";
import { StageError, type StageMode } from "../../media-staging/stages";
import type { loadStudioPricingFeeds } from "../../pricing/studio-feeds";
import type { PromptClaims } from "../../prompts/claims";
import { extensionClaim } from "../../queue/contracts/seedance-extension";
import type { AcceptedComposer, FileScope } from "../draft-review";
import { shapeRefusal } from "../image/references";
import type { FileDispatch } from "../request";
import { miniFrameShapeAnswer } from "../video-frames";
import { type Answer, closing, dispatchFull, invalid, stale, unavailable } from "./answer";
import type { Admission } from "./plan";
import { authenticated } from "./replay";

const inventoryOrigin = seedreamRoutes.toapis.origin;

export type ClaimContext = {
	nonce: string;
	now: () => number;
	isClosed: () => boolean;
	credential: ReturnType<typeof providerStore>["credential"];
	loadFeeds: typeof loadStudioPricingFeeds;
	prompts?: PromptClaims;
};

/** One reviewed request. Every attempt rechecks its credential and opens a fresh transaction. */
export function createFileClaim(
	scope: FileScope,
	plan: Admission,
	{ nonce, now, isClosed, credential, loadFeeds, prompts }: ClaimContext,
) {
	const { id, terms, binding, live } = plan;
	const proof = plan.proof;
	const poyoVideo = plan.video?.poyo;
	const inventoryScope: InventoryScope = plan.video ? "video" : "image";
	const provider = live.input.provider;
	const model = live.input.model;
	const toapisVideo = provider === "toapis" && !!plan.video;
	const sourceMime = live.files[0]?.stage.mime;
	const business = toapisVideo ? `siluet-${id}` : null;
	const positionsOf = (indexes: readonly number[]) =>
		indexes.flatMap((index) => plan.claimed[index]?.positions ?? []).sort((a, b) => a - b);
	// The setting the inserting transaction read beside the binding.
	let storage: PromptStorage | undefined;
	// A ToAPIs video uses its own inventory scope. A Poyo video needs a verified balance.
	const readCredential = () =>
		credential(
			provider,
			undefined,
			toapisVideo
				? "toapis-video"
				: poyoVideo
					? "poyo-balance"
					: imageCredentialAccess(provider, model),
		);

	function transaction(
		saved: { revision: number; key: string },
		feeds: PricingFeeds,
		editor: AcceptedComposer | undefined,
	) {
		let refused: Answer = stale();
		const initial = plan.send;
		const extension = "extension" in initial;
		let send: FileDispatch | undefined = extension ? undefined : initial;
		let contract = plan.contract;
		let currentEvidence = poyoVideo?.currentEvidence;
		// Recheck after the last write, including the numbered slots for draft jobs.
		// Shutdown wins because closing preserves Retry for a lost response.
		let listedAt: number | null = null;
		let quoteExpiry: number | undefined;
		const checkAdmission = () => {
			if (isClosed()) {
				refused = closing;
				throw new StageError("Shutting down.");
			}
			const at = now();
			if (
				(currentEvidence && !currentEvidence()) ||
				(proof && proof.deadline <= at) ||
				(listedAt !== null && !isFresh(listedAt, at)) ||
				(quoteExpiry !== undefined && at >= quoteExpiry)
			)
				throw new StageError("Review expired.");
		};
		const insert = async (
			trx: InstallationTransaction,
			valid: () => boolean,
			modes: StageMode[],
		) => {
			const time = now();
			if (
				isMuseImage2Edit(plan.key) &&
				(!send ||
					plan.roles?.length !== send.slots.length ||
					plan.roles.some((role) => role !== "reference"))
			)
				return false;
			if (send?.elements) {
				const { slots, elements } = send;
				const roles = contractSources(plan.contract, slots.length, plan.key.operation);
				if (
					!isKlingElementKey(plan.key) ||
					!roles ||
					!("elementViews" in roles) ||
					plan.roles?.length !== slots.length ||
					slots.some(
						(_, i) =>
							plan.roles?.[i] !== slotLabel(i + 1, roles) ||
							plan.roles[i] !== slotLabel(i + 1, elements),
					)
				)
					return false;
			}
			// The setting is read again inside the claim, against each stage's own revision.
			const setting = await readCleaningIn(trx).catch(() => null);
			if (!setting) {
				refused = unavailable;
				return false;
			}
			const mismatched = positionsOf(
				modes.flatMap(({ revision }, index) => (revision === setting.revision ? [] : [index])),
			);
			if (mismatched.length) {
				refused = stale(mismatched);
				return false;
			}
			const badShape = toapisVideo
				? sourceMime === "audio/wav" || sourceMime === "video/mp4"
					? null
					: miniFrameShapeAnswer(modes[0])
				: shapeRefusal(live, modes, plan.references, plan.key);
			if (badShape) {
				// New Kling edits cannot sign an out-of-bounds stage. An unused signature
				// for those same bytes predates the limits and needs a fresh Review.
				refused = isKlingImageEdit(plan.key) ? stale() : badShape;
				return false;
			}
			// A frame video re-reads its access record, blockers and shape before the terms.
			const checked = poyoVideo ? await poyoVideo.check(trx, modes, saved.revision) : null;
			if (checked && "refused" in checked) {
				refused = checked.refused;
				return false;
			}
			// Recheck the exact ToAPIs model, scope and origin for this revision at claim.
			const access =
				provider === "toapis"
					? await inventoryAccess(
							trx,
							{
								origin: inventoryOrigin,
								scope: inventoryScope,
								key: plan.key,
								readable: saved.revision,
							},
							time,
						)
					: null;
			if (access && !accessQueues(access)) {
				refused = stale();
				return false;
			}
			if (send?.nano) {
				if (
					!editor ||
					plan.video ||
					send.nano.id !== id ||
					!(await send.nano.claim(trx, nonce, saved, contract))
				)
					return false;
				currentEvidence = send.nano.valid;
			}
			const snapshot = extension ? await currentSnapshot(trx, inventoryOrigin, "video") : null;
			const termsNow =
				poyoVideo && checked
					? poyoVideo.termsNow(
							saved.revision,
							await loadFeeds(time),
							setting,
							modes,
							checked.record,
						)
					: plan.termsNow(
							saved.revision,
							toapisVideo ? await loadFeeds(time) : feeds,
							setting,
							modes,
							access,
							snapshot,
						);
			if (termsNow?.terms !== terms || termsNow.blockers?.length) {
				refused = stale();
				return false;
			}
			listedAt = access?.checkedAt ?? null;
			quoteExpiry = reviewPriceExpiry(termsNow.quote);
			if (proof && proof.deadline <= now()) return false;
			// A stale image Review needs new terms before consent or a cooldown retry.
			const imageListingExpired = () =>
				inventoryScope === "image" && listedAt !== null && !isFresh(listedAt, now());
			if (imageListingExpired()) return false;
			// Replay precedes admission. Check consent against the current signed terms.
			if (
				(plan.video && !plan.video.acceptTerms) ||
				(termsNow.requiresConsent && !live.acceptUnknown) ||
				(poyoVideo &&
					(isPixverseV7(plan.key) || isKling45(plan.key) || isMuseVideoStart(plan.key)) &&
					!termsNow.requiresConsent &&
					live.acceptUnknown)
			) {
				refused = invalid;
				return false;
			}
			const until = await submitCooldown(trx, provider);
			if (isClosed()) {
				refused = closing;
				return false;
			}
			if (!valid()) return false;
			if (until > now()) {
				if (imageListingExpired()) return false;
				refused = { error: "cooldown", until };
				return false;
			}
			if (!editor && (await fileDispatchFull(trx, nonce))) {
				refused = dispatchFull;
				return false;
			}
			const signer = await plan.signer?.(trx);
			if (signer && typeof signer !== "function") {
				refused = signer;
				return false;
			}
			// The key must still pass the check this model needs: Seedream's for Poyo.ai's
			// Seedream 5.5, a verified balance for every derived row and a fresh listing
			// for ToAPIs.
			// A frame video stores its statements and Save limit as a link frame job does,
			// and its claim window is the video's.
			const video =
				plan.video && termsNow.statements
					? { terms: JSON.stringify(termsNow.statements), save: plan.video.save }
					: null;
			let storedBinding = binding;
			const quote = JSON.stringify(termsNow.quote);
			if (extension) {
				if (!editor || !video || !signer || !termsNow.extension || !termsNow.requiresConsent)
					return false;
				const current = termsNow.extension;
				const issued = extensionClaim(signer, current.key, current.evidence, {
					id,
					binding,
					revision: saved.revision,
					file_owner: nonce,
					quote,
					video_terms: video.terms,
				});
				if (!issued || issued.business_id !== business || issued.save_seconds !== video.save)
					return false;
				storedBinding = issued.binding;
				contract = issued.contract;
				send = current.send;
				currentEvidence = current.valid;
			}
			const permits =
				provider === "toapis"
					? inventoryListedSql(
							{ origin: inventoryOrigin, scope: inventoryScope, key: plan.key },
							time,
						)
					: video
						? sql`1=1`
						: credentialPermitsImage(model);
			const inserted =
				await trx.get(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,state,created_at,model,operation,poll_deadline,file_owner,file_phase,contract,video_terms,save_seconds,business_id,file_dispatch_place,file_references)
							SELECT ${id},${storedBinding},${provider},${saved.revision},${quote},${Number(termsNow.requiresConsent)},'submitting',${time},${model},${plan.key.operation},${time + (video ? videoClaimWindowMs : imagePollWindowMs[provider])},${nonce},'waiting',${contract},${video?.terms ?? null},${video?.save ?? null},${business},${editor ? 0 : 1},${editor ? plan.send.slots.length : null}
								WHERE EXISTS(SELECT 1 FROM provider_credential c WHERE c.provider=${provider} AND c.revision=${saved.revision} AND c.ciphertext IS NOT NULL
									AND ${permits})
								AND ${authenticated(scope, time)} RETURNING id`);
			if (!inserted) return false;
			if (!editor)
				await claimFileSlots(
					trx,
					id,
					plan.uploads,
					plan.send.slots.length,
					localReferenceLimit(provider, referenceSlotLimit(plan.key)),
				);
			storage = prompts && (await readPromptStorageIn(trx));
			checkAdmission();
			if (!valid()) throw new StageError("Review expired.");
			return true;
		};
		return {
			insert,
			checkAdmission,
			dispatch() {
				if (!send) throw new Error("Missing verified file dispatch");
				return { send, contract };
			},
			get refused() {
				return refused;
			},
		};
	}
	return {
		provider,
		model,
		positionsOf,
		readCredential,
		transaction,
		savePrompt() {
			if (storage) prompts?.save(id, storage, plan.snapshot);
		},
	};
}
