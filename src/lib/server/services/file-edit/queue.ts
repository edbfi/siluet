import { createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import {
	fileByteLimit,
	fileDisclosure,
	fileUploadRoutes,
	neutralFilename,
	retryStatement,
} from "../../../shared/image-studio/file-edit";
import { localReferenceLimit } from "../../../shared/image-studio/references";
import { redactPrompt } from "../../../shared/image-studio/review";
import { estimateReviewPrice, reviewPriceExpiry } from "../../../shared/image-studio/review-price";
import { filteringFields, queueEvidenceProblem } from "../../../shared/media-catalog/filtering";
import { modelLabel } from "../../../shared/media-catalog/model-name";
import type { QueueReferences } from "../../../shared/media-catalog/queue-row";
import {
	flashEditOperation,
	seedanceEditOperation,
	seedreamRoutes,
} from "../../../shared/media-catalog/registry";
import {
	miniImageAudioKey,
	miniLocalFrameKey,
} from "../../../shared/media-catalog/toapis-video-rows";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import type { StagedMediaDescriptor } from "../../../shared/media-staging/descriptor";
import { maxMp4SentBytes, maxWavSentBytes } from "../../../shared/media-staging/limits";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import type { PriceEstimate } from "../../../shared/pricing/estimate";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import {
	accessBinding,
	accessLine,
	accessQueues,
	type InventoryKey,
	type InventoryScope,
	isFresh,
	type ModelAccess,
} from "../../../shared/providers/inventory";
import { videoRatioFor } from "../../../shared/video-studio/derived-video";
import {
	type DerivedVideoWording,
	derivedVideoWording,
} from "../../../shared/video-studio/derived-video-review";
import {
	h3LocalReferenceRisk,
	isH3LocalReference,
} from "../../../shared/video-studio/h3-local-references";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import { saveLimitProblem } from "../../../shared/video-studio/save-profile";
import { seedanceImageAudioCounts } from "../../../shared/video-studio/seedance-references";
import { fallbackPriceDisclosure } from "../../../shared/video-studio/seedance-review";
import { idleMs, lifetimeMs } from "../../db/access-store";
import { DraftDispatchFull, DraftReceiptExpired } from "../../db/draft-batch";
import { claimFileSlots } from "../../db/file-attempt";
import { fileDispatchFull } from "../../db/file-dispatch";
import { credentialPermitsImage, imageCredentialAccess } from "../../db/image-credential-access";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { inventoryAccess, inventoryListedSql } from "../../db/inventory-store";
import { mediaCleaning, readCleaningIn } from "../../db/media-cleaning";
import { imagePollWindowMs, videoClaimWindowMs } from "../../db/poll-windows";
import { type PromptStorage, readPromptStorageIn } from "../../db/prompt-storage";
import { submitCooldown } from "../../db/provider-gate";
import type { providerStore } from "../../db/provider-store";
import { type ReviewManualPins, reviewManualTerms } from "../../providers/poyo/review-manuals";
import {
	measuredFlashEvidence,
	measuredFlashEvidenceProblem,
	measuredFlashReviewEvidence,
} from "../../providers/toapis/flash-edit";
import { toapisAudioUploadUrl, toapisVideoUploadUrl } from "../../providers/toapis/upload";
import { recordCopyLine } from "../diagnostics/copy-events";
import type { RecordInput } from "../diagnostics/redaction";
import { cleanupRules } from "../media-cleanup/rules";
import { type FileStages, StageError, type StageMode } from "../media-staging/stages";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import type { PromptClaims } from "../prompts/claims";
import { bodySnapshot, fieldSnapshot } from "../prompts/snapshot";
import type { Inventory } from "../providers/inventory";
import {
	type PoyoVideoAccess,
	poyoAccessMessage,
	poyoAccessQuery,
} from "../providers/video-access";
import {
	acknowledgementMatches,
	d4Blocked,
	requiresAcknowledgement,
} from "../queue/acknowledgement";
import { flashEditRevision, toapisVideoJobContract, videoJobContract } from "../queue/contract";
import {
	type DerivedRows,
	derivedImageContract,
	derivedRows,
	type ImageContracts,
} from "../queue/derived";
import {
	type DerivedVideoRows,
	derivedVideoRows,
	resolveDerivedVideo,
	statements,
} from "../queue/derived-video";
import { closedAbsentProblem } from "../queue/video";
import {
	type Acceptance,
	acceptanceTerms,
	acceptedDisclosure,
	changed,
	parseReviewToken,
	provisionalTokens,
} from "./acceptance";
import {
	acceptedFileBinding,
	derivedFileBinding,
	r1bReviewSignature,
	signedSlots,
} from "./accepted-binding";
import type { fileDispatcher } from "./dispatch";
import type { createDraftBatches } from "./draft-batches";
import { createDraftClaims } from "./draft-claim";
import { checkedDraft, draftIdentity, type ResolvedDraft } from "./draft-identity";
import { createDraftLine } from "./draft-line";
import {
	type AcceptedComposer,
	draftReview,
	type FileIntent,
	type FileScope,
	fileDraft,
	slotModes,
} from "./draft-review";
import {
	recordPendingReference,
	renewedReferences,
	shapeRefusal,
	uploadRefusal,
} from "./image/references";
import { resolveImage } from "./image/resolution";
import { imageReviewBinding } from "./image/review-binding";
import { derivedIntent, derivedSend, imageClaim, seedreamIntent } from "./image/submission";
import {
	clipDisclosure,
	flashMp4Profile,
	type LocalMp4Request,
	localEditAcceptance,
	localEditProfile,
	localEditSave,
	localMp4Send,
	measuredClip,
	mp4Slots,
} from "./local-mp4";
import {
	type MiniMp4Request,
	miniMp4Disclosure,
	miniMp4Profile,
	miniMp4References,
	miniMp4Send,
	miniSlots,
	resolveMiniMp4,
	videoLabel,
} from "./mini-mp4";
import {
	type MiniWavRequest,
	miniWavSend,
	resolveMiniWav,
	wavDisclosure,
	wavPreview,
	wavReferenceLabels,
	wavReferences,
	wavTransferTerms,
	withWavStage,
} from "./mini-wav";
import {
	localFlashMp4Qualified as releasedFlashMp4Qualified,
	localMp4AudioQualified as releasedLocalMp4AudioQualified,
	localMp4Qualified as releasedLocalMp4Qualified,
	localMiniMp4Qualified as releasedMiniMp4Qualified,
} from "./mp4-qualification";
import type { DraftTerms } from "./numbered-copies";
import { reviewStages } from "./pending";
import type { DerivedFileRequest, FileDispatch, FileRequest } from "./request";
import { matchesCleaning, type StagedFiles, sizeRefusal } from "./staged-files";
import {
	type DerivedVideoFileRequest,
	frameDisclosure,
	frameFileLabels,
	framePreview,
	frameSend,
	frameShapeAnswer,
	frameTypedSlots,
	handlePositions,
	miniFrameSend,
	miniFrameShapeAnswer,
	placeholderRequest,
	resolveMiniFrame,
	type StagedVideoRequest,
	shapeTier,
	sharedFrames,
	startSize,
	unqualifiedLocalFrames,
	type VideoReferenceFileRequest,
	withStages,
} from "./video-frames";
import {
	referenceFileDisclosure,
	referenceFileLabels,
	referenceFilePreview,
	referenceFileSend,
	referencePlaceholderRequest,
} from "./video-references";
import { fileWaitingLine } from "./waiting-line";
import { localWavQualified as releasedLocalWavQualified } from "./wav-qualification";

const invalid = { error: "invalid" } as const;
const busy = { error: "busy" } as const;
const dispatchFull = { error: "dispatch-full" } as const;
const closing = { error: "closing" } as const;
// The provider key or the setting cannot be read. Preparing the files again would not help.
const unavailable = { error: "unavailable" } as const;
/** Slots to prepare again, or none when only the terms changed. */
const stale = (positions?: number[]) =>
	positions?.length ? ({ error: "stale", positions } as const) : ({ error: "stale" } as const);
type Answer =
	| { jobId: string }
	| ReturnType<typeof changed>
	| typeof invalid
	| typeof busy
	| typeof dispatchFull
	| typeof closing
	| typeof unavailable
	| ReturnType<typeof stale>
	| { error: "cooldown"; until: number }
	| NonNullable<ReturnType<typeof uploadRefusal>>
	| NonNullable<ReturnType<typeof sizeRefusal>>
	| NonNullable<ReturnType<typeof shapeRefusal>>
	| typeof unqualifiedLocalFrames
	| NonNullable<ReturnType<typeof frameShapeAnswer>>;
// At most this many joined contenders re-enter admission after a winner rolled back.
const admissions = 3;

type DraftDispatch = {
	batches: ReturnType<typeof createDraftBatches>;
	schedule: Parameters<typeof createDraftLine>[4];
	options: Parameters<typeof createDraftLine>[5];
};

export type FileQueueOptions = {
	loadFeeds?: typeof loadStudioPricingFeeds;
	now?: () => number;
	readCleaning?: () => Promise<CleaningSetting>;
	/** The runtime's `siluet:stopping` signal: admission closes before storage does. */
	shutdown?: AbortSignal;
	/** Runs a ToAPIs Review's automatic check on a stale snapshot. Without it, Review only reads. */
	inventory?: Pick<Inventory, "review">;
	/** Where derived rows resolve, and what their Review binds; tests stand in for a re-pin. */
	rows?: DerivedRows;
	/** Where a derived image row's contract digest resolves; tests stand in for a re-pin. */
	contracts?: ImageContracts;
	manualPins?: ReviewManualPins;
	wording?: typeof derivedWording;
	/** Where derived frame rows resolve, and what their Review binds (G8c). */
	videoRows?: DerivedVideoRows;
	videoWording?: typeof derivedVideoWording;
	/** What a file Review discloses about its uploads; tests stand in for an earlier wording. */
	disclosure?: typeof fileDisclosure;
	/** What an H3 Max local-reference Review (G8d) discloses; tests stand in for an earlier wording. */
	referenceDisclosure?: typeof referenceFileDisclosure;
	/** Saves each new claim's prompt, and stops admission at shutdown. */
	prompts?: PromptClaims;
	/** Diagnostics' synchronous and nonthrowing event sink. */
	record?: (event: RecordInput) => void;
	/** Allows service tests to exercise local WAV while the release gate is held. */
	localWavQualified?: boolean;
	localFlashMp4Qualified?: boolean;
	readMeasuredFlashEvidence?: typeof measuredFlashEvidence;
	localMp4Qualified?: boolean;
	localMp4AudioQualified?: boolean;
	localMiniMp4Qualified?: boolean;
};

const inventoryOrigin = seedreamRoutes.toapis.origin;

type MiniFileRequest = DerivedVideoFileRequest | MiniWavRequest | MiniMp4Request;
type VideoFileRequest = StagedVideoRequest | MiniWavRequest | LocalMp4Request | MiniMp4Request;
type Provider = FileRequest["input"]["provider"];

/** D4 blocks the row. File Reviews bind no D4 wording yet, so only a declared row can queue. */
const filteringBlocked = (live: FileRequest) =>
	queueEvidenceProblem(live.entry.evidence, live.input.provider) !== null;

export async function createFileQueue(
	db: Installation,
	nonce: string,
	stages: FileStages,
	credential: ReturnType<typeof providerStore>["credential"],
	dispatch: ReturnType<typeof fileDispatcher> | DraftDispatch,
	{
		loadFeeds = loadStudioPricingFeeds,
		now = Date.now,
		readCleaning = mediaCleaning(db).read,
		shutdown,
		inventory,
		rows = derivedRows,
		contracts = derivedImageContract,
		manualPins,
		wording = derivedWording,
		videoRows = derivedVideoRows,
		videoWording = derivedVideoWording,
		disclosure: disclose = fileDisclosure,
		referenceDisclosure = referenceFileDisclosure,
		prompts,
		record = () => {},
		localWavQualified = releasedLocalWavQualified,
		localFlashMp4Qualified = releasedFlashMp4Qualified,
		readMeasuredFlashEvidence = measuredFlashEvidence,
		localMp4Qualified = releasedLocalMp4Qualified,
		localMiniMp4Qualified = releasedMiniMp4Qualified,
		localMp4AudioQualified = releasedLocalMp4AudioQualified,
	}: FileQueueOptions = {},
) {
	const row = await db.use((tx) =>
		tx.get<{ secret: string }>(sql`SELECT secret FROM image_review_key WHERE singleton=1`),
	);
	if (!row) throw new Error("Review signing key unavailable.");
	const key = Buffer.from(row.secret, "hex");
	const mac = (...parts: unknown[]) =>
		createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
	const pendingTokens = provisionalTokens(mac, now);
	// Only one coordinator may grant uploads against this runtime's provider slots.
	const drafts = typeof dispatch === "function" ? undefined : dispatch;
	const { imageSignature, seedreamTerms, derivedTerms } = imageReviewBinding(
		mac,
		now,
		disclose,
		!!drafts,
		manualPins,
	);
	const reviewBatch = drafts && draftReview(drafts.batches, mac);
	const claims = drafts && createDraftClaims(db, stages, nonce, drafts.batches, now);
	const draftLine =
		drafts &&
		claims &&
		createDraftLine(db, nonce, drafts.batches, claims, drafts.schedule, {
			...drafts.options,
			record,
			now,
			...(shutdown && { shutdown }),
		});
	function accepted(scope: FileScope): AcceptedComposer | undefined {
		return scope.batch && "terms" in scope.batch ? scope.batch : undefined;
	}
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
	async function issue<T extends { token: string; files: StagedFiles["files"] }>(
		scope: FileScope,
		live: { slots: FileDispatch["slots"] },
		intent: FileIntent,
		revision: number | undefined,
		setting: CleaningSetting,
		modes: Parameters<typeof slotModes>[1],
		terms: Acceptance,
		answer: T,
	) {
		if (drafts && !scope.batch) return stale();
		const pending = scope.pending;
		if (pending) {
			if (revision === undefined) return unavailable;
			const editor = scope.batch;
			const input = editor && fileDraft(editor, live.slots, intent, revision, setting);
			if (editor && (!input || !drafts || accepted(scope))) return invalid;
			const batch =
				editor && input && drafts
					? await db.use(async () => drafts.batches.provisional({ ...scope, ...editor }, input))
					: undefined;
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
			const disclosure = acceptedDisclosure(terms, setting.enabled);
			return {
				...answer,
				batch,
				...pendingTokens.issue(scope, live.slots, digests),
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
		if (!scope.batch) return { ...answer, token: finalize(answer.token), batch: undefined };
		if (!reviewBatch || accepted(scope)) return invalid;
		if (revision === undefined) return unavailable;
		const input = fileDraft(scope.batch, live.slots, intent, revision, setting);
		if (!input) return invalid;
		const draft = checkedDraft(input, slotModes(live.slots, modes));
		const target = { ...scope, ...scope.batch };
		const start = answer.token.lastIndexOf(".") + 1;
		const result = await db.use(async () =>
			reviewBatch.issue(target, draft, answer.token.slice(start)),
		);
		if (typeof result === "string") return result === "busy" ? busy : stale();
		return {
			...answer,
			token: finalize(answer.token.slice(0, start) + result.signature, result.batch.terms),
			batch: result.batch,
		};
	}
	/**
	 * The local-frame terms bind the body with its typed frame slots, the row's contract
	 * digest, Save limit and bound statements, the blockers and the balance-verified record's
	 * revision (not its check time), each file slot's preparation and the share map, the setting,
	 * the upload disclosure, the quote with its feed and price basis, and the upload wire.
	 */
	function videoTermsFor(
		live: StagedVideoRequest,
		resolved: ResolvedVideoFile,
		bound: DerivedVideoWording,
		blockers: readonly string[],
		record: PoyoVideoAccess | null,
		revision: number | null,
		feeds: PricingFeeds,
		setting: CleaningSetting,
		modes: readonly StageMode[],
	) {
		if (!matchesCleaning(setting, live)) return null;
		const quote = estimateDerivedPrice(feeds, resolved.row, resolved.body.input, now());
		const requiresConsent = quote.status === "unknown";
		const describe = (request: StagedVideoRequest) =>
			request.referenceFiles
				? referenceDisclosure(request, modes, !!drafts)
				: frameDisclosure(
						request,
						modes,
						requiresConsent ? "unknown" : "estimate",
						(resolved.row.frames ?? []).map(({ role }) => role),
						!!drafts,
					);
		const disclosure = describe(live);
		return {
			quote,
			disclosure,
			requiresConsent,
			acceptance: {
				cleaned: () =>
					describe(
						withStages(
							live,
							live.handles.map(({ stage }) => ({ ...stage, transform: "none" })),
						),
					),
				feeds,
				rate: [resolved.row.rateKey, resolved.row.basis, resolved.row.price],
				wording: bound,
				d4: requiresAcknowledgement(resolved.row.d4),
				save: resolved.row.save ?? null,
				risk: live.referenceFiles ? h3LocalReferenceRisk : undefined,
				uploads: live.uploads.length,
			},
			terms: mac(
				live.referenceFiles ? "h3-reference-file-terms-v1" : "derived-video-file-terms-v2",
				resolved.body,
				live.referenceFiles ? signedSlots(live.slots) : frameTypedSlots(live, resolved.row),
				resolved.row.contract,
				resolved.row.save ?? null,
				bound,
				blockers,
				record?.revision ?? null,
				live.files.map(({ position, stage }) => [
					position,
					stage.transform === "original" ? cleanupRules.original : cleanupRules.cleaned,
					neutralFilename(stage.mime),
				]),
				sharedFrames(live),
				{ enabled: setting.enabled, revision: setting.revision },
				revision,
				disclosure,
				quote,
				feeds.poyo ?? null,
				feeds.poyoBasis ?? null,
				...reviewManualTerms(resolved.row.key, manualPins),
				fileByteLimit.poyo,
				["POST", fileUploadRoutes.poyo, "Bearer", "multipart/form-data", "file", "default"],
				requiresConsent,
				...(live.referenceFiles ? [h3LocalReferenceRisk] : []),
			),
		};
	}
	/**
	 * derived-video-file-review-v1 signs what a frame submit carries, so a claimed Review replays
	 * without its row: the ordered slots, the operation key and the draft as submitted.
	 */
	const videoSignature = (id: string, terms: string, scope: FileScope, live: VideoFileRequest) =>
		mac(
			"mp4" in live
				? "source-mp4-review-v1"
				: "miniMp4" in live
					? "mini-mp4-review-v1"
					: "wav" in live
						? "mini-wav-review-v1"
						: live.referenceFiles
							? "h3-reference-file-review-v1"
							: "derived-video-file-review-v1",
			id,
			terms,
			scope.owner,
			scope.session,
			signedSlots(live.slots),
			live.key,
			live.draft,
			1,
			0,
		);
	type ResolvedVideoFile = NonNullable<ReturnType<typeof resolveVideoFile>>;
	/** A frame file request's current row, exact body with placeholders, and both schemas. */
	function resolveVideoFile(live: StagedVideoRequest) {
		const request = live.referenceFiles
			? referencePlaceholderRequest(live)
			: placeholderRequest(live);
		const resolved = resolveDerivedVideo(request, videoRows);
		const schemas = videoRows.schemas(live.key);
		if (!resolved || !schemas) return null;
		if (
			live.referenceFiles &&
			(!isH3LocalReference(resolved.row.key) ||
				resolved.row.references?.wire !== "reference_image_urls" ||
				typeof resolved.body.input.aspect_ratio !== "string" ||
				!/^\d+:\d+$/.test(resolved.body.input.aspect_ratio) ||
				resolved.row.frames?.length ||
				resolved.row.following)
		)
			return null;
		return { row: resolved.row, body: resolved.body, options: resolved.options, schemas };
	}
	const videoFilePrefix = (live: VideoFileRequest) =>
		"mp4" in live
			? "source-mp41"
			: "miniMp4" in live
				? "mini-mp41"
				: "wav" in live
					? "mini-wav1"
					: live.referenceFiles
						? "h3-reference-file1"
						: "derived-video-file1";

	function localVideoWording(
		live: StagedVideoRequest,
		row: VideoQueueRow,
		body: PoyoVideoBody,
		frame?: { width: number; height: number },
	): DerivedVideoWording {
		const bound = videoWording(row, body.input, frame);
		if (!live.referenceFiles) return bound;
		return {
			...bound,
			references: [
				...(bound.references ?? []),
				"Poyo.ai does not guarantee that the video follows a reference image's shape.",
			],
		};
	}
	/** The blockers a frame Review binds, as a link frame Review does (G8). */
	const videoBlockers = (row: VideoQueueRow, body: PoyoVideoBody, record: PoyoVideoAccess | null) =>
		[
			saveLimitProblem({ save: row.save ?? null }),
			closedAbsentProblem(row.d4, filteringFields.poyo, body.input),
			record ? null : poyoAccessMessage,
		].filter((blocker): blocker is string => !!blocker);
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
	function miniIntent(
		live: MiniFileRequest,
		resolved: NonNullable<ReturnType<typeof resolveMiniFrame> | ReturnType<typeof resolveMiniWav>>,
	): FileIntent {
		const wav = "wav" in live;
		return {
			roles:
				"miniMp4" in live
					? live.slots.map(() => "reference_video")
					: wav
						? ["reference_image", "reference_audio"]
						: ["first_frame"],
			...("miniMp4" in live && { mp4Profile: miniMp4Profile }),
			key: live.key,
			snapshot: () =>
				fieldSnapshot("video", live.key, resolved.body, resolved.options, resolved.row.fields),
			contract: toapisVideoJobContract(
				"miniMp4" in live ? live.key : wav ? miniImageAudioKey : miniLocalFrameKey,
				resolved.row.contract,
				resolved.row.basis,
				undefined,
				"miniMp4" in live
					? { references: live.slots.length, submitObjects: resolved.row.submitObjects }
					: wav
						? { mediaCounts: seedanceImageAudioCounts, submitObjects: resolved.row.submitObjects }
						: undefined,
			),
		};
	}
	function frameIntent(live: StagedVideoRequest, resolved: ResolvedVideoFile): FileIntent {
		const { row, body, options } = resolved;
		const roles = (row.frames ?? []).map(({ role }) => role);
		return {
			roles,
			key: live.key,
			snapshot: () => fieldSnapshot("video", row.key, body, options, row.fields),
			contract: videoJobContract(row.key, row.contract, {
				frames: roles,
				shared: sharedFrames(live),
				...(live.referenceFiles && { references: live.slots.length }),
			}),
		};
	}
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
		const { lookup, replay } = replayer(scope, id, binding);
		const prior = await lookup();
		if (prior) return replay(prior);
		const signatureMatches = () =>
			timingSafeEqual(
				Buffer.from(signed),
				Buffer.from(signedFor(scope, videoSignature(id, terms, scope, live), categories)),
			);
		if (!signatureMatches()) return invalid;
		const proof = pendingTokens.verify(scope, live.slots, categories);
		if (proof?.error) return proof;
		if ("mp4" in live) {
			return admit(scope, {
				proof,
				id,
				terms,
				binding,
				live,
				lookup,
				replay,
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
			const wav = "wav" in live;
			const resolved =
				"miniMp4" in live
					? resolveMiniMp4(live, videoRows)
					: wav
						? resolveMiniWav(live, videoRows)
						: resolveMiniFrame(live, videoRows);
			if (!resolved) return stale();
			if (
				live.acknowledgeD4 ||
				d4Blocked(resolved.row.d4, videoWording(resolved.row, resolved.body).d4, "toapis")
			)
				return invalid;
			const business = `siluet-${id}`;
			return admit(scope, {
				proof,
				id,
				terms,
				binding,
				live,
				lookup,
				replay,
				...miniIntent(live, resolved),
				send:
					"miniMp4" in live
						? miniMp4Send(live, resolved.row, business)
						: wav
							? miniWavSend(live, resolved.row, business)
							: miniFrameSend(live, resolved.row, business),
				claimed: live.handles,
				uploads: "miniMp4" in live ? live.uploads.map(({ position }) => position) : [wav ? 2 : 1],
				video: { acceptTerms: live.acceptTerms === true, save: resolved.row.save?.seconds ?? null },
				termsNow(revision, feeds, setting, modes, access) {
					return access
						? miniFileTerms(live, resolved, revision, feeds, setting, modes, access)
						: null;
				},
			});
		}
		const resolved = resolveVideoFile(live);
		if (!resolved) return stale();
		const { row, body } = resolved;
		if (!live.referenceFiles && !row.localFrames) return unqualifiedLocalFrames;
		if (d4Blocked(row.d4, videoWording(row, body.input).d4, row.key.provider)) return invalid;
		// Only a new claim checks the acknowledgement: present exactly when the row is closed-absent.
		if (!acknowledgementMatches(live.acknowledgeD4, row.d4)) return invalid;
		if (shapeTier(row, body.input, live) === "invalid") return invalid;
		return admit(scope, {
			proof,
			id,
			terms,
			binding,
			live,
			lookup,
			replay,
			termsNow: () => null,
			...frameIntent(live, resolved),
			send: live.referenceFiles
				? referenceFileSend(live, resolved.schemas, body)
				: frameSend(live, row, resolved.schemas, body),
			claimed: live.handles,
			uploads: live.uploads.map(({ position }) => position),
			video: {
				acceptTerms: live.acceptTerms === true,
				poyo: {
					async check(trx, modes, revision) {
						const record = await trx.get<PoyoVideoAccess>(poyoAccessQuery);
						if (!record || record.revision !== revision) return { refused: stale() };
						if (videoBlockers(row, body, record).length) return { refused: stale() };
						const tier = shapeTier(row, body.input, live);
						if (tier === "invalid") return { refused: invalid };
						const frame = tier ? startSize(live, modes) : undefined;
						const shape = tier && frame ? frameShapeAnswer(row.key, tier, frame) : null;
						return shape ? { refused: shape } : { record };
					},
					termsNow(revision, feeds, setting, modes, record) {
						const frame = shapeTier(row, body.input, live) ? startSize(live, modes) : undefined;
						const bound = localVideoWording(live, row, body, frame);
						const now = videoTermsFor(
							live,
							resolved,
							bound,
							videoBlockers(row, body, record),
							record,
							revision,
							feeds,
							setting,
							modes,
						);
						return (
							now && {
								...now,
								statements: [
									...statements(bound),
									...(live.referenceFiles ? [...now.disclosure, h3LocalReferenceRisk] : []),
								],
							}
						);
					},
				},
				save: row.save?.seconds ?? null,
			},
		});
	}

	/**
	 * A Poyo.ai frame file Review (G8c) or H3 Max reference file Review (G8d): a frame row must have
	 * qualified local frames; a file over the upload limit answers before anything is read; each
	 * distinct stage is reviewed once; a local starting frame on a shape-checked row is checked
	 * against its tier before any token is issued.
	 */
	async function reviewVideoFile(scope: FileScope, live: StagedVideoRequest) {
		const resolved = resolveVideoFile(live);
		if (!resolved) return invalid;
		const { row, body } = resolved;
		if (!live.referenceFiles && !row.localFrames) return unqualifiedLocalFrames;
		const tooLarge = sizeRefusal(live);
		if (tooLarge) return tooLarge;
		const tier = shapeTier(row, body.input, live);
		if (tier === "invalid") return invalid;
		if (d4Blocked(row.d4, videoWording(row, body.input).d4, row.key.provider)) return invalid;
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
		const pending = scope.pending;
		const pendingStart =
			pending && live.slots[0]?.kind === "file" && pending.handles.has(live.slots[0].stage.handle);
		if (pending && live.uploads.length > 1) pending.unresolved.push("upload count");
		if (pendingStart && tier) pending.unresolved.push("starting frame dimensions");
		if (
			pendingStart &&
			!pending.ratioChosen &&
			videoRatioFor(row, resolved.options, { width: 1, height: 1 }) !== null
		)
			pending.unresolved.push("aspect ratio");
		const frame = tier && !pendingStart ? startSize(live, result.reviewed) : undefined;
		const shape = tier && frame ? frameShapeAnswer(row.key, tier, frame) : null;
		if (shape) return shape;
		const reviewed = withStages(
			live,
			result.reviewed.map(({ descriptor }) => descriptor),
		);
		const bound =
			pendingStart && tier
				? {
						...localVideoWording(live, row, body),
						framing: "Siluet will check the starting frame dimensions when preparation finishes.",
					}
				: localVideoWording(live, row, body, frame);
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
		const roles = (row.frames ?? []).map(({ role }) => role);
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
				token: [
					videoFilePrefix(live),
					id,
					terms.terms,
					videoSignature(id, terms.terms, scope, reviewed),
				].join("."),
				quote: terms.quote,
				uploadDisclosure: terms.disclosure,
				wording: bound,
				blockers,
				frames: live.referenceFiles ? [] : frameFileLabels(live, roles),
				preview: live.referenceFiles
					? referenceFilePreview(body, live)
					: framePreview(body, row, live),
				...(live.referenceFiles
					? {
							references: referenceFileLabels(live, result.reviewed),
							chargeRisk: h3LocalReferenceRisk,
						}
					: {}),
				uploads: live.uploads.length,
				requiresConsent: terms.requiresConsent,
				acceptUnknown: false,
				requiresAcknowledgement: requiresAcknowledgement(row.d4),
			},
		);
	}

	const miniQualified =
		!!drafts && localMp4Qualified && localMp4AudioQualified && localMiniMp4Qualified;
	const standardMp4 = localEditProfile(localMp4AudioQualified);
	const mp4Qualified = (live: LocalMp4Request) =>
		localMp4Qualified && (!live.flash || (localFlashMp4Qualified && !!drafts));
	function mp4Intent(live: LocalMp4Request): FileIntent {
		return {
			key: live.key,
			roles: ["reference_video"],
			mp4Profile: live.flash ? flashMp4Profile.id : standardMp4.id,
			contract: live.flash
				? toapisVideoJobContract(
						live.key,
						mac(
							"flash-mp4-contract-v1",
							live.key,
							measuredFlashReviewEvidence,
							flashMp4Profile,
							localEditSave,
						),
						flashEditRevision,
						"mp4",
					)
				: null,
			snapshot: () => bodySnapshot("video", live.key, live.body),
		};
	}

	function mp4Terms(
		live: LocalMp4Request,
		revision: number | null,
		feeds: PricingFeeds,
		setting: CleaningSetting,
		mode: StageMode,
		access: ModelAccess,
		pending = false,
	) {
		if (!matchesCleaning(setting, live)) return null;
		const facts = mode.mp4;
		const mp4 = live.flash ? flashMp4Profile : standardMp4;
		const pins = live.flash ? readMeasuredFlashEvidence() : null;
		if (
			!pending &&
			(!facts ||
				!measuredClip(
					facts,
					!live.flash && localMp4AudioQualified,
					live.flash ? "flash" : "standard",
				))
		)
			return null;
		const stage = live.files[0].stage;
		const line = accessLine(access, live.key.model);
		const evidence = (live.flash ? flashEditOperation : seedanceEditOperation).evidence;
		const blockers = [
			pins && measuredFlashEvidenceProblem(pins),
			queueEvidenceProblem(evidence, "toapis", mp4.disclosures),
			closedAbsentProblem(evidence, filteringFields.toapis, live.body),
			line.queues ? null : line.text,
		].filter((v): v is string => !!v);
		const quote = estimateReviewPrice(
			feeds,
			{
				provider: "toapis",
				model: live.key.model,
				operation: "edit",
				options: live.options,
				sourceCount: 1,
				sourceKinds: ["video"],
			},
			{ count: 1, retryLimit: 0 },
			now(),
		);
		const disclosure = [
			...clipDisclosure(stage, facts),
			"Any new MP4 upload to ToAPIs has an unknown cost.",
			retryStatement("toapis", modelLabel(live.key) ?? live.key.model),
		];
		const consent = live.flash
			? {
					terms: flashMp4Profile.terms,
					acceptance: flashMp4Profile.acceptance,
					evidence: flashMp4Profile.evidence,
				}
			: { acceptance: localEditAcceptance };
		const wording = {
			disclosures: mp4.disclosures,
			...consent,
			...(pins && { pins }),
			profile: mp4.id,
			endpoint: toapisVideoUploadUrl,
		};
		return {
			quote,
			disclosure,
			blockers,
			access: line,
			requiresConsent: true,
			acceptance: { feeds, wording, save: localEditSave, nonImage: true, uploads: 1 },
			statements: mp4.disclosures,
			consent: live.flash && blockers.length ? { acceptance: undefined } : consent,
			terms: mac(
				"source-mp4-terms-v1",
				live.key,
				live.body,
				localEditSave,
				facts,
				mode.revision,
				setting,
				revision,
				accessBinding(access),
				wording,
				disclosure,
				blockers,
				quote,
				[
					"POST",
					toapisVideoUploadUrl,
					"Bearer",
					"multipart/form-data",
					"file",
					"source.mp4",
					"video/mp4",
					maxMp4SentBytes,
				],
			),
		};
	}

	async function reviewMp4(scope: FileScope, live: LocalMp4Request) {
		const [saved, feeds, setting] = await Promise.all([
			credential("toapis", undefined, "toapis-video"),
			loadFeeds(now()),
			readCleaning().catch(() => null),
		]);
		if (!setting) return unavailable;
		const [result, access] = await Promise.all([
			reviewStages(stages, scope, [live.files[0].stage], setting),
			db.use((tx) =>
				inventoryAccess(
					tx,
					{
						origin: inventoryOrigin,
						scope: "video",
						key: live.key,
						readable: saved?.revision ?? null,
					},
					now(),
				),
			),
		]);
		if ("stale" in result) return stale([1]);
		const [mode] = result.reviewed;
		const reviewed = { ...live, ...mp4Slots(mode.descriptor) };
		if (scope.pending) scope.pending.unresolved.push("video properties");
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
		return issue(
			scope,
			reviewed,
			mp4Intent(reviewed),
			saved?.revision ?? 0,
			setting,
			[mode],
			terms,
			{
				files: reviewed.files,
				token: [
					videoFilePrefix(reviewed),
					id,
					terms.terms,
					videoSignature(id, terms.terms, scope, reviewed),
				].join("."),
				quote: terms.quote,
				uploadEndpoint: toapisVideoUploadUrl,
				uploadDisclosure: terms.disclosure,
				disclosures: terms.statements,
				...terms.consent,
				blockers: terms.blockers,
				access: { state: terms.access.state, text: terms.access.text },
				preview: {
					...live.body,
					prompt: live.flash ? "[Prompt hidden]" : redactPrompt(live.draft.prompt),
					video_with_roles: [{ role: "reference_video", url: "[Source clip MP4 upload]" }],
					client_business_id: "[Siluet assigns a correlation ID at Queue]",
				},
				frames: ["Source clip · local MP4"],
				uploads: 1,
				requiresConsent: true,
				requiresAcknowledgement: false,
			},
		);
	}

	type ResolvedMini = NonNullable<ReturnType<typeof resolveMiniFrame>>;

	function miniFileTerms(
		live: MiniFileRequest,
		{ row, body }: ResolvedMini,
		revision: number | null,
		feeds: PricingFeeds,
		setting: CleaningSetting,
		modes: readonly StageMode[],
		access: ModelAccess,
		pending?: ReadonlySet<string>,
	) {
		if (!matchesCleaning(setting, live)) return null;
		const accessNote = accessLine(access, row.key.model);
		const wav = "wav" in live;
		const mode = modes[0];
		const clips = "miniMp4" in live;
		const wording = videoWording(row, body, clips || wav || pending ? undefined : mode);
		const bound = {
			...wording,
			...(pending &&
				!wav &&
				!clips && {
					framing: "Siluet will check the starting frame dimensions when preparation finishes.",
				}),
			access: accessNote.text,
			...(clips && {
				samePath: "Seedance 2 Mini uses the reviewed MP4 files as video references.",
				references: miniMp4References,
				terms:
					"I agree to let ToAPIs use the reviewed video references, including any source audio. I accept Gallery’s Save limits.",
			}),
			...(wav && {
				samePath: "Standard Seedance 2 Mini uses a public reference image and a local WAV.",
				references: wavReferences,
				terms: wavTransferTerms,
			}),
		};
		const blockers = [
			saveLimitProblem({ save: row.save ?? null }),
			closedAbsentProblem(row.d4, filteringFields.toapis, body),
			accessNote.queues ? null : accessNote.text,
		].filter((line): line is string => !!line);
		const quote = estimateDerivedPrice(feeds, row, body, now());
		const stage = live.files[0].stage;
		const disclosure = clips
			? miniMp4Disclosure(live, modes, pending)
			: wav
				? pending
					? [
							"Siluet will check the WAV properties when preparation finishes. The upload cost is unknown.",
							retryStatement("toapis", modelLabel(live.key) ?? live.input.model),
						]
					: mode.wav && [
							...wavDisclosure(live.files[0].stage, mode.wav, !!drafts),
							retryStatement("toapis", modelLabel(live.key) ?? live.input.model),
						]
				: frameDisclosure(live, [mode], "unknown", ["start"], !!drafts);
		if (!disclosure) return null;
		if (clips) disclosure.push(retryStatement("toapis", modelLabel(live.key) ?? live.input.model));
		return {
			quote,
			disclosure,
			bound,
			blockers,
			access: accessNote,
			requiresConsent: true,
			acceptance: {
				feeds,
				rate: [row.rateKey, row.basis, row.price],
				wording: clips
					? { ...bound, profile: miniMp4Profile, endpoint: toapisVideoUploadUrl }
					: bound,
				save: row.save ?? null,
				fallback: fallbackPriceDisclosure,
				nonImage: wav || clips,
				uploads: "miniMp4" in live ? live.uploads.length : 1,
			},
			statements: clips ? statements(bound) : [...statements(bound), ...disclosure],
			terms: mac(
				clips ? "mini-mp4-terms-v1" : wav ? "mini-wav-terms-v1" : "mini-video-file-terms-v1",
				live.key,
				body,
				clips ? miniMp4Profile : wav ? "pcm-wav-v1" : frameTypedSlots(live, row),
				row.contract,
				row.save,
				clips
					? modes.map((m) => [m.mp4, m.revision])
					: wav
						? [mode.wav, mode.revision]
						: [mode.width, mode.height, mode.rotated, mode.revision],
				setting,
				revision,
				accessBinding(access),
				bound,
				disclosure,
				blockers,
				quote,
				[
					"POST",
					clips ? toapisVideoUploadUrl : wav ? toapisAudioUploadUrl : fileUploadRoutes.toapis,
					"Bearer",
					"multipart/form-data",
					"file",
					stage.mime === "video/mp4"
						? "source.mp4"
						: stage.mime === "audio/wav"
							? "reference.wav"
							: neutralFilename(stage.mime),
					clips ? maxMp4SentBytes : wav ? maxWavSentBytes : fileByteLimit.toapis,
				],
			),
		};
	}

	async function reviewMiniFile<T extends MiniFileRequest>(scope: FileScope, live: T) {
		const wav = "wav" in live;
		const resolved =
			"miniMp4" in live
				? resolveMiniMp4(live, videoRows)
				: wav
					? resolveMiniWav(live, videoRows)
					: resolveMiniFrame(live, videoRows);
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
		const [result, access] = await Promise.all([
			reviewStages<StagedMediaDescriptor>(
				stages,
				scope,
				live.handles.map((h) => h.stage),
				setting,
			),
			db.use((tx) =>
				inventoryAccess(
					tx,
					{
						origin: inventoryOrigin,
						scope: "video",
						key: live.key,
						readable: saved?.revision ?? null,
					},
					now(),
				),
			),
		]);
		const positions = live.files.map((f) => f.position);
		if ("stale" in result)
			return stale(result.stale.flatMap((i) => live.handles[i].positions).sort((a, b) => a - b));
		const [mode] = result.reviewed;
		if (scope.pending) {
			if ("miniMp4" in live && live.uploads.length > 1)
				scope.pending.unresolved.push("upload count");
			scope.pending.unresolved.push(
				"miniMp4" in live
					? "video properties"
					: wav
						? "audio properties"
						: "starting frame dimensions",
			);
		} else if (!wav && !("miniMp4" in live)) {
			const shape = miniFrameShapeAnswer(mode);
			if (shape) return shape;
		}
		const descriptor = mode.descriptor;
		const renewed =
			"miniMp4" in live
				? slotModes(live.slots, result.reviewed).map((m) => m.descriptor)
				: undefined;
		const group = renewed?.every((d) => d.mime === "video/mp4") && miniSlots(renewed);
		const reviewed =
			"miniMp4" in live
				? group && { ...live, ...group }
				: wav
					? descriptor.mime === "audio/wav" && withWavStage(live, descriptor)
					: descriptor.mime !== "video/mp4" &&
						descriptor.mime !== "audio/wav" &&
						withStages<DerivedVideoFileRequest>(live, [descriptor]);
		if (!reviewed) return stale(positions);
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
		const shown =
			"miniMp4" in live
				? {
						...body,
						video_with_roles: live.files.map(({ position }) => ({
							role: "reference_video",
							url: `[Video reference ${position} MP4 upload]`,
						})),
					}
				: wav
					? wavPreview(body)
					: {
							...body,
							image_with_roles: [{ role: "first_frame", url: "[Starting frame upload]" }],
						};
		return issue(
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
				token: [
					videoFilePrefix(live),
					id,
					terms.terms,
					videoSignature(id, terms.terms, scope, reviewed),
				].join("."),
				quote: terms.quote,
				uploadDisclosure: terms.disclosure,
				wording: terms.bound,
				blockers: terms.blockers,
				access: { state: terms.access.state, text: terms.access.text },
				preview: {
					...shown,
					prompt: redactPrompt(body.prompt),
					client_business_id: "[Siluet assigns a correlation ID at Queue]",
				},
				frames: wav || "miniMp4" in live ? [] : frameFileLabels(live, ["start"]),
				...("miniMp4" in live && {
					references: live.files.map((_, i) => `${videoLabel(live.files.length, i)} · local MP4`),
					uploadEndpoint: toapisVideoUploadUrl,
				}),
				...(wav && { references: wavReferenceLabels(live), uploadEndpoint: toapisAudioUploadUrl }),
				uploads: "miniMp4" in live ? live.uploads.length : 1,
				requiresConsent: true,
				acceptUnknown: false,
				requiresAcknowledgement: false,
			},
		);
	}
	const authenticated = (
		scope: FileScope,
		time: number,
	) => sql`EXISTS(SELECT 1 FROM session JOIN owner ON session.owner_id=owner.id
		JOIN owner_security ON singleton=1 AND recovery_required=0
		WHERE digest=${scope.session} AND owner.id=1 AND username=${scope.owner}
		AND last_activity BETWEEN ${time - idleMs + 1} AND ${time} AND session.created_at BETWEEN ${time - lifetimeMs + 1} AND ${time})`;
	/** A ToAPIs file Review's access evidence, with one automatic check on a stale snapshot. */
	async function toapisAccess(key: InventoryKey, revision: number, refresh = true) {
		if (refresh && inventory) return inventory.review(key, "image");
		const access = await db.use((tx) =>
			inventoryAccess(
				tx,
				{ origin: inventoryOrigin, scope: "image", key, readable: revision },
				now(),
			),
		);
		return { access, skipped: false };
	}
	const active = new Set<Promise<unknown>>();
	// Identical authenticated first uses share one admission and one answer.
	const admitting = new Map<string, Promise<Answer>>();
	let closed = !!shutdown?.aborted;
	const stopping = new AbortController();
	if (closed) stopping.abort();
	const line = drafts ? undefined : fileWaitingLine(db, nonce, now, () => closed, record);
	shutdown?.addEventListener(
		"abort",
		() => {
			closed = true;
			stopping.abort();
			line?.wake();
		},
		{ once: true },
	);
	async function leave(id: string) {
		return draftLine ? draftLine.leave(id) : line ? line.leave(id) : ("unavailable" as const);
	}
	function supervise<T>(work: Promise<T>) {
		active.add(work);
		void work.then(
			() => active.delete(work),
			() => active.delete(work),
		);
		return work;
	}
	type CurrentTerms = {
		terms: string;
		quote: PriceEstimate;
		requiresConsent: boolean;
		statements?: string[];
		blockers?: string[];
	};
	/** What one kind of file request admits: its claim, its terms now and what it dispatches. */
	type Admission = FileIntent & {
		proof?: { deadline: number };
		id: string;
		terms: string;
		binding: string;
		live: StagedFiles & { input: { provider: Provider; model: string }; acceptUnknown: boolean };
		lookup: () => Promise<{ binding: string; active: number } | undefined>;
		replay: (previous: { binding: string; active: number }) => Answer;
		termsNow: (
			revision: number,
			feeds: PricingFeeds,
			setting: CleaningSetting,
			modes: readonly StageMode[],
			access: ModelAccess | null,
		) => CurrentTerms | null;

		/** A derived edit's page-specific file constraints. */
		references?: QueueReferences;
		send: FileDispatch;

		/**
		 * The distinct stages the claim reads, each with every slot it fills, and the slots whose
		 * uploads the job stores. An image edit claims each file once at its own slot.
		 */
		claimed: readonly { stage: StagedMediaDescriptor; positions: readonly number[] }[];
		uploads: readonly number[];
		/**
		 * A frame job's video (G8c): its credential check, its claim guard inside the transaction
		 * (after the setting, before the terms), and what the job row stores beside the claim.
		 */
		video?: {
			acceptTerms: boolean;
			save: number | null;
			poyo?: {
				check: (
					trx: InstallationTransaction,
					modes: readonly StageMode[],
					revision: number,
				) => Promise<{ refused: Answer } | { record: PoyoVideoAccess }>;
				termsNow: (
					revision: number,
					feeds: PricingFeeds,
					setting: CleaningSetting,
					modes: readonly StageMode[],
					record: PoyoVideoAccess,
				) => CurrentTerms | null;
			};
		};
	};

	async function admit(scope: FileScope, plan: Admission): Promise<Answer> {
		const { id, terms, binding, live, lookup, replay } = plan;
		if (scope.pending) return invalid;
		const proof = plan.proof;
		const poyoVideo = plan.video?.poyo;
		const inventoryScope: InventoryScope = plan.video ? "video" : "image";
		const provider = live.input.provider;
		const model = live.input.model;
		const toapisVideo = provider === "toapis" && !!plan.video;
		const sourceMime = live.files[0]?.stage.mime;
		const business = toapisVideo ? `siluet-${id}` : null;
		const key = `${id}\n${binding}`;
		const shared = admitting.get(key);
		if (shared) return shared;
		const admission = (async () => {
			// Before answering any refusal, a winner that committed meanwhile is replayed.
			const refuse = async (answer: Answer) => {
				const winner = await lookup();
				return winner ? replay(winner) : answer;
			};
			const ticket = prompts?.enter();
			if (ticket === null) return refuse(closing);
			try {
				return await claimAttempts(refuse);
			} finally {
				ticket?.leave();
			}
		})();
		async function claimAttempts(refuse: (answer: Answer) => Promise<Answer>): Promise<Answer> {
			// The setting the inserting transaction read beside the binding.
			let storage: PromptStorage | undefined;
			for (let attempt = 0; attempt < admissions; attempt++) {
				if (closed) return refuse(closing);
				const tooLarge = sizeRefusal(live, plan.references);
				if (tooLarge) return refuse(tooLarge);
				// A ToAPIs video uses its own inventory scope. A Poyo video needs a verified balance.
				const saved = await credential(
					provider,
					undefined,
					toapisVideo
						? "toapis-video"
						: poyoVideo
							? "poyo-balance"
							: imageCredentialAccess(provider, model),
				);
				if (!saved) return refuse(unavailable);
				const cleaning = await readCleaning().catch(() => null);
				if (!cleaning) return refuse(unavailable);
				const positionsOf = (indexes: readonly number[]) =>
					indexes.flatMap((index) => plan.claimed[index]?.positions ?? []).sort((a, b) => a - b);
				let refused: Answer = stale();
				try {
					// A video claim rechecks its signed rate when the claim consumes the staged files.
					const feeds = plan.video ? {} : await loadFeeds(now());
					const editor = accepted(scope);
					if (drafts && !editor) return refuse(stale());
					if (scope.batch && (!editor || !claims || !draftLine)) return refuse(invalid);
					// Recheck after the last write, including the numbered slots for draft jobs.
					// Shutdown wins because closing preserves Retry for a lost response.
					let listedAt: number | null = null;
					let quoteExpiry: number | undefined;
					const checkAdmission = () => {
						if (closed) {
							refused = closing;
							throw new StageError("Shutting down.");
						}
						const at = now();
						if (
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
						// The setting is read again inside the claim, against each stage's own revision.
						const setting = await readCleaningIn(trx).catch(() => null);
						if (!setting) {
							refused = unavailable;
							return false;
						}
						const mismatched = positionsOf(
							modes.flatMap(({ revision }, index) =>
								revision === setting.revision ? [] : [index],
							),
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
							refused = badShape;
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
									);
						if (termsNow?.terms !== terms || termsNow.blockers?.length) {
							refused = stale();
							return false;
						}
						listedAt = access?.checkedAt ?? null;
						quoteExpiry = reviewPriceExpiry(termsNow.quote);
						if (proof && proof.deadline <= now()) return false;
						// Replay precedes admission. Check consent against the current signed terms.
						if (
							(plan.video && !plan.video.acceptTerms) ||
							(termsNow.requiresConsent && !live.acceptUnknown)
						) {
							refused = invalid;
							return false;
						}
						const until = await submitCooldown(trx, provider);
						if (closed) {
							refused = closing;
							return false;
						}
						if (!valid()) return false;
						if (until > now()) {
							refused = { error: "cooldown", until };
							return false;
						}
						if (!editor && (await fileDispatchFull(trx, nonce))) {
							refused = dispatchFull;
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
							SELECT ${id},${binding},${provider},${saved.revision},${JSON.stringify(termsNow.quote)},${Number(termsNow.requiresConsent)},'submitting',${time},${model},${plan.key.operation},${time + (video ? videoClaimWindowMs : imagePollWindowMs[provider])},${nonce},'waiting',${plan.contract},${video?.terms ?? null},${video?.save ?? null},${business},${editor ? 0 : 1},${editor ? plan.send.slots.length : null}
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
								localReferenceLimit(provider),
							);
						storage = prompts && (await readPromptStorageIn(trx));
						checkAdmission();
						if (!valid()) throw new StageError("Review expired.");
						return true;
					};
					if (editor && claims && draftLine) {
						const draft = fileDraft(editor, plan.send.slots, plan, saved.revision, cleaning);
						if (!draft) return refuse(invalid);
						let verified: ResolvedDraft | undefined;
						const result = await claims.claim(
							{
								scope: { ...scope, ...editor },
								draft,
								terms: editor.terms,
								job: id,
								binding,
								acceptUploadCost: editor.acceptUploadCost,
								checkAdmission,
							},
							(tx, valid, modes) =>
								insert(
									tx,
									valid,
									plan.claimed.map(
										({ stage }) =>
											modes[
												plan.send.files.findIndex((file) => file.stage.handle === stage.handle)
											],
									),
								),
							(keys, resolved, files) => {
								verified = resolved;
								const actor = {
									id,
									provider,
									model,
									operation: plan.key.operation,
									files,
								};
								for (const key of keys) recordCopyLine(record, actor, key, "upload.waiting");
							},
						);
						if (typeof result === "string")
							return refuse(
								result === "busy"
									? dispatchFull
									: result === "changed" &&
											(proof || !editor.terms.requiresUploadConsent || editor.acceptUploadCost)
										? changed("batch")
										: refused,
							);
						if ("joined" in result) {
							const winner = await lookup();
							if (winner) return replay(winner);
							continue;
						}
						if ("stale" in result)
							return refuse(
								closed
									? closing
									: stale(result.stale.map((index) => plan.send.files[index].position)),
							);
						if (!verified) throw new Error("Missing committed file draft");
						if (storage) prompts?.save(id, storage, plan.snapshot);
						await draftLine.add({
							job: id,
							batch: editor.terms.batch,
							key: saved.key,
							live: plan.send,
							draft: verified,
							fingerprint: draftIdentity(verified).fingerprint,
						});
						return { jobId: id };
					}
					if (!line || typeof dispatch !== "function") return refuse(invalid);
					const claim = await stages.claimAll(
						scope,
						plan.claimed.map(({ stage }) => stage),
						binding,
						(valid, durable, modes) =>
							db.use((tx) =>
								durable(() =>
									tx.transaction((trx) => insert(trx, valid, modes), { behavior: "immediate" }),
								).then((committed) => {
									// Record only after commit and before Leave can see the row.
									if (committed)
										line.joined(
											{ id, provider, model, operation: plan.key.operation },
											plan.uploads,
										);
									return committed;
								}),
							),
					);
					if ("held" in claim) {
						// Queued before the claim leaves admission, so shutdown drains it.
						if (storage) prompts?.save(id, storage, plan.snapshot);
						await line.add(id, {
							held: claim.held,
							run: (held) =>
								dispatch(id, saved.key, plan.send, held, () => closed, stopping.signal),
						});
						return { jobId: id };
					}
					// The identical winner rolled back without a job: admit again.
					if ("joined" in claim) {
						const winner = await lookup();
						if (winner) return replay(winner);
						continue;
					}
					// A shutdown during the claim wins over stages that expired meanwhile.
					if ("stale" in claim) return refuse(closed ? closing : stale(positionsOf(claim.stale)));
				} catch (error) {
					if (error instanceof DraftDispatchFull) return refuse(dispatchFull);
					if (error instanceof DraftReceiptExpired)
						return refuse(closed ? closing : changed("batch"));
					if (error instanceof StageError && error.message === "Upload busy · nothing sent")
						return refuse(busy);
					if (!(error instanceof StageError)) throw error;
				}
				return refuse(refused);
			}
			return refuse(busy);
		}
		admitting.set(key, admission);
		try {
			return await admission;
		} finally {
			admitting.delete(key);
		}
	}

	/** An identical replay of a claimed Review needs a live session and the exact binding. */
	const replayer = (scope: FileScope, id: string, binding: string, legacy?: () => string) => ({
		lookup: () =>
			db.use((tx) =>
				tx.get<{ binding: string; active: number }>(
					sql`SELECT binding,${authenticated(scope, now())} AS active FROM image_job WHERE id=${id} AND file_phase IS NOT NULL`,
				),
			),
		replay: (previous: { binding: string; active: number }): Answer =>
			previous.active && (previous.binding === binding || previous.binding === legacy?.())
				? { jobId: id }
				: invalid,
	});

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
		const proof = pendingTokens.verify(scope, live.slots, categories);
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
		const binding = boundFor(scope, derivedFileBinding(mac, scope.owner, token, live));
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
		const proof = pendingTokens.verify(scope, live.slots, categories);
		if (proof?.error) return proof;
		const resolved = resolveImage(live, rows, contracts, wording);
		if (!resolved) return stale();
		if (resolved === "blocked") return invalid;
		// Only a new claim checks the acknowledgement: present exactly when the row is closed-absent.
		if (!acknowledgementMatches(live.acknowledgeD4, resolved.row.d4)) return invalid;
		return admit(scope, {
			proof,
			id,
			terms,
			binding,
			live,
			lookup,
			replay,
			termsNow: (revision, feeds, setting, modes, access) =>
				derivedTerms(live, resolved, revision, feeds, setting, modes, access),
			...derivedIntent(live, resolved),
			references: resolved.row.references,
			send: derivedSend(live, resolved),
			...imageClaim(live),
		});
	}

	async function reviewDerived(scope: FileScope, live: DerivedFileRequest) {
		const tooMany = uploadRefusal(live);
		if (tooMany) return tooMany;
		const resolved = resolveImage(live, rows, contracts, wording);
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
				? await toapisAccess(live.key, saved.revision, !scope.pending && !resolved.qwenWebp)
				: null;
		const reviewed = renewedReferences(live, result.reviewed);
		const terms = derivedTerms(
			reviewed,
			resolved,
			saved.revision,
			feeds,
			setting,
			result.reviewed,
			evidence?.access ?? null,
		);
		if (!terms) return stale(reviewed.files.map(({ position }) => position));
		const line = evidence && accessLine(evidence.access, live.input.model, evidence.skipped);
		const id = crypto.randomUUID();
		return issue(
			scope,
			reviewed,
			derivedIntent(reviewed, resolved),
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
				...(line && {
					access: { state: line.state, text: line.text },
					blockers: line.queues ? [] : [line.text],
				}),
				requiresConsent: terms.requiresConsent,
				acceptUnknown: false,
				requiresAcknowledgement: requiresAcknowledgement(resolved.row.d4),
			},
		);
	}

	return {
		async review(scope: FileScope, live: FileRequest | DerivedFileRequest) {
			if (closed) return closing;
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
			const evidence =
				provider === "toapis"
					? await toapisAccess(live.entry.key, saved.revision, !scope.pending)
					: null;
			const result = await reviewStages(
				stages,
				scope,
				live.files.map(({ stage }) => stage),
				setting,
			);
			if ("stale" in result) return stale(result.stale.map((index) => live.files[index].position));
			const reviewed = renewedReferences(live, result.reviewed);
			const terms = seedreamTerms(
				reviewed,
				saved.revision,
				feeds,
				setting,
				result.reviewed,
				evidence?.access ?? null,
			);
			if (!terms) return stale(reviewed.files.map(({ position }) => position));
			const line = evidence && accessLine(evidence.access, live.input.model, evidence.skipped);
			const id = crypto.randomUUID();
			return issue(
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
			);
		},
		// While shutting down, Queue sends nothing and answers `closing`, never a refusal,
		// so a Retry of a claimed request stays available for after the restart.
		submit: (scope: FileScope, live: FileRequest | DerivedFileRequest) =>
			closed
				? Promise.resolve(closing)
				: supervise("derived" in live ? submitDerived(scope, live) : submit(scope, live)),
		/** A derived frame request with local frames (G8c), on the video routes. */
		frames: {
			review: async (scope: FileScope, live: DerivedVideoFileRequest) =>
				closed
					? closing
					: live.input.provider === "toapis"
						? reviewMiniFile(scope, live)
						: reviewVideoFile(scope, live),
			// While shutting down, a frame Queue answers `closing` and keeps its Retry, as an edit does.
			submit: (scope: FileScope, live: DerivedVideoFileRequest) =>
				closed ? Promise.resolve(closing) : supervise(submitVideoFile(scope, live)),
		},
		references: {
			review: async (scope: FileScope, live: VideoReferenceFileRequest) =>
				closed ? closing : reviewVideoFile(scope, live),
			submit: (scope: FileScope, live: VideoReferenceFileRequest) =>
				closed ? Promise.resolve(closing) : supervise(submitVideoFile(scope, live)),
		},
		mp4: {
			review: async (scope: FileScope, live: LocalMp4Request) =>
				!mp4Qualified(live) ? invalid : closed ? closing : reviewMp4(scope, live),
			submit: (scope: FileScope, live: LocalMp4Request) =>
				!mp4Qualified(live)
					? Promise.resolve(invalid)
					: closed
						? Promise.resolve(closing)
						: supervise(submitVideoFile(scope, live)),
		},
		miniMp4: {
			review: async (scope: FileScope, live: MiniMp4Request) =>
				!miniQualified ? invalid : closed ? closing : reviewMiniFile(scope, live),
			submit: (scope: FileScope, live: MiniMp4Request) =>
				!miniQualified
					? Promise.resolve(invalid)
					: closed
						? Promise.resolve(closing)
						: supervise(submitVideoFile(scope, live)),
		},
		wav: {
			review: async (scope: FileScope, live: MiniWavRequest) =>
				!localWavQualified ? invalid : closed ? closing : reviewMiniFile(scope, live),
			submit: (scope: FileScope, live: MiniWavRequest) =>
				!localWavQualified
					? Promise.resolve(invalid)
					: closed
						? Promise.resolve(closing)
						: supervise(submitVideoFile(scope, live)),
		},
		async close() {
			closed = true;
			stopping.abort();
			line?.wake();
			while (active.size) await Promise.allSettled(active);
			await Promise.all([line?.close(), draftLine?.close()]);
		},
		commitUnreadable: draftLine?.commitUnreadable,
		credentialsChanged: async () => {
			await Promise.all([line?.wake(), draftLine?.credentialsChanged()]);
		},
		leave: (id: string) => (closed ? Promise.resolve("closing" as const) : supervise(leave(id))),
	};
}
export type FileQueue = Awaited<ReturnType<typeof createFileQueue>>;
