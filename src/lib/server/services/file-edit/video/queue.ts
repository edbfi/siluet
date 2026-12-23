import { timingSafeEqual } from "node:crypto";
import type { StagedMediaDescriptor } from "../../../../shared/media-staging/descriptor";
import { type InventoryKey, modelAccessAt } from "../../../../shared/providers/inventory";
import { toapisOrigin } from "../../../../shared/providers/toapis-origin";
import { klingStandardFrameTier } from "../../../../shared/video-studio/kling-standard";
import { isKling45 } from "../../../../shared/video-studio/kling45";
import { isMuseVideoStart } from "../../../../shared/video-studio/muse-video";
import { isPixverseV7 } from "../../../../shared/video-studio/pixverse";
import { isPoyoHailuoStart } from "../../../../shared/video-studio/poyo-hailuo";
import type { InstallationTransaction } from "../../../db/installation";
import { inventoryAccess } from "../../../db/inventory-store";
import { isPoyoKling4 } from "../../../providers/poyo/catalog/video/kling4";
import { isVeoImage } from "../../../providers/poyo/catalog/video/schemas";
import { reviewManualProblem } from "../../../providers/poyo/review-manuals";
import { measuredFlashEvidence } from "../../../providers/toapis/flash-edit";
import { toapisVideoUploadUrl } from "../../../providers/toapis/upload";
import { type PoyoVideoAccess, poyoAccessQuery } from "../../providers/video-access";
import {
	acknowledgementMatches,
	d4Blocked,
	requiresAcknowledgement,
} from "../../queue/acknowledgement";
import { claimSigner, sealsInput } from "../../queue/contracts/sealed-input";
import { type DerivedVideoRows, derivedVideoRows } from "../../queue/derived-video";
import { derivedVideoWording } from "../../queue/derived-video/review";
import { parseReviewToken } from "../acceptance";
import { derivedFileBinding } from "../accepted-binding";
import { type Answer, closing, invalid, stale, unavailable } from "../admission/answer";
import type { FileScope } from "../draft-review";
import { type LocalMp4Request, localEditSave, localMp4Send, mp4Slots } from "../local-mp4";
import type { MiniMp4Request } from "../mini-mp4";
import type { MiniWavRequest } from "../mini-wav";
import {
	localFlashMp4Qualified as releasedFlashMp4Qualified,
	localMp4AudioQualified as releasedLocalMp4AudioQualified,
	localMp4Qualified as releasedLocalMp4Qualified,
	localMiniMp4Qualified as releasedMiniMp4Qualified,
} from "../mp4-qualification";
import { reviewStages } from "../pending";
import type { FileQueueContext } from "../queue";
import { sizeRefusal } from "../staged-files";
import {
	type DerivedVideoFileRequest,
	handlePositions,
	type StagedVideoRequest,
	shapeTier,
	stagedFrameRefusal,
	unqualifiedLocalFrames,
	type VideoReferenceFileRequest,
} from "../video-frames";
import { referenceFileDisclosure } from "../video-references";
import {
	frameIntent,
	frameSubmission,
	type ResolvedVideoFile,
	resolveVideoFile,
} from "./poyo/request";
import { frameReviewPreview, renewFrames } from "./poyo/review";
import { poyoReviewTerms } from "./poyo/terms";
import { type VideoFileRequest, videoFilePrefix, videoReviewTokens } from "./review-token";
import { createExtensionQueue, type ExtensionFixture } from "./toapis/extension-queue";
import {
	type MiniFileRequest,
	miniIntent,
	miniSubmission,
	renewMiniFiles,
	resolveMiniFile,
} from "./toapis/mini-request";
import { miniReviewTerms } from "./toapis/mini-terms";
import { mp4ReviewBinding } from "./toapis/mp4-binding";
import { miniPreview, mp4Preview } from "./toapis/preview";

export type VideoFileOptions = {
	/** Offline M8a requires this evidence reader and an injected draft transport. */
	testOnlyExtension?: ExtensionFixture;
	/** Where derived frame rows resolve, and what their Review binds (G8c). */
	videoRows?: DerivedVideoRows;
	videoWording?: typeof derivedVideoWording;
	/** What an H3 Max local-reference Review (G8d) discloses; tests stand in for an earlier wording. */
	referenceDisclosure?: typeof referenceFileDisclosure;
	localFlashMp4Qualified?: boolean;
	readMeasuredFlashEvidence?: typeof measuredFlashEvidence;
	localMp4Qualified?: boolean;
	localMp4AudioQualified?: boolean;
	localMiniMp4Qualified?: boolean;
};

export function createVideoFileQueue(
	context: FileQueueContext,
	{
		testOnlyExtension,
		videoRows = derivedVideoRows,
		videoWording = derivedVideoWording,
		referenceDisclosure = referenceFileDisclosure,
		localFlashMp4Qualified = releasedFlashMp4Qualified,
		readMeasuredFlashEvidence = measuredFlashEvidence,
		localMp4Qualified = releasedLocalMp4Qualified,
		localMiniMp4Qualified = releasedMiniMp4Qualified,
		localMp4AudioQualified = releasedLocalMp4AudioQualified,
	}: VideoFileOptions,
) {
	const {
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
	} = context;
	const { videoSignature, videoToken } = videoReviewTokens(mac);
	const { mp4Intent, mp4Terms } = mp4ReviewBinding(
		mac,
		now,
		localMp4AudioQualified,
		readMeasuredFlashEvidence,
	);
	const miniFileTerms = miniReviewTerms(mac, now, videoWording, batches);
	const { localVideoWording, videoTermsFor, frameTermsNow, videoBlockers } = poyoReviewTerms(
		mac,
		now,
		videoWording,
		referenceDisclosure,
		batches,
		manualPins,
	);

	// Snapshot both permissions before the asynchronous checks. A row can lose
	// local-frame approval without changing its public request contract.
	function currentRow(
		live: StagedVideoRequest,
		{ contract, localFrames }: ResolvedVideoFile["row"],
	) {
		return () => {
			const latest = resolveVideoFile(live, videoRows)?.row;
			return latest?.contract === contract && latest.localFrames === localFrames;
		};
	}

	/** The key's balance-verified record, held only while its saved key still reads. */
	async function poyoRecord() {
		const record = await db.use((tx) => tx.get<PoyoVideoAccess>(poyoAccessQuery));
		const saved = record ? await credential("poyo", record.revision, "poyo-balance") : null;
		return saved && record ? { record, saved } : { record: null, saved: null };
	}

	/**
	 * A frame Queue (G8c) replays an exact claim from storage before resolving the row. New
	 * claims verify the signature, then check access, blockers, frame shape, terms and consent
	 * before any upload.
	 */
	async function submitVideoFile(scope: FileScope, live: VideoFileRequest): Promise<Answer> {
		const match = parseReviewToken(live.token, videoFilePrefix(live));
		if (!match) return invalid;
		const { id, terms, categories, signed, token } = match;
		const baseBinding = derivedFileBinding(mac, scope.owner, token, live);
		// Pre-amendment Queue bodies omit acceptTerms and keep their original binding.
		const binding = boundFor(
			scope,
			live.acceptTerms ? mac("derived-video-file-accepted-v1", baseBinding) : baseBinding,
		);
		const { lookup, replay } = replayer(scope, id, binding, undefined, live.key);
		const prior = await lookup();
		if (prior) return replay(prior);
		const expected = videoSignature(id, terms, scope, live);
		if (!timingSafeEqual(Buffer.from(signed), Buffer.from(signedFor(scope, expected, categories))))
			return invalid;
		const proof = verifyPending(scope, live.slots, categories);
		if (proof?.error) return proof;
		// The upload comes before the seal, so a lost key must be refused here and not at the handoff.
		const signer = (trx: InstallationTransaction) =>
			claimSigner(trx, mac, sealsInput(live.key), (sign) =>
				videoReviewTokens(sign).videoSignature(id, terms, scope, live),
			);
		const claim = { proof, id, terms, binding, live, lookup, replay, signer };
		if ("mp4" in live) {
			return admit(scope, {
				...claim,
				...mp4Intent(live),
				send: localMp4Send(live, `siluet-${id}`),
				claimed: live.handles,
				uploads: [1],
				video: { acceptTerms: live.acceptTerms, save: localEditSave.seconds },
				termsNow(revision, feeds, setting, modes, access) {
					return access ? mp4Terms(live, revision, feeds, setting, modes[0], access) : null;
				},
			});
		}
		if (
			"miniMp4" in live ||
			"wav" in live ||
			(live.input.provider === "toapis" && !live.referenceFiles)
		) {
			const resolved = resolveMiniFile(live, videoRows);
			if (!resolved) return stale();
			if (
				live.acknowledgeD4 ||
				d4Blocked(resolved.row.d4, videoWording(resolved.row, resolved.body).d4, "toapis")
			)
				return invalid;
			const business = `siluet-${id}`;
			return admit(scope, {
				...claim,
				...miniSubmission(live, resolved, business),
				termsNow(revision, feeds, setting, modes, access) {
					return access
						? miniFileTerms(live, resolved, revision, feeds, setting, modes, access)
						: null;
				},
			});
		}
		const resolved = resolveVideoFile(live, videoRows);
		if (!resolved) return stale();
		const { row, body } = resolved;
		if (!live.referenceFiles && !row.localFrames) return unqualifiedLocalFrames;
		if (d4Blocked(row.d4, videoWording(row, body.input).d4, row.key.provider)) return invalid;
		// Only a new claim checks the acknowledgement: present exactly when the row is closed-absent.
		if (!acknowledgementMatches(live.acknowledgeD4, row.d4)) return invalid;
		if (shapeTier(row, body.input, live) === "invalid") return invalid;
		const recheckEvidence =
			klingStandardFrameTier(live.key) ||
			isPoyoHailuoStart(live.key) ||
			isPixverseV7(live.key) ||
			isKling45(live.key) ||
			isMuseVideoStart(live.key);
		const current = currentRow(live, row);
		return admit(scope, {
			...claim,
			termsNow: () => null,
			...frameSubmission(live, resolved),
			video: {
				acceptTerms: live.acceptTerms === true,
				poyo: {
					...(recheckEvidence && {
						currentEvidence: () => current() && !reviewManualProblem(live.key, manualPins),
					}),
					async check(trx, modes, revision) {
						const record = await trx.get<PoyoVideoAccess>(poyoAccessQuery);
						if (!record || record.revision !== revision) return { refused: stale() };
						if (videoBlockers(row, body, record).length) return { refused: stale() };
						const tier = shapeTier(row, body.input, live);
						if (tier === "invalid") return { refused: invalid };
						const shape = tier ? stagedFrameRefusal(row, body.input, tier, live, modes) : null;
						return shape ? { refused: shape } : { record };
					},
					termsNow(revision, feeds, setting, modes, record) {
						// The feed lookup can cross a catalog withdrawal or schema change.
						if ((recheckEvidence || isPoyoKling4(live.key) || isVeoImage(live.key)) && !current())
							return null;
						return frameTermsNow(live, resolved, revision, feeds, setting, modes, record);
					},
				},
				save: row.save?.seconds ?? null,
			},
		});
	}

	/**
	 * A Poyo.ai frame file Review (G8c) or H3 Max reference file Review (G8d): a frame row must have
	 * qualified local frames; a file over the upload limit answers before anything is read; each
	 * distinct stage is reviewed once. Check every applicable frame before issuing a token.
	 */
	async function reviewVideoFile(scope: FileScope, live: StagedVideoRequest) {
		const resolved = resolveVideoFile(live, videoRows);
		if (!resolved) return invalid;
		const { row, body } = resolved;
		if (!live.referenceFiles && !row.localFrames) return unqualifiedLocalFrames;
		const tooLarge = sizeRefusal(live);
		if (tooLarge) return tooLarge;
		const tier = shapeTier(row, body.input, live);
		if (tier === "invalid") return invalid;
		if (d4Blocked(row.d4, videoWording(row, body.input).d4, row.key.provider)) return invalid;
		const current = currentRow(live, row);
		const [{ record, saved }, feeds, setting] = await Promise.all([
			poyoRecord(),
			loadFeeds(now()),
			readCleaning().catch(() => null),
		]);
		if (!setting) return unavailable;
		const result = await reviewStages(
			stages,
			scope,
			live.handles.map(({ stage }) => stage),
			setting,
		);
		if ("stale" in result) return stale(handlePositions(live, result.stale));
		const renewed = renewFrames(live, resolved, tier, result.reviewed, scope.pending);
		if ("error" in renewed) return renewed;
		const { reviewed, frame, pendingFrame } = renewed;
		const bound = localVideoWording(
			row,
			body,
			frame,
			pendingFrame,
			live,
			result.reviewed,
			scope.pending?.handles,
		);
		const blockers = videoBlockers(row, body, record);
		const terms = videoTermsFor(
			reviewed,
			resolved,
			bound,
			blockers,
			record,
			saved?.revision ?? null,
			feeds,
			setting,
			result.reviewed,
		);
		if (!terms) return stale(live.files.map(({ position }) => position));
		const id = crypto.randomUUID();
		return issue(
			scope,
			reviewed,
			frameIntent(reviewed, resolved),
			saved?.revision ?? 0,
			setting,
			result.reviewed,
			terms,
			{
				files: reviewed.files.map(({ position, stage }) => ({ position, stage })),
				token: videoToken(id, terms.terms, scope, reviewed),
				quote: terms.quote,
				uploadDisclosure: terms.disclosure,
				wording: bound,
				blockers,
				...frameReviewPreview(live, resolved, result.reviewed),
				requiresConsent: terms.requiresConsent,
				acceptUnknown: false,
				requiresAcknowledgement: requiresAcknowledgement(row.d4),
			},
			klingStandardFrameTier(live.key) || isPoyoHailuoStart(live.key)
				? async () => current() && !reviewManualProblem(live.key, manualPins)
				: isKling45(live.key) || isMuseVideoStart(live.key)
					? async () => current()
					: undefined,
		);
	}

	const miniQualified =
		batches && localMp4Qualified && localMp4AudioQualified && localMiniMp4Qualified;
	const mp4Qualified = (live: LocalMp4Request) =>
		localMp4Qualified && (!live.flash || (localFlashMp4Qualified && batches));

	function videoInventory(key: InventoryKey, revision: number | undefined) {
		return db.use((tx) =>
			inventoryAccess(
				tx,
				{
					origin: toapisOrigin,
					scope: "video",
					key,
					readable: revision ?? null,
				},
				now(),
			),
		);
	}

	async function reviewMp4(scope: FileScope, live: LocalMp4Request) {
		const [saved, feeds, setting] = await Promise.all([
			credential("toapis", undefined, "toapis-video"),
			loadFeeds(now()),
			readCleaning().catch(() => null),
		]);
		if (!setting) return unavailable;
		const result = await reviewStages(stages, scope, [live.files[0].stage], setting);
		if ("stale" in result) return stale([1]);
		const [mode] = result.reviewed;
		const reviewed = { ...live, ...mp4Slots(mode.descriptor) };
		if (scope.pending) scope.pending.unresolved.push("video properties");
		const snapshot = await videoInventory(live.key, saved?.revision);
		const access = modelAccessAt(snapshot, now());
		const terms = mp4Terms(
			reviewed,
			saved?.revision ?? null,
			feeds,
			setting,
			mode,
			access,
			!!scope.pending,
		);
		if (!terms) return invalid;
		const id = crypto.randomUUID();
		const answer = await issue(
			scope,
			reviewed,
			mp4Intent(reviewed),
			saved?.revision ?? 0,
			setting,
			[mode],
			terms,
			{
				files: reviewed.files,
				token: videoToken(id, terms.terms, scope, reviewed),
				quote: terms.quote,
				uploadEndpoint: toapisVideoUploadUrl,
				uploadDisclosure: terms.disclosure,
				disclosures: terms.statements,
				...terms.consent,
				blockers: terms.blockers,
				access: { state: terms.access.state, text: terms.access.text },
				...mp4Preview(live),
				requiresConsent: true,
				requiresAcknowledgement: false,
			},
			confirmListing("video", live.key, access),
		);
		if ("error" in answer) return answer;
		return modelAccessAt(access, now()).state === access.state ? answer : stale();
	}

	async function reviewMiniFile<T extends MiniFileRequest>(scope: FileScope, live: T) {
		const resolved = resolveMiniFile(live, videoRows);
		if (!resolved) return invalid;
		const tooLarge = sizeRefusal(live);
		if (tooLarge) return tooLarge;
		const { row, body } = resolved;
		const [saved, feeds, setting] = await Promise.all([
			credential("toapis", undefined, "toapis-video"),
			loadFeeds(now()),
			readCleaning().catch(() => null),
		]);
		if (!setting) return unavailable;
		const result = await reviewStages<StagedMediaDescriptor>(
			stages,
			scope,
			live.handles.map((h) => h.stage),
			setting,
		);
		const positions = live.files.map((f) => f.position);
		if ("stale" in result)
			return stale(result.stale.flatMap((i) => live.handles[i].positions).sort((a, b) => a - b));
		const reviewed = renewMiniFiles(live, result.reviewed, scope.pending);
		if (!reviewed) return stale(positions);
		if ("error" in reviewed) return reviewed;
		const snapshot = await videoInventory(live.key, saved?.revision);
		const access = modelAccessAt(snapshot, now());
		const terms = miniFileTerms(
			reviewed,
			resolved,
			saved?.revision ?? null,
			feeds,
			setting,
			result.reviewed,
			access,
			scope.pending?.handles,
		);
		if (!terms) return "miniMp4" in live ? invalid : stale(positions);
		if (!body.prompt || d4Blocked(row.d4, terms.bound.d4, "toapis")) return invalid;
		const id = crypto.randomUUID();
		const answer = await issue(
			scope,
			reviewed,
			miniIntent(reviewed, resolved),
			saved?.revision ?? 0,
			setting,
			result.reviewed,
			terms,
			{
				// Both renewal paths preserve the input's slot and descriptor kind.
				files: reviewed.files as T["files"],
				token: videoToken(id, terms.terms, scope, reviewed),
				quote: terms.quote,
				uploadDisclosure: terms.disclosure,
				wording: terms.bound,
				blockers: terms.blockers,
				access: { state: terms.access.state, text: terms.access.text },
				...miniPreview(live, body, body.prompt),
				requiresConsent: true,
				acceptUnknown: false,
				requiresAcknowledgement: false,
			},
			confirmListing("video", live.key, access),
		);
		if ("error" in answer) return answer;
		return modelAccessAt(access, now()).state === access.state ? answer : stale();
	}

	return {
		extension: createExtensionQueue(context, testOnlyExtension),
		/** A derived frame request with local frames (G8c), on the video routes. */
		frames: {
			review: async (scope: FileScope, live: DerivedVideoFileRequest) =>
				isClosed()
					? closing
					: live.input.provider === "toapis"
						? reviewMiniFile(scope, live)
						: reviewVideoFile(scope, live),
			// While shutting down, a frame Queue answers `closing` and keeps its Retry, as an edit does.
			submit: (scope: FileScope, live: DerivedVideoFileRequest) =>
				isClosed() ? Promise.resolve(closing) : supervise(submitVideoFile(scope, live)),
		},
		references: {
			review: async (scope: FileScope, live: VideoReferenceFileRequest) =>
				isClosed() ? closing : reviewVideoFile(scope, live),
			submit: (scope: FileScope, live: VideoReferenceFileRequest) =>
				isClosed() ? Promise.resolve(closing) : supervise(submitVideoFile(scope, live)),
		},
		mp4: {
			review: async (scope: FileScope, live: LocalMp4Request) =>
				!mp4Qualified(live) ? invalid : isClosed() ? closing : reviewMp4(scope, live),
			submit: (scope: FileScope, live: LocalMp4Request) =>
				!mp4Qualified(live)
					? Promise.resolve(invalid)
					: isClosed()
						? Promise.resolve(closing)
						: supervise(submitVideoFile(scope, live)),
		},
		miniMp4: {
			review: async (scope: FileScope, live: MiniMp4Request) =>
				!miniQualified ? invalid : isClosed() ? closing : reviewMiniFile(scope, live),
			submit: (scope: FileScope, live: MiniMp4Request) =>
				!miniQualified
					? Promise.resolve(invalid)
					: isClosed()
						? Promise.resolve(closing)
						: supervise(submitVideoFile(scope, live)),
		},
		wav: {
			review: async (scope: FileScope, live: MiniWavRequest) =>
				isClosed() ? closing : reviewMiniFile(scope, live),
			submit: (scope: FileScope, live: MiniWavRequest) =>
				isClosed() ? Promise.resolve(closing) : supervise(submitVideoFile(scope, live)),
		},
	};
}
