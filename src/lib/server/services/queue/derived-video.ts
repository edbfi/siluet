import { isExtMedia, isExtMixed, isExtReference } from "#lib/shared/media-catalog/seedance-ext.ts";
import { isGrokMedia } from "../../../shared/media-catalog/toapis-grok-frames";
import {
	isKlingOmniMedia,
	isKlingOmniReference,
} from "../../../shared/media-catalog/toapis-kling-omni";
import { isKling4Media } from "../../../shared/media-catalog/toapis-kling4";
import { isWan26Frame, isWan26Generation } from "../../../shared/media-catalog/toapis-wan26";
import { klingStandardFrameTier } from "../../../shared/video-studio/kling-standard";
import { isKling45 } from "../../../shared/video-studio/kling45";
import { isMuseVideoStart } from "../../../shared/video-studio/muse-video";
import { isPoyoHailuo } from "../../../shared/video-studio/poyo-hailuo";
import { runwayReference } from "../../../shared/video-studio/runway";
import { isSeedance26Text } from "../../../shared/video-studio/seedance26";
import { DraftContractChanged } from "../../db/draft-batch";
import type { SeedanceProTextEvidence } from "../../providers/poyo/seedance-pro-text";
import { frameInputProof, requiresInputProof } from "./contracts/frame-input";
import { issuePairClaim, pairBinding, validPairClaim } from "./contracts/happywan-pair-claim";
import { acceptedMediaClick, mediaBinding, signsMedia } from "./contracts/media-input";
import { hasPoyoVideoClick, isPoyoInput, poyoAccepted, poyoBinding } from "./contracts/poyo-input";
import { claimSigner, sealsInput } from "./contracts/sealed-input";
import { seedanceGenerationV6, seedanceStamp } from "./contracts/seedance-generation-v6";
import {
	matchesSharedBinding,
	sharedSingleBinding,
	sharedSinglePrefix,
	sharedVersion,
} from "./contracts/shared-video-binding";
import { originalWording, sharedVideoReview } from "./contracts/shared-video-review";
import { wanAccepted, wanBinding, wanDelivery, wanTerms } from "./contracts/wan-input";
import { pairWording, resolveHappyWanPair } from "./derived-video/happywan-pair";
import { resolveSeedanceTrial, seedanceTrialWording } from "./derived-video/seedance-trial";
// Queue requests for derived video rows (catalog engine spec, "Claims and
// replay"). Review resolves the row in the current video projection. A submit is parsed
// structurally and never looks the row up: its signature is checked first, then a claimed Review
// replays from storage, and only a new claim resolves the row and re-validates the exact body.

import { sql } from "drizzle-orm";
import { reviewPriceExpiry } from "../../../shared/image-studio/review-price";
import { filteringFields } from "../../../shared/media-catalog/filtering";
import { isFlashFrame } from "../../../shared/media-catalog/flash-frames";
import { isHailuoFrame, isHailuoText } from "../../../shared/media-catalog/hailuo";
import { isHappyHorseFrame, isHappyHorseReference } from "../../../shared/media-catalog/happyhorse";
import { isHappyWanKey } from "../../../shared/media-catalog/happywan";
import { isToapisHappyWanReference } from "../../../shared/media-catalog/happywan-reference";
import {
	isKlingNegativePrompt,
	isLegacyKlingFrame,
} from "../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../shared/media-catalog/magi";
import { isHappyWanReference, isPoyoHappyWan } from "../../../shared/media-catalog/poyo-happywan";
import { sameQueueKey } from "../../../shared/media-catalog/queue-row";
import { isSeedance2Frame, isSeedance2Text } from "../../../shared/media-catalog/seedance-2-frames";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import { isViduModel } from "../../../shared/media-catalog/vidu-frames";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { accessBinding, accessLine } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { klingReferences } from "../../../shared/video-studio/kling-references";
import { saveLimitProblem } from "../../../shared/video-studio/save-profile";
import {
	seedanceImageAudioCounts,
	seedanceReferenceKind,
} from "../../../shared/video-studio/seedance-references";
import { wanGuidance } from "../../../shared/video-studio/wan-guidance";
import { type ImageJob, skipImageSend } from "../../db/image-job-store";
import type { Installation } from "../../db/installation";
import { videoClaimWindowMs } from "../../db/poll-windows";
import { readPromptStorageIn } from "../../db/prompt-storage";
import { nextProviderStart } from "../../db/provider-gate";
import { availableReviewSignerIn } from "../../db/review-signature";
import { c2Key, c2Profile } from "../../providers/poyo/c2-qualification";
import { flux31Manual, isFlux31Text } from "../../providers/poyo/catalog/frames/flux31-text";
import { kling25Text } from "../../providers/poyo/catalog/video/kling25";
import { klingSubjectPins } from "../../providers/poyo/catalog/video/kling30-subjects";
import { isVeoImage } from "../../providers/poyo/catalog/video/schemas";
import { omniClipPins } from "../../providers/poyo/omni-clips";
import {
	type ReviewManualPins,
	reviewManualProblem,
	reviewManualTerms,
} from "../../providers/poyo/review-manuals";
import { textFrameIssuers } from "../../providers/poyo/text-frame-calibrations";
import {
	type TextFrameIssuer,
	textFrameModel,
} from "../../providers/poyo/text-frame-qualification";
import { wanGuidanceMaker, wanGuidancePins } from "../../providers/poyo/wan-guidance";
import { containerNoteProblem } from "../../providers/toapis/container-notes";
import { countNoteProblem } from "../../providers/toapis/count-notes";
import { hailuoEvidenceProblem } from "../../providers/toapis/video/hailuo";
import { usesH3Evidence } from "../../providers/toapis/video/minimax-h3";
import { videoNumberProblem } from "../../providers/toapis/video/numbers";
import { isDerivedSeedanceText } from "../../providers/toapis/video/seedance-2-text";
import { videoEvidenceProblem } from "../../providers/toapis/video-rows";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import type { PromptClaims } from "../prompts/claims";
import { fieldSnapshot } from "../prompts/snapshot";
import type { Inventory } from "../providers/inventory";
import {
	accessAt,
	type createVideoAccess,
	poyoAccessMessage,
	readVideoAccess,
	reviewVideoAccess,
	type VideoAccessEvidence,
	videoAccessRevision,
} from "../providers/video-access";
import {
	acceptedBinding,
	acknowledgementMatches,
	d4Blocked,
	requiresAcknowledgement,
} from "./acknowledgement";
import { c2Contract } from "./c2-contract";
import { toapisVideoJobContract, videoJobContract } from "./contract";
import { hasOriginalClaim } from "./contracts/original-claim";
import { issueSharedClaim, validSharedClaim } from "./contracts/shared-video-claim";
import { videoPreview } from "./derived-video/preview";
import { type DerivedVideoRequest, usesEstimateTerms } from "./derived-video/request";
import { derivedVideoWording } from "./derived-video/review";
import type { DerivedVideoWording } from "./derived-video/review/common";
import {
	type DerivedVideoRows,
	derivedVideoRows,
	type ResolvedVideo,
	resolveQueueVideo,
} from "./derived-video/rows";
import { reviewWording, statements } from "./derived-video/wording";
import { createQueueDrafts, type Editor, type QueueDrafts } from "./draft-queue";
import {
	isSharedOriginal,
	reviewSigner,
	sharedReviewId,
	sharedToken,
	tokenFormat,
	wanId,
	wanReviewId,
	wanToken,
} from "./review-signature";
import { closedAbsentProblem, type VideoTarget } from "./video";

export { redacted } from "./derived-video/preview";
export { type DerivedVideoRequest, parseDerivedVideoRequest } from "./derived-video/request";
export {
	type DerivedVideoRows,
	derivedVideoRows,
	resolveDerivedVideo,
	resolveQueueVideo,
} from "./derived-video/rows";
export { statements } from "./derived-video/wording";

export type DerivedVideoOptions = {
	/** Only the offline comparison archive disables new claims. */
	readonly issueSharedOriginals?: boolean;
	/** Injected only by the offline pair fixture. Never inferred from a draft. */
	readonly offlinePair?: () => boolean;
	/** Qualification fixture only. No runtime caller supplies this authority. */
	readonly seedanceTrial?: () => { stamp: string; evidence: SeedanceProTextEvidence } | null;
	readonly rows?: DerivedVideoRows;
	readonly manualPins?: ReviewManualPins;
	readonly frameIssuers?: readonly TextFrameIssuer[];
	readonly wording?: (
		row: VideoQueueRow,
		input?: Readonly<Record<string, unknown>>,
	) => DerivedVideoWording;
	readonly now?: () => number;
	/** The pricing feeds a quote reads: the studio's cached or bundled pair by default. */
	readonly feeds?: (now: number) => Promise<PricingFeeds>;
	readonly inventory?: Pick<Inventory, "review">;
	/** Saves each new claim's prompt, and stops admission at shutdown. */
	readonly prompts?: PromptClaims;
	readonly drafts?: QueueDrafts;
};

export async function createDerivedVideoQueue(
	installation: Installation,
	access: ReturnType<typeof createVideoAccess>,
	dispatch: (id: string, key: string, target: VideoTarget, proof?: string) => Promise<void>,
	{
		rows = derivedVideoRows,
		issueSharedOriginals = true,
		offlinePair,
		seedanceTrial,
		manualPins,
		frameIssuers = textFrameIssuers,
		wording = derivedVideoWording,
		now = Date.now,
		feeds = loadStudioPricingFeeds,
		inventory,
		prompts,
		drafts,
	}: DerivedVideoOptions = {},
) {
	const sign = await reviewSigner(installation);
	const pairRequested = (live: DerivedVideoRequest) =>
		isHappyWanKey(live.key) && Object.hasOwn(live.draft.options, "return_last_frame");
	const flux31Auto = (live: DerivedVideoRequest) =>
		isFlux31Text(live.key) && live.draft.options.aspect_ratio === "auto";
	const proRequested = (live: DerivedVideoRequest) =>
		sameQueueKey(live.key, seedanceGenerationV6.operationKey) &&
		live.draft.options.resolution === "1080p";
	type Qualified = ResolvedVideo & {
		trial?: NonNullable<ReturnType<typeof resolveSeedanceTrial>>["trial"];
		stamp?: string;
		pair?: NonNullable<ReturnType<typeof resolveHappyWanPair>>;
	};
	function resolve(live: DerivedVideoRequest, phase: "review" | "submit"): Qualified | null {
		if (flux31Auto(live) && reviewManualTerms(live.key, manualPins)[0] !== flux31Manual.sha256)
			return null;
		if (sameQueueKey(live.key, kling25Text) && reviewManualProblem(live.key, manualPins))
			return null;
		if (proRequested(live)) {
			const gate = issueSharedOriginals ? seedanceTrial?.() : null;
			if (!gate?.evidence || !seedanceStamp(gate.stamp)) return null;
			const candidate = resolveSeedanceTrial(live, rows, gate.evidence, phase);
			return candidate ? { ...candidate, stamp: gate.stamp } : null;
		}
		if (!pairRequested(live)) return resolveQueueVideo(live, rows, phase, frameIssuers);
		const pair = issueSharedOriginals && offlinePair?.() && resolveHappyWanPair(live, rows);
		return pair ? { ...pair.resolved, pair } : null;
	}
	function stillCurrent(
		live: DerivedVideoRequest,
		phase: "review" | "submit",
		previous: Qualified,
	) {
		const next = resolve(live, phase);
		return !!next && next.row.contract === previous.row.contract && next.stamp === previous.stamp;
	}
	const members = createQueueDrafts(installation, sign, drafts, now);
	const draft = ({ row, body, stamp }: Qualified, credentialRevision: number) => ({
		...row.key,
		body,
		credentialRevision,
		contract: stamp ? JSON.stringify([row.contract, stamp]) : row.contract,
	});
	const invalid = { error: "invalid" } as const;
	/** Shutdown has stopped admission; nothing was claimed or sent. */
	const closing = { error: "closing" } as const;
	const stale = { error: "stale" } as const;
	/** derived-video-review-v1 signs what a submit carries, so a claimed Review replays without its row. */
	const signature = (
		id: string,
		terms: string,
		owner: string,
		live: DerivedVideoRequest,
		signer = sign,
	) =>
		signer(
			isSharedOriginal(id)
				? pairRequested(live)
					? "shared-pair-review-v1"
					: "shared-single-video-review-v1"
				: "derived-video-review-v1",
			id,
			terms,
			owner,
			live.key,
			live.draft,
			1,
			0,
		);
	/**
	 * derived-video-terms-v1 binds the exact body, the row's contract digest, its Save limit, every
	 * bound statement, the key's balance-verified record, and the quote of the built body with the
	 * feed and the price basis it came from: an unknown price asks for consent, and a quote that
	 * changes or expires before the claim makes the Review stale.
	 */
	function terms(resolved: Qualified, evidence: VideoAccessEvidence, pricing: PricingFeeds) {
		const { row, body, input } = resolved;
		// The evidence and feed reads can cross the quote deadline.
		const quote = estimateDerivedPrice(pricing, row, input, now());
		const requiresConsent =
			!!resolved.pair || isPoyoHappyWan(row.key) || quote.status === "unknown";
		const estimateTerms = usesEstimateTerms(row.key) && quote.status === "known";
		const record = evidence.provider === "poyo" ? evidence.record : null;
		const line =
			evidence.provider === "toapis"
				? accessLine(evidence.access, row.key.model, evidence.skipped)
				: null;
		const shared =
			resolved.trial ??
			(resolved.pair
				? resolved.pair.profile
				: isHappyWanKey(row.key) || isPoyoHappyWan(row.key)
					? sharedVideoReview(resolved, issueSharedOriginals)
					: undefined);
		const written = wording(row, input);
		const { bound, jobWording, allowance, frameCell, frameProblem, scope } = reviewWording(
			resolved,
			shared?.kind === "single-video" && shared.version === 6
				? seedanceTrialWording(written, shared)
				: resolved.pair
					? pairWording(written, resolved.pair)
					: shared?.kind === "single-video"
						? originalWording(written, shared, resolved)
						: written,
			line?.text,
			frameIssuers,
		);
		const evidenceProblem = videoEvidenceProblem(row);
		const containerProblem =
			isHappyHorseFrame(row.key) ||
			isHappyHorseReference(row.key) ||
			usesH3Evidence(row.key) ||
			isLegacyKlingFrame(row.key) ||
			isWan26Frame(row.key) ||
			isKlingOmniMedia(row.key) ||
			isKling4Media(row.key) ||
			(row.key.provider === "toapis" && isViduModel(row.key.model))
				? null
				: containerNoteProblem(row);
		const countProblem = evidenceProblem === undefined ? countNoteProblem(row) : evidenceProblem;
		const blockers = [
			shared === null && !countProblem
				? "The original delivery profile changed. Review again."
				: null,
			reviewManualProblem(row.key, manualPins),
			frameProblem,
			saveLimitProblem({ save: row.save ?? null }),
			// A count note bound to a stale page or status guide leaves the row Review-only (G11a), and
			// so does a container note bound to a stale record or digest (rule 3).
			countProblem,
			containerProblem,
			hailuoEvidenceProblem(row),
			row.key.provider === "toapis" && !countProblem && !containerProblem
				? videoNumberProblem(row)
				: null,
			closedAbsentProblem(row.d4, filteringFields[row.key.provider], input),
			line ? (line.queues ? null : line.text) : record ? null : poyoAccessMessage,
		].filter((s): s is string => !!s);
		const ordinaryDigest =
			evidence.provider === "poyo"
				? sign(
						"derived-video-terms-v1",
						record?.revision,
						record?.state ?? "disconnected",
						record?.checked_at,
						quote,
						requiresConsent,
						pricing.poyo ?? null,
						pricing.poyoBasis ?? null,
						...reviewManualTerms(row.key, manualPins),
						...(resolved.provider === "poyo" && klingReferences(row.key)
							? [
									videoPreview(resolved, false),
									resolved.inputUrls.map((url) => sign("kling-link-v1", url)),
								]
							: []),
						...(Object.hasOwn(input, "reference_video_urls") && wanGuidance(row.key)
							? [wanGuidancePins[row.key.model], wanGuidanceMaker]
							: []),
						...(resolved.provider === "poyo" && resolved.clips
							? [omniClipPins[row.key.model as keyof typeof omniClipPins]]
							: []),
						...(resolved.provider === "poyo" && resolved.namedSubjects ? [klingSubjectPins] : []),
						body,
						row.contract,
						row.save ?? null,
						bound,
						blockers,
						...(allowance ? [allowance] : []),
						...(scope ? [scope] : []),
					)
				: (isToapisHappyWanReference(row.key) ||
							isExtMedia(row.key) ||
							isSeedance2Text(row.key) ||
							(resolved.provider === "toapis" && resolved.body.tools)) &&
						!line?.queues
					? null
					: sign(
							"derived-video-terms-v1",
							toapisOrigin,
							accessBinding(evidence.access),
							quote,
							requiresConsent,
							body,
							row.contract,
							row.save ?? null,
							bound,
							blockers,
						);
		const digest =
			shared && ordinaryDigest
				? sign(
						resolved.pair ? "shared-pair-terms-v1" : "shared-single-video-terms-v1",
						ordinaryDigest,
						shared,
						...(resolved.trial ? [resolved.stamp] : []),
					)
				: ordinaryDigest;
		return {
			shared,
			line,
			blockers,
			bound,
			jobWording,
			digest,
			quote,
			requiresConsent,
			estimateTerms,
			allowance,
			frameCell,
		};
	}

	async function review(
		owner: string,
		live: DerivedVideoRequest,
		editor?: Editor,
		automatic = true,
	) {
		const resolved = resolve(live, "review");
		if (!resolved) return invalid;
		const { row, provider } = resolved;
		const { record, saved } = await access.current(provider);
		const checked =
			provider === "toapis" && inventory && automatic && saved
				? await inventory.review(live.key, "video")
				: null;
		const pricing = await feeds(now());
		// Sign only after the composer has also finished reading the cleaning settings.
		return members.issue(owner, editor, draft(resolved, saved?.revision ?? 0), async (tx) => {
			const snapshot = await reviewVideoAccess(
				tx,
				row.key,
				saved?.revision ?? null,
				record,
				checked,
				now(),
			);
			if (
				((klingStandardFrameTier(row.key) || isSeedance26Text(row.key) || isPoyoHailuo(row.key)) &&
					reviewManualProblem(row.key, manualPins)) ||
				((sameQueueKey(row.key, c2Key) ||
					flux31Auto(live) ||
					textFrameModel(row.key) === "seedance-2" ||
					isDerivedSeedanceText(row.key) ||
					isExtMedia(row.key) ||
					isKlingOmniReference(row.key) ||
					resolved.trial ||
					resolved.pair ||
					klingStandardFrameTier(row.key) ||
					isKlingNegativePrompt(row.key) ||
					isKling45(row.key) ||
					isMuseVideoStart(row.key) ||
					isSeedance26Text(row.key) ||
					sameQueueKey(row.key, runwayReference) ||
					sameQueueKey(row.key, kling25Text) ||
					isPoyoHailuo(row.key)) &&
					!stillCurrent(live, "review", resolved))
			)
				return invalid;
			const { shared, line, blockers, bound, digest, quote, requiresConsent, estimateTerms } =
				terms(resolved, accessAt(snapshot, now()), pricing);
			if (d4Blocked(row.d4, bound.d4, provider, row.key)) return invalid;
			const details = {
				quote,
				requiresConsent,
				acceptUnknown: false,
				requiresAcknowledgement: requiresAcknowledgement(row.d4),
				// The estimate and Save share one checkbox. G11c transfer terms are separate.
				...((bound.terms || estimateTerms) && { requiresTerms: true, acceptTerms: false }),
				wording: bound,
				blockers,
				...(line && { access: { state: line.state, text: line.text } }),
				...videoPreview(resolved, live.draft.referenceVideo !== undefined),
			};
			if (digest === null) return { ...details, inspection: true as const };
			const id = shared
				? sharedReviewId(now())
				: isWan26Generation(row.key)
					? wanReviewId(now())
					: crypto.randomUUID();
			return { ...details, token: [id, digest, signature(id, digest, owner, live)].join(".") };
		});
	}

	async function submit(owner: string, input: DerivedVideoRequest, editor?: Editor) {
		const live = structuredClone(input);
		const wan = isWan26Generation(live.key);
		const proTrial = proRequested(live);
		const match =
			typeof live.token === "string" &&
			(tokenFormat.exec(live.token) ??
				(proTrial || isHappyWanKey(live.key) || isPoyoHappyWan(live.key)
					? sharedToken.exec(live.token)
					: null) ??
				(wan && wanToken.exec(live.token)));
		if (!match) return invalid;
		const [, id, reviewed, signed] = match;
		const accepted = acceptedBinding(sign, signed, live.acceptUnknown, live.acknowledgeD4);
		// Claims without a separate terms flag keep their original binding for replay.
		const consent =
			live.acceptTerms === undefined
				? accepted
				: sign("accepted-terms-v1", accepted, live.acceptTerms);
		const binding = members.verify(editor, signed, signature(id, reviewed, owner, live), consent);
		if (!binding) return invalid;
		const shared = isSharedOriginal(id);
		const existing = sql`SELECT * FROM image_job WHERE id=${id}`;
		const replay = async (row: ImageJob, db: Parameters<typeof availableReviewSignerIn>[0]) => {
			if (!row.binding || (!shared && hasOriginalClaim(row) && !hasPoyoVideoClick(row)))
				return invalid;
			if (!shared) {
				const currentWan = wanId.test(id);
				const priorBinding = currentWan
					? wanAccepted(row.binding)
					: isPoyoInput(live.key)
						? poyoAccepted(row.binding, row, live.key)
						: acceptedMediaClick(row.binding);
				if (priorBinding !== binding) return invalid;
				if (wan && !currentWan) {
					// Earlier text has no guard. The original frame must match its signed input tag.
					const guard = wanDelivery({ ...row, ...live.key, id }, sign);
					const frame = live.draft.frames?.[0].trim();
					if (frame ? guard?.distinctOutput?.(frame) !== false : guard !== undefined)
						return invalid;
				}
				return { jobId: id };
			}
			if (pairRequested(live)) {
				if (row.binding !== pairBinding(binding)) return invalid;
				const signer = await availableReviewSignerIn(db);
				return signer && validPairClaim(row, signer, "replay") ? { jobId: id } : invalid;
			}
			if (
				(sharedVersion(row.binding) === 6) !== proTrial ||
				!matchesSharedBinding(row.binding, binding)
			)
				return invalid;
			const signer = await availableReviewSignerIn(db);
			return signer && validSharedClaim(row, signer, "replay") ? { jobId: id } : invalid;
		};
		const prior = await installation.use(async (db) => {
			const row = await db.get<ImageJob>(existing);
			return row && replay(row, db);
		});
		if (prior) return prior;
		if (proTrial) {
			if (!shared) return stale;
			if (live.acknowledgeD4) return invalid;
		}
		const resolved = resolve(live, "submit");
		if (!resolved) return stale;
		const { row, body, references, provider, options } = resolved;
		const written = wording(row, resolved.input);
		if (d4Blocked(row.d4, written.d4, provider, row.key)) return invalid;
		// Only a new claim checks the acknowledgement: present exactly when the row is closed-absent.
		if (!acknowledgementMatches(live.acknowledgeD4, row.d4)) return invalid;
		// Separate transfer or Save terms need both acceptances. Estimate acceptance depends on the rechecked quote.
		if (
			resolved.pair || written.terms
				? live.acceptTerms !== true || !live.acceptUnknown
				: live.acceptTerms !== undefined && (!usesEstimateTerms(row.key) || live.acceptUnknown)
		)
			return invalid;
		const context = await access.current(provider);
		// An uncorrelated ToAPIs row (G11a decision 2) has no business ID: its job reads only by the
		// acknowledged task ID, and a lost acknowledgement stays uncertain.
		const uncorrelated = provider === "toapis" && row.recovery === "uncorrelated";
		const business = provider === "toapis" && !uncorrelated ? `siluet-${id}` : null;
		const target: VideoTarget =
			provider === "poyo"
				? {
						provider,
						body,
						...((klingReferences(row.key) || body.input.kling_elements) && {
							referenceKey: row.key,
						}),
					}
				: {
						provider,
						body,
						business,
						objects: row.submitObjects,
						...(isExtMedia(row.key) && { referenceKey: row.key }),
						...((isKlingNegativePrompt(row.key) || isKlingOmniReference(row.key)) && {
							checkTaskPrivacy: true,
						}),
						statuses: row.submitStatuses,
					};
		const ticket = prompts?.enter();
		if (ticket === null) return closing;
		const claim = await members
			.claim(owner, editor, id, draft(resolved, context.saved?.revision ?? 0), async (tx) => {
				const competing = await tx.get<ImageJob>(existing);
				if (competing) return replay(competing, tx);
				const snapshot = await readVideoAccess(
					tx,
					live.key,
					context.saved?.revision ?? null,
					now(),
				);
				const pricing = await feeds(now());
				const until = await nextProviderStart(tx, provider, "submit", now());
				const protectedInput = isPoyoInput(row.key);
				const time = now();
				const evidence = accessAt(snapshot, time);
				const revision = videoAccessRevision(evidence);
				// A re-pin, withdrawal or removal during the asynchronous checks also stales
				// all settings on these keys. Claimed replay has already returned.
				if (
					(resolved.trial ||
						protectedInput ||
						flux31Auto(live) ||
						sameQueueKey(live.key, kling25Text) ||
						sameQueueKey(live.key, c2Key) ||
						textFrameModel(live.key) === "seedance-2" ||
						isHappyWanKey(live.key) ||
						isFlashFrame(live.key) ||
						isDerivedSeedanceText(live.key) ||
						isSeedance2Frame(live.key) ||
						isPoyoHappyWan(live.key) ||
						isVeoImage(live.key) ||
						usesEstimateTerms(live.key) ||
						isMagiKey(live.key) ||
						usesH3Evidence(live.key) ||
						isExtMedia(live.key) ||
						isGrokMedia(live.key) ||
						isWan26Generation(live.key) ||
						isKlingNegativePrompt(live.key) ||
						isKlingOmniMedia(live.key) ||
						isKling4Media(live.key) ||
						isHailuoFrame(live.key) ||
						isPoyoHailuo(live.key) ||
						isHailuoText(live.key) ||
						row.fields.some((field) => field.kind === "number") ||
						isLegacyKlingFrame(live.key) ||
						(live.key.provider === "toapis" && isViduModel(live.key.model)) ||
						isHappyHorseFrame(live.key) ||
						isHappyHorseReference(live.key)) &&
					!stillCurrent(live, "submit", resolved)
				)
					return stale;
				const current = terms(resolved, evidence, pricing);
				if (
					!context.saved ||
					revision !== context.saved.revision ||
					(wan && !wanId.test(id)) ||
					shared !== !!current.shared ||
					current.digest !== reviewed ||
					current.blockers.length
				)
					return stale;
				// Consent is checked after the digest, so an expired known price is stale, not invalid.
				if (current.requiresConsent && !live.acceptUnknown) return invalid;
				if (current.estimateTerms && live.acceptTerms !== true) return invalid;
				if (until > time) return { error: "cooldown" as const, until };
				const c2 = resolved.provider === "poyo" && resolved.scope === c2Profile;
				const liveSigner = await claimSigner(
					tx,
					sign,
					shared || c2 || sealsInput(row.key),
					(signer) => signature(id, reviewed, owner, live, signer),
				);
				if (typeof liveSigner !== "function") return liveSigner;
				const save = row.save?.seconds ?? null;
				// Counted by role, in the order the links are sent.
				const mixed =
					resolved.provider === "toapis" && isExtMixed(row.key)
						? {
								inputs: [...references, ...resolved.clips, ...resolved.sounds],
								counts: {
									v: 1 as const,
									image: references.length,
									video: resolved.clips.length,
									audio: resolved.sounds.length,
								},
							}
						: undefined;
				const referenceLimit = isExtReference(row.key) ? row.references?.max : undefined;
				const contract =
					live.key.provider === "toapis" && live.key.route === "POST /v1/videos/generations"
						? toapisVideoJobContract(
								{ ...live.key, provider: live.key.provider, route: live.key.route },
								row.contract,
								row.basis,
								// 2.5 flash sends its documented default `output_format: "mp4"` explicitly.
								row.fixed?.output_format === "mp4" ? "mp4" : undefined,
								{
									...(wan
										? { wanInputs: { v: 1, audio: live.draft.referenceAudio !== undefined } }
										: requiresInputProof(row.key) && {
												imageInput: frameInputProof(
													liveSigner,
													id,
													row.key,
													mixed?.inputs ??
														(row.key.operation === "image-reference-to-video"
															? references
															: resolved.frames),
													{
														rowDigest: row.contract,
														revision: row.basis,
														referenceLimit,
														mediaCounts: mixed?.counts,
													},
												),
											}),
									...(mixed
										? { mediaCounts: mixed.counts }
										: isToapisHappyWanReference(row.key)
											? {
													mediaCounts: {
														v: 1,
														image: references.length,
														audio: live.draft.referenceAudio ? 1 : 0,
													},
												}
											: seedanceReferenceKind(row.key) === "image-audio"
												? {
														mediaCounts: seedanceImageAudioCounts(
															references.length,
															live.draft.referenceAudioUrls?.length,
														),
													}
												: { references: references.length || undefined, referenceLimit }),
									...(uncorrelated
										? {
												uncorrelated: true as const,
												submitObjects: row.submitObjects ?? ["generation.task"],
											}
										: row.submitObjects && { submitObjects: row.submitObjects }),
									...(row.containerNote !== undefined && { containerChecked: true as const }),
								},
							)
						: resolved.provider === "poyo" && resolved.scope === c2Profile
							? c2Contract(
									liveSigner,
									{ id, revision: context.saved.revision, binding },
									row.contract,
									resolved.body,
								)
							: videoJobContract(row.key, row.contract, {
									frames:
										klingReferences(row.key) && resolved.frames.length
											? ["start"]
											: row.frames?.map(({ role }) => role),
									subjectViews:
										resolved.provider === "poyo"
											? resolved.subjects?.map((group) => group.length)
											: undefined,
									namedSubjects:
										resolved.provider === "poyo"
											? resolved.namedSubjects?.map(
													({ name, views }) =>
														[Number(name.slice("element_".length)), views?.length ?? 1] as const,
												)
											: undefined,
									references: row.references ? references.length : undefined,
									referenceVideo: live.draft.referenceVideo !== undefined,
									referenceVideos:
										resolved.provider === "poyo" ? resolved.clips?.length : undefined,
									...(isHappyWanReference(row.key) && {
										referenceAudio: live.draft.referenceAudio !== undefined,
									}),
									frameAllowance: current.allowance,
									frameCell: current.frameCell,
								});
				const claimBinding = shared
					? resolved.pair
						? pairBinding(binding)
						: resolved.trial
							? sharedSinglePrefix(6) + binding
							: sharedSingleBinding(binding)
					: wan
						? wanBinding(
								liveSigner,
								id,
								contract,
								binding,
								resolved.frames[0],
								live.draft.referenceAudio?.trim(),
							)
						: protectedInput && resolved.provider === "poyo"
							? poyoBinding(liveSigner, id, contract, binding, resolved.inputUrls)
							: resolved.provider === "toapis" && signsMedia(row.key)
								? mediaBinding(
										liveSigner,
										{ id, ...row.key, business_id: business, contract, save_seconds: save },
										binding,
										resolved.body,
									)
								: binding;
				const disclosures = statements(current.jobWording);
				const storedTerms = wan
					? wanTerms(
							disclosures,
							row.key.operation,
							context.saved.revision,
							live.draft.referenceAudio !== undefined,
						)
					: disclosures;
				const quote = JSON.stringify(current.quote);
				const accepted_unknown = Number(live.acceptUnknown);
				const video_terms = JSON.stringify(storedTerms);
				let issued: ReturnType<typeof issueSharedClaim> | undefined;
				if (current.shared) {
					const agreement = {
						id,
						provider,
						model: row.key.model,
						operation: row.key.operation,
						revision: context.saved.revision,
						binding: claimBinding,
						quote,
						accepted_unknown,
						video_terms,
						save_seconds: save,
						business_id: business,
						created_at: time,
					};
					if (current.shared.kind === "video-and-last-frame") {
						const pair = issuePairClaim(
							liveSigner,
							agreement,
							current.shared,
							target,
							context.saved.key,
						);
						if (!pair) return invalid;
						issued = pair;
					} else {
						issued = issueSharedClaim(
							liveSigner,
							agreement,
							contract,
							current.shared,
							target,
							context.saved.key,
							resolved.stamp,
						);
						if (!issued) return invalid;
					}
				}
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,model,operation,quote,accepted_unknown,state,created_at,poll_deadline,video_terms,business_id,save_seconds,contract)
						VALUES(${id},${claimBinding},${provider},${context.saved.revision},${row.key.model},${row.key.operation},${quote},${accepted_unknown},'submitting',${time},${time + videoClaimWindowMs},${video_terms},${business},${save},${issued?.contract ?? contract})`);
				const unsent = resolved.trial && !issued?.proof;
				if (resolved.trial) {
					// Without a proof this trial can never be sent. Settle it in this transaction,
					// so a restart never implies a possible send.
					if (unsent) await skipImageSend(tx, id, "interrupted", time, null);
					const stored = await tx.get<ImageJob & { dispatch_started_at: number | null }>(existing);
					if (
						!stored ||
						stored.state !== (unsent ? "rejected" : "submitting") ||
						stored.skipped !== (unsent ? "interrupted" : null) ||
						stored.submission_recorded_at !== (unsent ? time : null) ||
						stored.task_id !== null ||
						stored.dispatch_started_at !== null ||
						!validSharedClaim(stored, liveSigner, "replay")
					)
						throw new DraftContractChanged();
				}
				return {
					// The checks before commit need the key field. An unsent trial gets no
					// credential and skips the send callback below.
					key: unsent ? "" : context.saved.key,
					proof: issued?.proof,
					standalone: !!resolved.trial,
					...((sameQueueKey(row.key, c2Key) ||
						flux31Auto(live) ||
						textFrameModel(row.key) === "seedance-2" ||
						isDerivedSeedanceText(row.key) ||
						isExtMedia(row.key) ||
						isKlingOmniReference(row.key) ||
						resolved.trial ||
						resolved.pair ||
						klingStandardFrameTier(row.key) ||
						isKling45(row.key) ||
						isMuseVideoStart(row.key) ||
						isSeedance26Text(row.key) ||
						sameQueueKey(row.key, runwayReference) ||
						sameQueueKey(row.key, kling25Text) ||
						isPoyoHailuo(row.key)) && {
						currentEvidence: () =>
							!reviewManualProblem(row.key, manualPins) && stillCurrent(live, "submit", resolved),
					}),
					storage: prompts && (await readPromptStorageIn(tx)),
					quoteExpiry: reviewPriceExpiry(current.quote),
					listedAt:
						evidence.provider === "toapis" ? (evidence.access.checkedAt ?? undefined) : undefined,
				};
			})
			// The save is queued before the claim leaves admission, so shutdown drains it.
			.then((result) => {
				if ("storage" in result && result.storage)
					prompts?.save(id, result.storage, () =>
						fieldSnapshot(
							"video",
							row.key,
							body,
							options,
							resolved.pair
								? [...row.fields, { wire: "return_last_frame", kind: "boolean" }]
								: row.fields,
						),
					);
				return result;
			})
			.finally(() => ticket?.leave());
		// A stale claim answers with a fresh Review, which sends nothing to the provider.
		if ("error" in claim && claim.error === "stale") {
			const fresh = await review(owner, live, editor, false);
			return "error" in fresh ? stale : { error: "stale" as const, review: fresh };
		}
		if (!("key" in claim) || typeof claim.key !== "string") return claim;
		// Only the transaction that inserted the job can dispatch.
		await members.dispatch(id, async () => {
			if (resolved.trial && !claim.proof) return;
			if (resolved.pair && !offlinePair?.()) {
				await installation.use((db) =>
					db.transaction((tx) => skipImageSend(tx, id, "interrupted", now(), null), {
						behavior: "immediate",
					}),
				);
				return;
			}
			if (provider === "poyo" || business !== null || uncorrelated)
				await dispatch(id, claim.key, target, claim.proof);
		});
		return { jobId: id };
	}

	return { review, submit };
}
