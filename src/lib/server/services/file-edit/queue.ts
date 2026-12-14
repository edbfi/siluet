import { createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { derivedWording } from "../../../shared/image-studio/catalog-review";
import { fileDisclosure } from "../../../shared/image-studio/file-edit";
import { queueEvidenceProblem } from "../../../shared/media-catalog/filtering";
import { seedreamRoutes } from "../../../shared/media-catalog/registry";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import type { StagedMediaDescriptor } from "../../../shared/media-staging/descriptor";
import { accessLine, type InventoryKey } from "../../../shared/providers/inventory";
import { derivedVideoWording } from "../../../shared/video-studio/derived-video-review";
import { imageCredentialAccess } from "../../db/image-credential-access";
import type { Installation } from "../../db/installation";
import { inventoryAccess } from "../../db/inventory-store";
import { mediaCleaning } from "../../db/media-cleaning";
import type { providerStore } from "../../db/provider-store";
import type { ReviewManualPins } from "../../providers/poyo/review-manuals";
import { measuredFlashEvidence } from "../../providers/toapis/flash-edit";
import { toapisVideoUploadUrl } from "../../providers/toapis/upload";
import type { RecordInput } from "../diagnostics/redaction";
import type { FileStages } from "../media-staging/stages";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import type { PromptClaims } from "../prompts/claims";
import type { Inventory } from "../providers/inventory";
import { type PoyoVideoAccess, poyoAccessQuery } from "../providers/video-access";
import {
	acknowledgementMatches,
	d4Blocked,
	requiresAcknowledgement,
} from "../queue/acknowledgement";
import {
	type DerivedRows,
	derivedImageContract,
	derivedRows,
	type ImageContracts,
} from "../queue/derived";
import { type DerivedVideoRows, derivedVideoRows } from "../queue/derived-video";
import {
	type Acceptance,
	acceptanceTerms,
	acceptedDisclosure,
	parseReviewToken,
	provisionalTokens,
} from "./acceptance";
import { acceptedFileBinding, derivedFileBinding, r1bReviewSignature } from "./accepted-binding";
import { type Answer, busy, closing, invalid, stale, unavailable } from "./admission/answer";
import { createFileAdmission, type DraftDispatch } from "./admission/coordinator";
import { createFileReplayer } from "./admission/replay";
import type { fileDispatcher } from "./dispatch";
import { checkedDraft } from "./draft-identity";
import {
	accepted,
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
import { type LocalMp4Request, localEditSave, localMp4Send, mp4Slots } from "./local-mp4";
import type { MiniMp4Request } from "./mini-mp4";
import type { MiniWavRequest } from "./mini-wav";
import {
	localFlashMp4Qualified as releasedFlashMp4Qualified,
	localMp4AudioQualified as releasedLocalMp4AudioQualified,
	localMp4Qualified as releasedLocalMp4Qualified,
	localMiniMp4Qualified as releasedMiniMp4Qualified,
} from "./mp4-qualification";
import type { DraftTerms } from "./numbered-copies";
import { reviewStages } from "./pending";
import type { DerivedFileRequest, FileDispatch, FileRequest } from "./request";
import { type StagedFiles, sizeRefusal } from "./staged-files";
import { frameIntent, frameSubmission, resolveVideoFile } from "./video/poyo/request";
import { frameReviewPreview, renewFrames } from "./video/poyo/review";
import { poyoReviewTerms, videoBlockers } from "./video/poyo/terms";
import { type VideoFileRequest, videoFilePrefix, videoReviewTokens } from "./video/review-token";
import {
	type MiniFileRequest,
	miniIntent,
	miniSubmission,
	renewMiniFiles,
	resolveMiniFile,
} from "./video/toapis/mini-request";
import { miniReviewTerms } from "./video/toapis/mini-terms";
import { mp4ReviewBinding } from "./video/toapis/mp4-binding";
import { miniPreview, mp4Preview } from "./video/toapis/preview";
import {
	type DerivedVideoFileRequest,
	frameShapeAnswer,
	handlePositions,
	type StagedVideoRequest,
	shapeTier,
	startSize,
	unqualifiedLocalFrames,
	type VideoReferenceFileRequest,
} from "./video-frames";
import { referenceFileDisclosure } from "./video-references";
import { localWavQualified as releasedLocalWavQualified } from "./wav-qualification";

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
	const { admit, supervise, isClosed, lifecycle, drafts } = createFileAdmission({
		db,
		nonce,
		stages,
		credential,
		dispatch,
		now,
		loadFeeds,
		readCleaning,
		shutdown,
		prompts,
		record,
	});
	const replayer = createFileReplayer(db, now);
	const { imageSignature, seedreamTerms, derivedTerms } = imageReviewBinding(
		mac,
		now,
		disclose,
		!!drafts,
		manualPins,
	);
	const reviewBatch = drafts && draftReview(drafts.batches, mac);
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

	const { videoSignature, videoToken } = videoReviewTokens(mac);
	const { mp4Intent, mp4Terms } = mp4ReviewBinding(
		mac,
		now,
		localMp4AudioQualified,
		readMeasuredFlashEvidence,
	);
	const miniFileTerms = miniReviewTerms(mac, now, videoWording, !!drafts);
	const { localVideoWording, videoTermsFor, frameTermsNow } = poyoReviewTerms(
		mac,
		now,
		videoWording,
		referenceDisclosure,
		!!drafts,
		manualPins,
	);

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
		const claim = { proof, id, terms, binding, live, lookup, replay };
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
		return admit(scope, {
			...claim,
			termsNow: () => null,
			...frameSubmission(live, resolved),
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
	 * distinct stage is reviewed once; a local starting frame on a shape-checked row is checked
	 * against its tier before any token is issued.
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
		const bound = localVideoWording(live, row, body, frame, pendingFrame);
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
		);
	}

	const miniQualified =
		!!drafts && localMp4Qualified && localMp4AudioQualified && localMiniMp4Qualified;
	const mp4Qualified = (live: LocalMp4Request) =>
		localMp4Qualified && (!live.flash || (localFlashMp4Qualified && !!drafts));

	function videoInventory(key: InventoryKey, revision: number | undefined) {
		return db.use((tx) =>
			inventoryAccess(
				tx,
				{
					origin: inventoryOrigin,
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
		const [result, access] = await Promise.all([
			reviewStages(stages, scope, [live.files[0].stage], setting),
			videoInventory(live.key, saved?.revision),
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
		);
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
		const [result, access] = await Promise.all([
			reviewStages<StagedMediaDescriptor>(
				stages,
				scope,
				live.handles.map((h) => h.stage),
				setting,
			),
			videoInventory(live.key, saved?.revision),
		]);
		const positions = live.files.map((f) => f.position);
		if ("stale" in result)
			return stale(result.stale.flatMap((i) => live.handles[i].positions).sort((a, b) => a - b));
		const reviewed = renewMiniFiles(live, result.reviewed, scope.pending);
		if (!reviewed) return stale(positions);
		if ("error" in reviewed) return reviewed;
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
		);
	}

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
			isClosed()
				? Promise.resolve(closing)
				: supervise("derived" in live ? submitDerived(scope, live) : submit(scope, live)),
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
				!localWavQualified ? invalid : isClosed() ? closing : reviewMiniFile(scope, live),
			submit: (scope: FileScope, live: MiniWavRequest) =>
				!localWavQualified
					? Promise.resolve(invalid)
					: isClosed()
						? Promise.resolve(closing)
						: supervise(submitVideoFile(scope, live)),
		},
		...lifecycle,
	};
}
export type FileQueue = Awaited<ReturnType<typeof createFileQueue>>;
