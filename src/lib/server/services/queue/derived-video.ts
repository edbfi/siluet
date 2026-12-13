// Queue requests for derived video rows (catalog engine spec, "Claims and
// replay"). Review resolves the row in the current video projection. A submit is parsed
// structurally and never looks the row up: its signature is checked first, then a claimed Review
// replays from storage, and only a new claim resolves the row and re-validates the exact body.

import { sql } from "drizzle-orm";
import { parseReferenceUrl, referenceCap } from "../../../shared/image-studio/references";
import { redactPrompt } from "../../../shared/image-studio/review";
import { filteringFields } from "../../../shared/media-catalog/filtering";
import { isFrameOperation } from "../../../shared/media-catalog/frame-roles";
import { isHappyWanKey } from "../../../shared/media-catalog/happywan";
import { isMuseKey } from "../../../shared/media-catalog/muse";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueOperation,
} from "../../../shared/media-catalog/queue-row";
import { resolveOperationKey } from "../../../shared/media-catalog/registry";
import { reviewedRules } from "../../../shared/media-catalog/rules";
import { type RowSchemas, validateBody } from "../../../shared/media-catalog/schema";
import { miniVideoReferenceLimits } from "../../../shared/media-catalog/toapis-mini";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import { videoDispositions } from "../../../shared/media-catalog/video-rules";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { poyoRateKey } from "../../../shared/pricing/poyo-feed";
import { accessBinding, accessLine, type ModelAccess } from "../../../shared/providers/inventory";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import {
	buildDerivedVideoBody,
	buildToapisDerivedVideoBody,
	type DerivedVideoDraft,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import {
	type DerivedVideoWording,
	derivedVideoWording,
} from "../../../shared/video-studio/derived-video-review";
import { poyoFrameLabels, poyoFrameLabelsFor } from "../../../shared/video-studio/poyo-frames";
import {
	hiddenReference,
	poyoReferenceLabelsFor,
} from "../../../shared/video-studio/poyo-references";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import { saveLimitProblem } from "../../../shared/video-studio/save-profile";
import {
	hiddenSeedanceReference,
	seedanceImageAudioCounts,
	seedanceImageAudioSlots,
	seedanceReferenceKind,
	seedanceReferenceLabelsFor,
} from "../../../shared/video-studio/seedance-references";
import { wanGuidance } from "../../../shared/video-studio/wan-guidance";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { inventoryAccess } from "../../db/inventory-store";
import { videoClaimWindowMs } from "../../db/poll-windows";
import { readPromptStorageIn } from "../../db/prompt-storage";
import { nextProviderStart } from "../../db/provider-gate";
import {
	type C2Qualification,
	c2BodyMatches,
	c2Key,
	c2Profile,
	c2Selection,
} from "../../providers/poyo/c2-qualification";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import { type ReviewManualPins, reviewManualTerms } from "../../providers/poyo/review-manuals";
import { textFrameIssuers } from "../../providers/poyo/text-frame-calibrations";
import {
	type TextFrameIssuer,
	textFrameCell,
	textFrameModel,
	textFrameProfiles,
} from "../../providers/poyo/text-frame-qualification";
import { currentC2, videoQueueRowFor } from "../../providers/poyo/video-queue";
import { wanGuidanceMaker, wanGuidancePins } from "../../providers/poyo/wan-guidance";
import { containerNoteProblem } from "../../providers/toapis/container-notes";
import { countNoteProblem } from "../../providers/toapis/count-notes";
import { happyWanEvidenceProblem } from "../../providers/toapis/happywan";
import { museBodyProblem } from "../../providers/toapis/muse";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import { loadStudioPricingFeeds } from "../pricing/studio-feeds";
import type { PromptClaims } from "../prompts/claims";
import { fieldSnapshot } from "../prompts/snapshot";
import type { Inventory } from "../providers/inventory";
import {
	type createVideoAccess,
	type PoyoVideoAccess,
	poyoAccessMessage,
	poyoAccessQuery,
} from "../providers/video-access";
import {
	acceptedBinding,
	acknowledgementMatches,
	d4Blocked,
	parseAcknowledgement,
	requiresAcknowledgement,
} from "./acknowledgement";
import { c2Contract } from "./c2-contract";
import { toapisVideoJobContract, videoJobContract } from "./contract";
import { createQueueDrafts, type Editor, type QueueDrafts } from "./draft-queue";
import { reviewSigner, tokenFormat } from "./review-signature";
import { closedAbsentProblem, type VideoTarget } from "./video";

/** A derived video Queue request: the draft exactly as submitted, at one request and no retry. */
export type DerivedVideoRequest = {
	readonly derivedVideo: true;
	readonly key: QueueKey<VideoQueueOperation>;
	readonly draft: DerivedVideoDraft;
	readonly acceptUnknown: boolean;
	/**
	 * The transfer acknowledgement of a row that requires one (G11c), present only on a submit and
	 * claimed only as `true`.
	 */
	readonly acceptTerms?: boolean;
	/** The closed-absent acknowledgement (D4), present only as `true` on a submit. */
	readonly acknowledgeD4: boolean;
	readonly token: unknown;
};

/** Where a derived video row and its pinned schemas come from: the current projection by default. */
export type DerivedVideoRows = {
	readonly c2?: C2Qualification;
	readonly row: (key: QueueKey) => VideoQueueRow | undefined;
	readonly schemas: (key: QueueKey) => RowSchemas | undefined;
};
export const derivedVideoRows: DerivedVideoRows = {
	c2: currentC2,
	row: (key) => (key.provider === "toapis" ? toapisVideoQueueRowFor(key) : videoQueueRowFor(key)),
	schemas: (key) => (key.provider === "poyo" ? queueSchemas(key) : undefined),
};

const requestKeys = [
	"draft",
	"operationKey",
	"count",
	"retryLimit",
	"acceptUnknown",
	"acceptTerms",
	"acknowledgeD4",
	"token",
];
const draftKeys = ["model", "operation", "prompt", "options"];
const frameDraftKeys = [...draftKeys, "frames"];
const videoDraftKeys = [...draftKeys, "referenceVideo"];
const referenceDraftKeys = [...draftKeys, "references"];
const keyKeys = ["provider", "model", "route", "operation"];
// Far above any frame URL Siluet sends; the row's own checks read each one once it resolves.
const frameUrlCeiling = 8192;
const frameLimit = 2;
// The image references class bounds the wire at Siluet's reference cap (G8b); each row checks its
// own maximum.
const referenceLimit = referenceCap;
// Far above any documented prompt limit; the row's own limit is checked once it resolves.
const promptCeiling = 200_000;
const maxOptions = 64;

const plain = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" &&
	value !== null &&
	(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const exactly = (value: Record<string, unknown>, keys: readonly string[]) =>
	Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const scalar = (value: unknown) =>
	typeof value === "string" ||
	typeof value === "boolean" ||
	(typeof value === "number" && Number.isFinite(value));

/**
 * A derived video request checked by shape alone, or null. H3 Max keeps its own reviewed parser.
 * Only a new claim checks the acknowledgement against the row.
 */
export function parseDerivedVideoRequest(
	value: unknown,
	action: "review" | "submit" = "review",
): DerivedVideoRequest | null {
	if (
		!plain(value) ||
		Object.keys(value).some((key) => !requestKeys.includes(key)) ||
		value.count !== 1 ||
		value.retryLimit !== 0 ||
		typeof value.acceptUnknown !== "boolean"
	)
		return null;
	const acknowledgeD4 = parseAcknowledgement(value, action);
	const key = value.operationKey;
	const draft = value.draft;
	// A frame operation's draft carries its frame URLs, and only a frame operation's (G8).
	const framed = plain(key) && typeof key.operation === "string" && isFrameOperation(key.operation);
	// The exact ToAPIs operation selects its reference kind and slot limit.
	const referenceKind = plain(key) ? seedanceReferenceKind(key) : null;
	const museReferences =
		plain(key) && key.operation === "image-reference-to-video" && isMuseKey(key);
	const poyoReferences = plain(key) && key.operation === "reference-to-video";
	const guidance =
		plain(key) && wanGuidance(key) && plain(draft) && Object.hasOwn(draft, "referenceVideo");
	const referenced = !guidance && (poyoReferences || museReferences || referenceKind !== null);
	// Separate transfer or Save-risk acceptance is carried only on submit.
	if (
		Object.hasOwn(value, "acceptTerms") &&
		(action !== "submit" ||
			(referenceKind !== "image-audio" && !isHappyWanKey(key)) ||
			typeof value.acceptTerms !== "boolean")
	)
		return null;
	const maxReferences =
		referenceKind === "video"
			? miniVideoReferenceLimits.max
			: referenceKind === "image" || museReferences
				? 9
				: referenceKind === "image-audio"
					? seedanceImageAudioSlots.length
					: referenceLimit;
	if (
		acknowledgeD4 === null ||
		!plain(key) ||
		!exactly(key, keyKeys) ||
		!(
			(key.provider === "poyo" &&
				key.route === "POST /api/generate/submit" &&
				(key.operation === "text-to-video" || framed || poyoReferences)) ||
			(key.provider === "toapis" &&
				key.route === "POST /v1/videos/generations" &&
				(key.operation === "text-to-video" || framed || museReferences || referenceKind !== null))
		) ||
		typeof key.model !== "string" ||
		!poyoRateKey.test(key.model) ||
		key.model.includes("..") ||
		resolveOperationKey(key) !== undefined ||
		!plain(draft) ||
		(guidance &&
			(typeof draft.referenceVideo !== "string" ||
				draft.referenceVideo.length > frameUrlCeiling)) ||
		!exactly(
			draft,
			guidance
				? videoDraftKeys
				: framed
					? frameDraftKeys
					: referenced
						? referenceDraftKeys
						: draftKeys,
		) ||
		(referenced &&
			(!Array.isArray(draft.references) ||
				draft.references.length < 1 ||
				draft.references.length > maxReferences ||
				!Array.from(draft.references).every(
					(link) => typeof link === "string" && link.length <= frameUrlCeiling,
				))) ||
		(framed &&
			(!Array.isArray(draft.frames) ||
				draft.frames.length < 1 ||
				draft.frames.length > frameLimit ||
				!draft.frames.every(
					(frame) => typeof frame === "string" && frame.length <= frameUrlCeiling,
				))) ||
		draft.model !== key.model ||
		draft.operation !== key.operation ||
		typeof draft.prompt !== "string" ||
		draft.prompt.length > promptCeiling ||
		!plain(draft.options) ||
		Object.keys(draft.options).length > maxOptions ||
		!Object.values(draft.options).every(scalar)
	)
		return null;
	return {
		derivedVideo: true,
		key: key as QueueKey<VideoQueueOperation>,
		draft: structuredClone(draft) as DerivedVideoDraft,
		acceptUnknown: value.acceptUnknown,
		...(typeof value.acceptTerms === "boolean" && { acceptTerms: value.acceptTerms }),
		acknowledgeD4,
		token: value.token,
	};
}

/**
 * The current row and exact body for a derived video draft, or null when the row is gone or no
 * longer accepts the draft: the browser's validation, then both pinned schemas with the reviewed
 * rules, no defaults.
 */
export function resolveDerivedVideo(live: DerivedVideoRequest, rows = derivedVideoRows) {
	if (live.key.provider !== "poyo") return null;
	const base = rows.row(live.key);
	const schemas = rows.schemas(live.key);
	if (!base || !schemas || !sameQueueKey(base.key, live.key)) return null;
	const selection = sameQueueKey(live.key, c2Key)
		? c2Selection(base, rows.c2, live.draft.options.resolution)
		: { row: base };
	if (!selection) return null;
	const { row, scope } = selection;
	const validated = validateDerivedVideoDraft(row, live.draft);
	if (!validated.ok) return null;
	const body = buildDerivedVideoBody(row, validated.draft);
	if (scope && !c2BodyMatches(body, scope === "literal")) return null;
	// G7's reading of `x-server-validation` clears text-to-video on the rows it names.
	const target = {
		model: live.key.model,
		operation: live.key.operation,
		dispositions: videoDispositions,
	};
	if (validateBody(schemas, body.input, reviewedRules, target).length) return null;
	return {
		row,
		body,
		scope,
		// The reviewed values, an optional field left empty dropped, for the saved draft.
		options: validated.draft.options,
		frames: validated.draft.frames ?? [],
		references: validated.draft.referenceVideo
			? [validated.draft.referenceVideo]
			: (validated.draft.references ?? []),
	};
}

export function resolveQueueVideo(live: DerivedVideoRequest, rows: DerivedVideoRows) {
	if (live.key.provider === "poyo") {
		const resolved = resolveDerivedVideo(live, rows);
		return resolved && { ...resolved, provider: "poyo" as const, input: resolved.body.input };
	}
	if (live.key.route !== "POST /v1/videos/generations") return null;
	// This curated ToAPIs row is itself the reviewed schema. The same strict draft validation
	// checks each field, its domain, and the row's exact frame slots.
	const row = rows.row(live.key);
	if (
		!row ||
		!sameQueueKey(row.key, live.key) ||
		(isHappyWanKey(row.key) && happyWanEvidenceProblem(row))
	)
		return null;
	const validated = validateDerivedVideoDraft(row, live.draft);
	if (!validated.ok) return null;
	const body = buildToapisDerivedVideoBody(row, validated.draft);
	if (isMuseKey(row.key) && museBodyProblem(row, body)) return null;
	return {
		row,
		body,
		provider: "toapis" as const,
		input: body,
		options: validated.draft.options,
		frames: validated.draft.frames ?? [],
		references: validated.draft.references ?? [],
	};
}

type ResolvedVideo = NonNullable<ReturnType<typeof resolveQueueVideo>>;
type AccessEvidence =
	| { provider: "poyo"; record: PoyoVideoAccess | null | undefined }
	| { provider: "toapis"; access: ModelAccess; skipped: boolean };

/**
 * The outgoing body as Review shows it: any link in the prompt redacted, every value at a frame
 * slot's wire replaced by its role, read from the row's slot metadata (G8), and every value at a
 * reference row's wire replaced by its position (G8b), so no frame or reference URL returns.
 */
export function redacted(
	body: PoyoVideoBody,
	row?: Pick<VideoQueueRow, "frames" | "references">,
): PoyoVideoBody {
	// A blank optional prompt was left out, and stays out (G8).
	const input: Record<string, unknown> = {
		...body.input,
		...(body.input.prompt !== undefined && { prompt: redactPrompt(String(body.input.prompt)) }),
	};
	for (const slot of row?.frames ?? []) {
		const hidden = `[${poyoFrameLabels[slot.role]} URL hidden]`;
		if (slot.index === undefined) input[slot.wire] = hidden;
		else if (Array.isArray(input[slot.wire]))
			input[slot.wire] = (input[slot.wire] as unknown[]).map((value, index) =>
				index === slot.index ? hidden : value,
			);
	}
	if (Array.isArray(input.reference_video_urls))
		input.reference_video_urls = ["[Reference video URL hidden]"];
	const wire = row?.references?.wire;
	if (wire && Array.isArray(input[wire]))
		input[wire] = (input[wire] as unknown[]).map((_, index) => hiddenReference(index + 1));
	return { ...body, input: input as PoyoVideoBody["input"] };
}

/** The statements a claim stores beside the job, as a shipped video job stores its disclosures. */
export const statements = (bound: DerivedVideoWording) =>
	[
		bound.samePath,
		bound.routing,
		...bound.d4,
		bound.save,
		bound.output,
		bound.access,
		bound.framing,
		...(bound.references ?? []),
		...(bound.scalarOptions ?? []),
		bound.price,
		// The accepted transfer acknowledgement, which the claim's binding also covers (G11c).
		bound.terms,
	].filter((statement): statement is string => !!statement);

function c2Wording(
	written: DerivedVideoWording,
	scope: typeof c2Profile | "literal",
): DerivedVideoWording {
	const settings = "Poyo.ai Seedance 2.5 text to video at 1080p, 16:9, 4 seconds, audio off.";
	if (scope === "literal")
		return {
			...written,
			samePath: settings,
			routing:
				"Only this exact request was checked for 8-bit AVC SDR. A different result can still incur a charge and stay with Poyo.ai.",
		};
	return {
		...written,
		samePath: settings,
		routing:
			"Expect a 1,920 × 1,080 MP4. Gallery checks HEVC Main 10 with limited-range BT.709 SDR or ordinary 8-bit AVC SDR, with optional AAC-LC audio. If your browser cannot play HEVC, download the original.",
		save: "Gallery saves up to 64 MiB and 30 seconds plus 1 second for rounding. Poyo.ai may charge for a result outside these limits or in an unsupported format.",
	};
}

export type DerivedVideoOptions = {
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
	dispatch: (id: string, key: string, target: VideoTarget) => Promise<void>,
	{
		rows = derivedVideoRows,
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
	const members = createQueueDrafts(installation, sign, drafts, now);
	const draft = ({ row, body }: ResolvedVideo, credentialRevision: number) => ({
		...row.key,
		body,
		credentialRevision,
		contract: row.contract,
	});
	const invalid = { error: "invalid" } as const;
	/** Shutdown has stopped admission; nothing was claimed or sent. */
	const closing = { error: "closing" } as const;
	const stale = { error: "stale" } as const;
	/** derived-video-review-v1 signs what a submit carries, so a claimed Review replays without its row. */
	const signature = (id: string, terms: string, owner: string, live: DerivedVideoRequest) =>
		sign("derived-video-review-v1", id, terms, owner, live.key, live.draft, 1, 0);
	/**
	 * derived-video-terms-v1 binds the exact body, the row's contract digest, its Save limit, every
	 * bound statement, the key's balance-verified record, and the quote of the built body with the
	 * feed and the price basis it came from: an unknown price asks for consent, and a quote that
	 * changes or expires before the claim makes the Review stale.
	 */
	function terms(
		resolved: ResolvedVideo,
		evidence: AccessEvidence,
		pricing: PricingFeeds,
		time: number,
	) {
		const { row, body, input } = resolved;
		const quote = estimateDerivedPrice(pricing, row, input, time);
		const requiresConsent = quote.status === "unknown";
		const record = evidence.provider === "poyo" ? evidence.record : null;
		const line = evidence.provider === "toapis" ? accessLine(evidence.access, row.key.model) : null;
		const model = textFrameModel(row.key);
		const frameInput = resolved.provider === "poyo" ? resolved.input : undefined;
		const frame = model && frameInput && textFrameCell(model, frameInput);
		const issuer =
			model && row.save?.seconds === textFrameProfiles[model].seconds
				? frameIssuers.find((issuer) => issuer.model === model && issuer.digest === row.contract)
				: undefined;
		const allowance = frame && issuer?.allowances.find((id) => id === frame.id);
		const frameCell =
			allowance && !issuer?.legacy && typeof frameInput?.aspect_ratio === "string"
				? { resolution: "1080p" as const, aspect_ratio: frameInput?.aspect_ratio }
				: undefined;
		const written = wording(row, input);
		const frameRouting =
			allowance && frame && model
				? `${textFrameProfiles[model].source} lists an expected ${frame.width.toLocaleString("en-US")} × ${frame.height.toLocaleString("en-US")} frame for ${textFrameProfiles[model].label} at 1080p and ${frameInput?.aspect_ratio}. Gallery can save that exact frame.${frameCell ? " Gallery checks for 8-bit SDR AVC in MP4 with optional AAC-LC audio, up to 64 MiB." : ""} A different oversized or unsupported result can still incur a charge and stays with Poyo.ai.`
				: undefined;
		const scope = resolved.provider === "poyo" ? resolved.scope : undefined;
		const jobWording = scope
			? c2Wording(written, scope)
			: line
				? { ...written, access: line.text }
				: frameRouting
					? { ...written, routing: frameRouting }
					: written;
		// Review signs the hold notice, while Jobs records the selected clip's terms.
		const bound =
			model === "seedance-2" && frameInput?.resolution === "1080p" && !issuer
				? {
						...jobWording,
						routing: [
							jobWording.routing,
							"The 4:3 and 3:4 options at 1080p await Gallery qualification.",
						]
							.filter(Boolean)
							.join(" "),
					}
				: jobWording;
		const blockers = [
			frame && !allowance ? "This 1080p frame awaits Gallery qualification." : null,
			saveLimitProblem({ save: row.save ?? null }),
			// A count note bound to a stale page or status guide leaves the row Review-only (G11a), and
			// so does a container note bound to a stale record or digest (rule 3).
			countNoteProblem(row),
			containerNoteProblem(row),
			closedAbsentProblem(row.d4, filteringFields[row.key.provider], input),
			line ? (line.queues ? null : line.text) : record ? null : poyoAccessMessage,
		].filter((s): s is string => !!s);
		const digest =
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
						...(Object.hasOwn(input, "reference_video_urls") && wanGuidance(row.key)
							? [wanGuidancePins[row.key.model], wanGuidanceMaker]
							: []),
						body,
						row.contract,
						row.save ?? null,
						bound,
						blockers,
						...(allowance ? [allowance] : []),
						...(scope ? [scope] : []),
					)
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
		return { blockers, bound, jobWording, digest, quote, requiresConsent, allowance, frameCell };
	}

	async function readEvidence(
		tx: Pick<InstallationTransaction, "get">,
		key: DerivedVideoRequest["key"],
		readable: number | null,
		time: number,
	): Promise<AccessEvidence> {
		if (key.provider === "poyo")
			return { provider: "poyo", record: await tx.get<PoyoVideoAccess>(poyoAccessQuery) };
		return {
			provider: "toapis",
			access: await inventoryAccess(
				tx,
				{ origin: toapisOrigin, scope: "video", key, readable },
				time,
			),
			skipped: false,
		};
	}

	async function review(
		owner: string,
		live: DerivedVideoRequest,
		editor?: Editor,
		automatic = true,
	) {
		const resolved = resolveQueueVideo(live, rows);
		if (!resolved) return invalid;
		const { row, body, frames, references, provider } = resolved;
		const { record, saved } = await access.current(provider);
		const evidence: AccessEvidence =
			provider === "poyo"
				? { provider, record }
				: inventory && automatic && saved
					? { provider, ...(await inventory.review(live.key, "video")) }
					: await installation.use((db) =>
							readEvidence(db, live.key, saved?.revision ?? null, now()),
						);
		const time = now();
		const { blockers, bound, digest, quote, requiresConsent } = terms(
			resolved,
			evidence,
			await feeds(time),
			time,
		);
		if (d4Blocked(row.d4, bound.d4, provider)) return invalid;
		const line =
			evidence.provider === "toapis"
				? accessLine(evidence.access, row.key.model, evidence.skipped)
				: null;
		const id = crypto.randomUUID();
		const frameLabels = poyoFrameLabelsFor(row.frames ?? [], frames);
		const referenceKind = seedanceReferenceKind(row.key);
		return members.issue(owner, editor, draft(resolved, saved?.revision ?? 0), {
			token: [id, digest, signature(id, digest, owner, live)].join("."),
			quote,
			requiresConsent,
			acceptUnknown: false,
			requiresAcknowledgement: requiresAcknowledgement(row.d4),
			// A transfer acknowledgement starts unchecked beside the unknown-total consent (G11c).
			...(bound.terms && { requiresTerms: true, acceptTerms: false }),
			wording: bound,
			blockers,
			...(line && { access: { state: line.state, text: line.text } }),
			preview:
				provider === "poyo"
					? redacted(body, row)
					: {
							...body,
							...(body.prompt !== undefined && { prompt: redactPrompt(body.prompt) }),
							...(body.metadata && {
								metadata: { negative_prompt: redactPrompt(body.metadata.negative_prompt) },
							}),
							...(body.image_urls && {
								image_urls: body.image_urls.map((_, i) => hiddenReference(i + 1)),
							}),
							...(body.image_with_roles && {
								image_with_roles: body.image_with_roles.map(({ role }, i) => ({
									role,
									url:
										referenceKind === "image" || referenceKind === "image-audio"
											? hiddenSeedanceReference(referenceKind, i + 1)
											: frameLabels[i],
								})),
							}),
							...(body.audio_with_roles && {
								audio_with_roles: body.audio_with_roles.map(({ role }) => ({
									role,
									url: hiddenSeedanceReference("image-audio", 2),
								})),
							}),
							...(body.video_with_roles && {
								video_with_roles: body.video_with_roles.map(({ role }, i) => ({
									role,
									url: hiddenSeedanceReference("video", i + 1, references.length),
								})),
							}),
							// An uncorrelated row (G11a decision 2) sends no business ID.
							...(row.recovery !== "uncorrelated" && {
								client_business_id: "[Siluet assigns a correlation ID at Queue]",
							}),
						},
			frames: frameLabels,
			...(row.references && {
				references:
					live.draft.referenceVideo !== undefined
						? [`Reference video · ${parseReferenceUrl(references[0])?.hostname}`]
						: referenceKind
							? seedanceReferenceLabelsFor(referenceKind, references)
							: poyoReferenceLabelsFor(references),
			}),
		});
	}

	async function submit(owner: string, input: DerivedVideoRequest, editor?: Editor) {
		const live = structuredClone(input);
		const match = typeof live.token === "string" && tokenFormat.exec(live.token);
		if (!match) return invalid;
		const [, id, reviewed, signed] = match;
		const accepted = acceptedBinding(sign, signed, live.acceptUnknown, live.acknowledgeD4);
		// A transfer acknowledgement binds its own claim, so claims without one replay unchanged.
		const consent =
			live.acceptTerms === undefined
				? accepted
				: sign("accepted-terms-v1", accepted, live.acceptTerms);
		const binding = members.verify(editor, signed, signature(id, reviewed, owner, live), consent);
		if (!binding) return invalid;
		const existing = sql`SELECT binding FROM image_job WHERE id=${id}`;
		const replay = (row: { binding: string }) =>
			row.binding === binding ? { jobId: id } : invalid;
		const prior = await installation.use((db) => db.get<{ binding: string }>(existing));
		if (prior) return replay(prior);
		const resolved = resolveQueueVideo(live, rows);
		if (!resolved) return stale;
		const { row, body, references, provider, options } = resolved;
		const written = wording(row, resolved.input);
		if (d4Blocked(row.d4, written.d4, provider)) return invalid;
		// Only a new claim checks the acknowledgement: present exactly when the row is closed-absent.
		if (!acknowledgementMatches(live.acknowledgeD4, row.d4)) return invalid;
		// A row with transfer terms claims only with both acceptances; another row takes neither.
		if (
			written.terms
				? live.acceptTerms !== true || !live.acceptUnknown
				: live.acceptTerms !== undefined
		)
			return invalid;
		const context = await access.current(provider);
		// An uncorrelated ToAPIs row (G11a decision 2) has no business ID: its job reads only by the
		// acknowledged task ID, and a lost acknowledgement stays uncertain.
		const uncorrelated = provider === "toapis" && row.recovery === "uncorrelated";
		const business = provider === "toapis" && !uncorrelated ? `siluet-${id}` : null;
		const ticket = prompts?.enter();
		if (ticket === null) return closing;
		const claim = await members
			.claim(owner, editor, id, draft(resolved, context.saved?.revision ?? 0), async (tx) => {
				const competing = await tx.get<{ binding: string }>(existing);
				if (competing) return replay(competing);
				const time = now();
				// The key's record and revision, and the feeds, are read again in this transaction.
				const evidence = await readEvidence(tx, live.key, context.saved?.revision ?? null, time);
				const revision =
					evidence.provider === "poyo" ? evidence.record?.revision : evidence.access.revision;
				const pricing = await feeds(time);
				// A re-pin, withdrawal or removal during the asynchronous checks also stales
				// the ordinary settings on this key. Claimed replay has already returned.
				if (
					sameQueueKey(live.key, c2Key) &&
					resolveDerivedVideo(live, rows)?.row.contract !== row.contract
				)
					return stale;
				const current = terms(resolved, evidence, pricing, time);
				if (
					!context.saved ||
					revision !== context.saved.revision ||
					current.digest !== reviewed ||
					current.blockers.length
				)
					return stale;
				// Consent is checked after the digest, so an expired known price is stale, not invalid.
				if (current.requiresConsent && !live.acceptUnknown) return invalid;
				const until = await nextProviderStart(tx, provider, "submit", time);
				if (until > time) return { error: "cooldown" as const, until };
				const save = row.save?.seconds ?? null;
				const contract =
					live.key.provider === "toapis" && live.key.route === "POST /v1/videos/generations"
						? toapisVideoJobContract(
								{ ...live.key, provider: live.key.provider, route: live.key.route },
								row.contract,
								row.basis,
								// 2.5 flash sends its documented default `output_format: "mp4"` explicitly.
								row.fixed?.output_format === "mp4" ? "mp4" : undefined,
								{
									...(seedanceReferenceKind(row.key) === "image-audio"
										? { mediaCounts: seedanceImageAudioCounts }
										: { references: references.length || undefined }),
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
									sign,
									{ id, revision: context.saved.revision, binding },
									row.contract,
									resolved.body,
								)
							: videoJobContract(row.key, row.contract, {
									frames: row.frames?.map(({ role }) => role),
									references: row.references ? references.length : undefined,
									referenceVideo: live.draft.referenceVideo !== undefined,
									frameAllowance: current.allowance,
									frameCell: current.frameCell,
								});
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,model,operation,quote,accepted_unknown,state,created_at,poll_deadline,video_terms,business_id,save_seconds,contract)
						VALUES(${id},${binding},${provider},${context.saved.revision},${row.key.model},${row.key.operation},${JSON.stringify(current.quote)},${Number(live.acceptUnknown)},'submitting',${time},${time + videoClaimWindowMs},${JSON.stringify(statements(current.jobWording))},${business},${save},${contract})`);
				return { key: context.saved.key, storage: prompts && (await readPromptStorageIn(tx)) };
			})
			// The save is queued before the claim leaves admission, so shutdown drains it.
			.then((result) => {
				if ("storage" in result && result.storage)
					prompts?.save(id, result.storage, () =>
						fieldSnapshot("video", row.key, body, options, row.fields),
					);
				return result;
			})
			.finally(() => ticket?.leave());
		// A stale claim answers with a fresh Review, which sends nothing to the provider.
		if ("error" in claim && claim.error === "stale") {
			const fresh = await review(owner, live, editor, false);
			return "token" in fresh ? { error: "stale" as const, review: fresh } : stale;
		}
		if (!("key" in claim) || typeof claim.key !== "string") return claim;
		// Only the transaction that inserted the job can dispatch.
		await members.dispatch(id, async () => {
			if (provider === "poyo") await dispatch(id, claim.key, { provider, body });
			else if (business !== null || uncorrelated)
				await dispatch(id, claim.key, {
					provider,
					body,
					business,
					objects: row.submitObjects,
					statuses: row.submitStatuses,
				});
		});
		return { jobId: id };
	}

	return { review, submit };
}
