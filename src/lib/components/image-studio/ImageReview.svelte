<script lang="ts">
import { onDestroy, tick, untrack } from "svelte";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import { isKlingSet, klingCreditsPerUsd } from "#lib/shared/gallery/kling-image-set.ts";
import { offersBriaGif } from "#lib/shared/image-studio/bria-gif.ts";
import {
	type DerivedDraft,
	referenceFileByteLimit,
	referenceFileShapeError,
	shapeField,
} from "#lib/shared/image-studio/derived.ts";
import {
	type DerivedWording,
	derivedWordingForSchema,
	poyoSchemaSentence,
	queueHint,
	refusalNote,
} from "#lib/shared/image-studio/derived-review.ts";
import {
	answerPositions,
	cooldownMessage,
	fileAnswerMessage,
	fileLimitMessage,
	fileUnavailableMessage,
	fileUploadRoutes,
	neutralFilename,
	type StageDescriptor,
} from "#lib/shared/image-studio/file-edit.ts";
import {
	capitalised,
	isGifReference,
	localReferenceLimit,
	referenceCap,
	type SlotSources,
	slotLabel,
	uploadLimitMessageFor,
} from "#lib/shared/image-studio/references.ts";
import type { ImageReviewData, ReviewOperation } from "#lib/shared/image-studio/review.ts";
import { imageReviewFiltering } from "#lib/shared/image-studio/review-filtering.ts";
import {
	estimateDecodedImageReviewPrice,
	maximumReviewAttempts,
	quotedCredits,
	quotedImagesLine,
	reviewBatchCounts,
	reviewPriceExpiry,
	reviewPriceReason,
	reviewReferenceCharge,
	reviewReserve,
	reviewRetryLimits,
	watchReviewExpiry,
} from "#lib/shared/image-studio/review-price.ts";
import type { SeedreamDraft } from "#lib/shared/image-studio/seedream.ts";
import { seedreamEligibilityNote } from "#lib/shared/image-studio/seedream-options.ts";
import { type ZImageDraft, zImageDisclosure } from "#lib/shared/image-studio/z-image.ts";
import type { FilteringEvidence } from "#lib/shared/media-catalog/filtering.ts";
import type { ImageQueueRow, QueueKey, ReadQueueRow } from "#lib/shared/media-catalog/queue-row.ts";
import type { RatioSource } from "#lib/shared/media-catalog/ratio-match.ts";
import { type ReleasedImageOperation, zImageModel } from "#lib/shared/media-catalog/registry.ts";
import { sumAmounts } from "#lib/shared/pricing/decimal.ts";
import type { PriceEstimate } from "#lib/shared/pricing/estimate.ts";
import type { PricingFeeds, PricingProvider } from "#lib/shared/pricing/feeds.ts";
import { beforeNavigate, goto } from "$app/navigation";
import BatchPlan from "../studio/BatchPlan.svelte";
import {
	type Accepted,
	type BatchReview,
	changedTerms,
	type Editor,
	firstUploads,
	matchesReview,
	queueEnvelope,
	reviewSlot,
	reviewSlots,
} from "../studio/batch.ts";
import { type ClaimTarget, studioComposer } from "../studio/composer.svelte.ts";
import ImageReferenceGuidance from "./ImageReferenceGuidance.svelte";
import * as styles from "./image-review-styles.ts";
import LocalCopyDetails from "./LocalCopyDetails.svelte";
import type { LocalCopies } from "./local-copy.svelte.ts";
import { derivedOfflineQuote } from "./offline-quote.ts";
import { hostedPreview } from "./outgoing-body.ts";
import { type ReviewedAccess, reviewAccess } from "./review-access.ts";

let {
	modelId,
	ratioSource,
	held,
	catalog,
	cancelPrefill,
	connected,
	entry,
	review,
	draft,
	referenceLabels,
	duplicateWarning,
	feeds,
	nowMs,
	provider = undefined,
	operation = "generate",
	headingId = "studio-review-title",
	localCopies,
	catalogRow = null,
	refusedAt = null,
	pending = $bindable(null),
}: {
	modelId: string;
	ratioSource: RatioSource;
	held: boolean;
	catalog: { revision: string; publishedAt: string };
	cancelPrefill: () => void;
	connected: boolean;
	/** The exact operation and its D4 evidence: a released operation or a derived row's. */
	entry: { key: ReleasedImageOperation["key"] | QueueKey; evidence: FilteringEvidence } | null;
	review: ImageReviewData | null;
	draft: SeedreamDraft | ZImageDraft | DerivedDraft;
	referenceLabels: readonly string[];
	duplicateWarning: string | null;
	feeds: PricingFeeds;
	nowMs: number;
	provider?: PricingProvider;
	operation?: ReviewOperation;
	headingId?: string;
	/** The staged copies of the attached JPEG and PNG files, which Review and Queue send in order. */
	localCopies: LocalCopies;
	/** A Queue-eligible derived row. */
	catalogRow?: Omit<ReadQueueRow, "contract"> | null;
	/** The date Poyo.ai refused this model for this key, if it did. It never blocks Queue. */
	refusedAt?: number | null;
	/** The Review or Queue in flight. */
	pending?: "review" | "queue" | null;
} = $props();
const briaCopy = $derived(catalogRow && offersBriaGif(catalogRow.key) ? localCopies.at(1) : null);
// What a derived Review states and binds, shown offline before any Review request: with the
// draft's options, the billed tier and each omitted optional field's default. Its references count
// toward a documented total with Images, above which it names no set.
const bound = $derived(
	catalogRow
		? derivedWordingForSchema(
				poyoSchemaSentence(catalog.revision, catalog.publishedAt),
				catalogRow,
				"options" in draft ? (draft.options as Record<string, unknown>) : {},
				("references" in draft ? draft.references : undefined)?.length ?? 0,
				!!briaCopy &&
					(briaCopy.stage ? briaCopy.stage.mime === "image/gif" : isGifReference(briaCopy.file)),
			)
		: null,
);
// How many references Queue takes: the derived row's own range, or Seedream 5.5's 1–10.
const referenceRange = $derived(catalogRow?.references ?? { min: 1, max: referenceCap });
const references = $derived(("references" in draft ? draft.references : undefined) ?? []);
// A second-role edit's guides follow the references in one position space (G6b).
const guides = $derived(("guides" in draft ? draft.guides : undefined) ?? []);
const slots = $derived([...references, ...guides]);
// Its role counts name each slot by role; without them every name is today's.
const sources = $derived<SlotSources | undefined>(
	catalogRow?.guides ? { references: references.length, guides: guides.length } : undefined,
);
const nameOf = (position: number) => slotLabel(position, sources);
// Every local file the draft holds, counted from the draft itself: the staged copies are empty
// before they sync and absent with a file that cannot be staged (S:59).
const localFileTotal = $derived(slots.filter((reference) => reference.kind === "file").length);
const uploadProvider = $derived(catalogRow?.key.provider ?? provider ?? "poyo");
const localLimit = $derived(
	localReferenceLimit(uploadProvider, catalogRow?.references?.localMax ?? referenceCap),
);
const tooManyLocalFiles = $derived(localFileTotal > localLimit);

const providerNames = { poyo: "Poyo.ai", toapis: "ToAPIs" };
const tabs = [
	{ value: "review", label: "Review" },
	{ value: "batch", label: "Batch" },
	{ value: "outgoing", label: "Outgoing request" },
];
const panelId = (value: string) => `${headingId}-${value}`;
const tabId = (value: string) => `${panelId(value)}-tab`;
function moveTab(event: KeyboardEvent, index: number) {
	const last = tabs.length - 1;
	const stops: Readonly<Record<string, number | undefined>> = {
		ArrowRight: index === last ? 0 : index + 1,
		ArrowLeft: index === 0 ? last : index - 1,
		Home: 0,
		End: last,
	};
	const next = stops[event.key];
	if (next === undefined) return;
	event.preventDefault();
	tabValue = tabs[next].value;
	document.getElementById(tabId(tabValue))?.focus();
}
// The Batch tab's choices. A derived row queues one request with zero retries, so they never
// follow the creator from a Seedream batch to it.
let batchCount = $state(1);
let batchRetries = $state(0);
const count = $derived(catalogRow ? 1 : batchCount);
const retryLimit = $derived(catalogRow ? 0 : batchRetries);
let browserNow = $state<number>();
const batch = $derived({ count, retryLimit });
const maxAttempts = $derived(maximumReviewAttempts(batch));
const selectedProvider = $derived(review?.pricing.provider ?? provider);
const providerName = $derived(selectedProvider && providerNames[selectedProvider]);
const isEdit = $derived((review?.pricing.operation ?? operation) === "edit");
// The Kling series saves PNG only, so its bound Gallery line is its one expected-type statement.
// The derived row names the series before the draft validates and sets an entry.
const seriesKey = $derived(entry?.key ?? catalogRow?.key);
const pngSeries = $derived(!!seriesKey && isKlingSet(seriesKey));
const positioned = $derived(seriesKey?.operation === "image-layer-decomposition");
type FileReference =
	| { kind: "pending"; draft: string; generation: number }
	| { kind: "url"; url: string }
	| { kind: "file"; stage: StageDescriptor };
type QueueInput = {
	operationKey: ReleasedImageOperation["key"] | QueueKey;
	draft: SeedreamDraft | ZImageDraft | FileDraft | DerivedDraft;
	count: number;
	retryLimit: number;
	/** The staged files a file edit reviews, in reference order. */
	files?: { position: number; stage: StageDescriptor }[];
};
type FileDraft = Omit<SeedreamDraft, "references"> & {
	references: FileReference[];
	guides?: FileReference[];
};
type ReviewedFile = { position: number; stage: StageDescriptor };
// Active attachments, with guide files following the primary references.
const localFiles = $derived(
	modelId !== zImageModel.id && isEdit && localCopies.files.length ? localCopies.files : null,
);
const fileStages = $derived(
	localFiles?.flatMap(({ position, copy }) =>
		copy.stage ? [{ position, stage: copy.stage as StageDescriptor }] : [],
	) ?? null,
);
const fileCount = $derived(localFiles?.length ?? 0);
type ReviewTerms = BatchReview &
	ReviewedAccess & {
		files?: ReviewedFile[];
		token: string;
		quote: PriceEstimate;
		requiresConsent: boolean;
		/** A closed-absent row: Queue needs the D4 acknowledgement beside any consent. */
		requiresAcknowledgement?: boolean;
		editDisclosure?: readonly string[];
		disclosure?: readonly string[];
		/** What a derived Review bound. */
		wording?: DerivedWording;
	};
// A derived Review binds its D4 wording, so an open-absent row can queue with its disclosure.
const filtering = $derived(
	entry && imageReviewFiltering(entry.evidence, entry.key.provider, bound?.d4),
);
const unavailable = $derived.by(() => {
	// More local files than one request uploads: no Review, no Queue, whatever else holds.
	if (tooManyLocalFiles)
		return uploadLimitMessageFor(uploadProvider, localFileTotal - localLimit, localLimit);
	if (!connected && (modelId === zImageModel.id || catalogRow))
		return `Connect ${providerName ?? "Poyo.ai"} in Settings to queue.`;
	if (filtering?.unavailable) return filtering.unavailable;
	if (isEdit && duplicateWarning) return duplicateWarning;
	if (localFiles) {
		if (!connected) return "Connect Poyo.ai or ToAPIs in Settings to queue.";
		if (count !== 1 || retryLimit !== 0)
			return "Local-file Queue supports one request and zero additional attempts.";
		if (
			localFiles.length === localFileTotal &&
			localFiles.every(({ copy }) => copy.stage || copy.pendingSlot)
		) {
			const references = catalogRow?.references;
			if (!references?.file) return null;
			const limit = referenceFileByteLimit(uploadProvider, references);
			for (const { position, copy } of localFiles) {
				const size = copy.stage?.size ?? 0;
				if (size > limit)
					return fileLimitMessage(
						{ provider: uploadProvider, size, limit, position },
						copy.cleaned ? "cleaned copy" : "file",
						false,
						sources,
					);
				const problem = copy.shape && referenceFileShapeError(references, copy.shape);
				if (problem) return `${capitalised(nameOf(position))} ${problem}. Choose another image.`;
			}
			return null;
		}
		const waiting = localFiles.find(({ copy }) => !copy.stage);
		const status = waiting && localCopies.statusAt(waiting.position);
		if (fileCount === 1) return status || "Preparing the attached file…";
		return status
			? `${capitalised(nameOf(waiting.position))}: ${status}`
			: "Preparing the attached files…";
	}
	if (modelId === zImageModel.id && (count !== 1 || retryLimit !== 0))
		return "Z-Image Queue supports one request and zero additional attempts.";
	if (modelId === zImageModel.id && isEdit && references.length !== 1)
		return "Add one public image URL to review this edit.";
	if (
		isEdit &&
		(references.length < referenceRange.min ||
			references.length > referenceRange.max ||
			// A file that cannot be staged, in either role, never reaches the URL-only route.
			slots.some((reference) => reference.kind !== "url"))
	) {
		const offline = "Other formats stay available for offline Review.";
		// Optional references: Queue requires none, so it states what it takes.
		if (!referenceRange.min)
			return referenceRange.max === 1
				? `Queue takes one optional reference, a public image URL or a local JPEG or PNG file. ${offline}`
				: `Queue takes up to ${referenceRange.max} references, each a public image URL or a local JPEG or PNG file. ${offline}`;
		const range =
			referenceRange.min === referenceRange.max
				? `${referenceRange.max}`
				: `${referenceRange.min}–${referenceRange.max}`;
		return `Queue requires ${range} public image ${referenceRange.max === 1 ? "URL or local JPEG or PNG file" : "URLs or local JPEG and PNG files"}. ${offline}`;
	}
	return null;
});
const request = $derived.by((): QueueInput | null => {
	if (!review || !entry || unavailable) return null;
	// Typed through object: a derived draft's recursive option values defeat Snapshot's inference.
	const snapshot = $state.snapshot(draft as object) as QueueInput["draft"];
	if (!fileStages || modelId === zImageModel.id)
		return { operationKey: entry.key, draft: snapshot, count, retryLimit };
	// Preserve URL positions while pending slots acquire their staged descriptors.
	const withStages = (list: readonly { kind: string; url?: string }[], offset: number) =>
		list.map((reference, index): FileReference => {
			const copy = localCopies.at(offset + index + 1);
			if (copy) return reviewSlot(copy) as FileReference;
			return { kind: "url", url: reference.url ?? "" };
		});
	const own = (snapshot as SeedreamDraft).references;
	const second = "guides" in snapshot ? (snapshot.guides as DerivedDraft["guides"]) : undefined;
	return {
		operationKey: entry.key,
		draft: {
			...(snapshot as SeedreamDraft),
			references: withStages(own, 0),
			...(second && { guides: withStages(second, own.length) }),
		},
		count,
		retryLimit,
		files: fileStages,
	};
});
// Only a manual Retry may repeat a Queue whose response was lost. Keep the serialized
// body (including both tokens), route and refusal context independent of later edits.
type Submission = {
	body: string;
	files?: { cleaned: boolean; alternatives: boolean; sources?: SlotSources };
	dispatch: boolean;
	target?: ClaimTarget;
};
let submitted = $state.raw<Submission | null>(null);
let authorized = $state.raw<{ request: QueueInput; terms: ReviewTerms; editor?: Editor } | null>(
	null,
);
let acceptUploadCost = $state(false);
const dispatch = $derived(count !== 1 || retryLimit !== 0);
const composer = studioComposer(
	() => selectedProvider,
	(purpose) => {
		const options: Record<string, unknown> = { ...draft.options };
		const chosen = purpose === "review" && ratioSource === "chosen";
		// Matching is part of preparation. A manual selection is always a draft edit.
		if (purpose === "review" && !chosen && localCopies.at(1)) {
			const wire = catalogRow ? shapeField(catalogRow as ImageQueueRow)?.wire : "toapisRatio";
			if (wire) delete options[wire];
		}
		return [
			modelId,
			held,
			connected,
			count,
			retryLimit,
			chosen,
			{ ...draft, options },
			referenceLabels,
		];
	},
	untrack(() => localCopies),
	clearTerms,
	finishWaiting,
	() => !dispatch && !authorized && !pending,
);

beforeNavigate(({ shallow, willUnload }) => {
	if (!shallow && !willUnload) composer.cancel();
});
function clearTerms() {
	authorized = null;
	acceptUploadCost = false;
	acceptedToken = null;
	acknowledgedToken = null;
}
let acceptedToken = $state<string | null>(null);
// The closed-absent acknowledgement (D4), ticked for one Review token, as consent is.
let acknowledgedToken = $state<string | null>(null);
let feedback = $state.raw<{ request: QueueInput; message: string } | null>(null);
// The answer to a Retry. It concerns the earlier request, never this form's Review.
let retryMessage = $state<string | null>(null);
let tabValue = $state("review");
let mounted = true;
onDestroy(() => {
	mounted = false;
});
const terms = $derived(
	authorized &&
		(authorized.request === request ||
			(authorized.terms.provisional &&
				authorized.editor?.revision === composer.revision &&
				request))
		? authorized.terms
		: null,
);
const reviewOnly = $derived(!!terms?.provisional && !!terms.unresolved.length);
// A derived row quotes only from a feed the server paired with its price basis.
const offlineQuote = $derived(
	review &&
		(catalogRow
			? // A derived row's composer hands Review its derived draft.
				// Image Review receives only image rows.
				derivedOfflineQuote(
					feeds,
					catalogRow as ImageQueueRow,
					draft as DerivedDraft,
					browserNow ?? nowMs,
				)
			: estimateDecodedImageReviewPrice(feeds, review.pricing, batch, browserNow ?? nowMs)),
);
const expiry = $derived.by(() => {
	const quoted = reviewPriceExpiry(terms?.quote ?? offlineQuote ?? undefined);
	const price = terms?.provisional ? Math.min(terms.deadline, quoted ?? Infinity) : quoted;
	return terms?.files?.length
		? Math.min(...terms.files.map(({ stage }) => stage.deadline), price ?? Infinity)
		: price;
});
const expired = $derived(expiry !== undefined && (browserNow ?? nowMs) >= expiry);
const current = $derived(!expired ? terms : null);
const quote = $derived(current?.quote ?? offlineQuote);
// A maximum Poyo.ai reserves states how it settles (G7c).
const reserve = $derived(reviewReserve(quote, catalogRow?.price));
// Once authorised, Review shows what the server bound, which is what Queue claims.
const wording = $derived(bound && (current?.wording ?? bound));
const disclosure = $derived.by(() => {
	if (wording) {
		// A derived edit shows its signed upload instructions for files and link requirements for URLs.
		// A series without references sends no link, so it shows neither.
		const edit = current?.editDisclosure ?? (isEdit ? wording.edit?.disclosure : undefined) ?? [];
		const lines = [...wording.d4, ...edit];
		return lines.length ? lines : undefined;
	}
	return modelId === zImageModel.id
		? (current?.disclosure ?? zImageDisclosure(operation))
		: current?.editDisclosure;
});
// A ToAPIs Review's access line, shown once; any blocker keeps Queue disabled.
const access = $derived(reviewAccess(current));
const missing = $derived({
	acknowledgement: !!current?.requiresAcknowledgement && acknowledgedToken !== current.token,
	cost: !!current?.requiresConsent && acceptedToken !== current.token,
});
const canQueue = $derived(
	current &&
		!access.blocked &&
		(reviewOnly ||
			(!missing.acknowledgement &&
				!missing.cost &&
				(!current.batch?.terms.requiresUploadConsent || acceptUploadCost))),
);
/** The acknowledgement text the Review bound: its D4 wording's first line. */
const acknowledgement = $derived(current?.requiresAcknowledgement ? wording?.d4[0] : undefined);
let checking = $state(false);
let checkMessage = $state<string | null>(null);
// Check again records a new snapshot, which the Review's terms bind, so Review runs again.
async function checkAgain() {
	if (checking || pending) return;
	cancelPrefill();
	checking = true;
	checkMessage = null;
	try {
		const response = await post("/providers/inventory", { scope: "image" });
		const answer: { outcome?: string; message?: string } | null = await response
			.json()
			.catch(() => null);
		// A Review closed during the check sends nothing more.
		if (!mounted) return;
		if (answer?.outcome === "recorded" || answer?.outcome === "superseded") {
			checking = false;
			await inspect();
			return;
		}
		checkMessage = answer?.message ?? "The model check is unavailable. Try again.";
	} catch {
		checkMessage = "The model check is unavailable. Try again.";
	} finally {
		checking = false;
	}
}
const fileWord = $derived(localCopies.cleaned === false ? "file" : "cleaned copy");
const uploadSlots = $derived(current?.batch?.terms.slots ?? composer.preview?.slots);
const uploadCount = $derived(
	uploadSlots?.filter((slot) => slot.transfer !== "share").length ??
		(request?.files ? firstUploads(localFiles ?? []).length : 0),
);
const uploadLabel = $derived(uploadCount === 1 ? "upload" : "uploads");
const costAcceptance = $derived.by(() => {
	if (!current) return "";
	if (count > 1 || retryLimit > 0)
		return "I accept unknown costs for this batch, including authorized retries and any applicable fallback.";
	if (
		catalogRow &&
		fileCount &&
		selectedProvider === "toapis" &&
		current.quote.status !== "unknown"
	)
		return "I accept the edit estimate. The total cost is unknown.";
	if (catalogRow || selectedProvider !== "toapis")
		return "I accept the unknown cost of this request.";
	return current.quote.status === "known"
		? "I accept the unknown cost if ToAPIs uses a fallback."
		: "I accept the unknown cost on the standard route or a fallback.";
});
// The redacted preview body, with each file position naming its hosted upload instead.
const outgoingBody = $derived(
	hostedPreview(
		review?.outgoing.body,
		request?.files && localFiles ? new Set(localFiles.map(({ position }) => position)) : null,
		sources,
	),
);

$effect(() => {
	if (authorized && !terms) clearTerms();
	if (feedback && feedback.request !== request) feedback = null;
});

function post(path: string, body: object | string) {
	return fetch(path, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}

// A file Review or Queue found copies stale. Listed positions are prepared again, and
// their copies' own status describes the preparation; with none listed only the terms
// changed, so every staged copy stays and a fresh Review is needed.
function renewFiles(input: QueueInput, positions: readonly number[]) {
	clearTerms();
	if (positions.length) localCopies.renew(positions);
	else
		feedback = {
			request: input,
			message: "The terms changed. Review again before queuing.",
		};
}

function applyTerms(input: QueueInput, terms: ReviewTerms, editor?: Editor) {
	if (
		editor &&
		(!terms.batch ||
			terms.batch.terms.revision !== editor.revision ||
			editor.revision !== composer.revision)
	)
		return false;
	// A derived Review must carry what it bound, including an open-absent row's disclosure.
	if (catalogRow) {
		const lines = terms.wording?.d4;
		const shown = [terms.wording?.samePath, terms.wording?.access, terms.wording?.gallery];
		// An edit must also carry its edit disclosure, order and reference-limit sentences, and a
		// file edit its upload disclosure.
		const edit = terms.wording?.edit;
		const filled = (list: unknown) =>
			Array.isArray(list) &&
			list.length > 0 &&
			list.every((line) => typeof line === "string" && line.trim());
		const editBound =
			!catalogRow.references ||
			(!!edit &&
				filled(edit.disclosure) &&
				[edit.order, edit.limit].every((text) => typeof text === "string" && text.trim()) &&
				(!bound?.edit?.fileLimits || filled(edit.fileLimits)) &&
				// A second-role edit also carries its guides' order caveat.
				(!catalogRow.guides || (typeof edit.guides === "string" && !!edit.guides.trim())) &&
				(!input.files || filled(terms.editDisclosure)));
		if (
			!Array.isArray(lines) ||
			!lines.every((line) => typeof line === "string" && line.trim()) ||
			!shown.every((text) => typeof text === "string" && text.trim()) ||
			(catalogRow.d4.d4 !== "declared" && lines.length === 0) ||
			!editBound
		) {
			authorized = null;
			feedback = {
				request: input,
				message: "Provider disclosure is unavailable. Review again before queuing.",
			};
			return false;
		}
		authorized = { request: input, terms, editor };
		return true;
	}
	const zImage = input.operationKey.model === zImageModel.id;
	const disclosure = zImage ? terms.disclosure : terms.editDisclosure;
	if (
		(zImage || input.draft.operation === "edit") &&
		(!Array.isArray(disclosure) ||
			disclosure.length === 0 ||
			!disclosure.every((line) => typeof line === "string" && line.trim()))
	) {
		authorized = null;
		feedback = {
			request: input,
			message: "Provider disclosure is unavailable. Review again before queuing.",
		};
		return false;
	}
	authorized = { request: input, terms, editor };
	return true;
}

async function focusReview(trigger: "inspect" | "queue") {
	if (
		document.activeElement?.id === `${headingId}-${trigger}` ||
		document.activeElement === document.body
	) {
		await tick();
		document.getElementById(headingId)?.focus();
	}
}

// The JSON a Review or Queue POST carries: the request without its local bookkeeping.
const wire = ({ files: _files, ...input }: QueueInput) => input;

async function inspect() {
	const input = request;
	if (!input || pending || held) return false;
	cancelPrefill();
	pending = "review";
	clearTerms();
	feedback = null;
	retryMessage = null;
	checkMessage = null;
	tabValue = "review";
	const editor = dispatch
		? undefined
		: composer.review(localCopies.files.map(({ copy }) => copy.attachment));
	const slots = reviewSlots(localFiles ?? []);
	const provisional = !!input.files && input.files.length < fileCount;
	const valid = () =>
		mounted &&
		!!request &&
		(!editor || editor.revision === composer.revision) &&
		(input === request || provisional);
	try {
		const response = await post(input.files ? "/image/file-review" : "/image/review", {
			...wire(input),
			acceptUnknown: false,
			...(editor && { batch: editor }),
			...(provisional && { ratioChosen: ratioSource === "chosen" }),
		});
		const result = await response.json().catch(() => null);
		if (!valid()) return false;
		if (input.files && response.status === 409) {
			if (result?.error === "cooldown")
				feedback = {
					request: request ?? input,
					message: cooldownMessage(result.until, "Review again"),
				};
			else renewFiles(request ?? input, answerPositions(result));
			return false;
		}
		if (!response.ok) {
			const message =
				response.status === 503
					? fileUnavailableMessage(result?.error, "Review")
					: input.files
						? fileAnswerMessage(response.status, result, {
								fileWord,
								alternatives: !catalogRow,
								sources,
							})
						: null;
			if (!message) throw new Error();
			feedback = { request: request ?? input, message };
			return false;
		}
		const answer: ReviewTerms = result;
		if (!matchesReview(answer, editor, slots)) throw new Error();
		const serverNow = Date.parse(response.headers.get("date") ?? "") || Date.now();
		for (const { position, stage } of answer.files ?? []) {
			const copy = localCopies.at(position);
			if (!copy?.stage || copy.stage.handle !== stage.handle) throw new Error();
			copy.extend(stage.deadline, serverNow);
		}
		if (!applyTerms(input, answer, editor)) return false;
		await focusReview("inspect");
		return (
			valid() &&
			!answer.provisional &&
			!reviewAccess(answer).blocked &&
			current?.token === answer.token
		);
	} catch {
		if (valid())
			feedback = {
				request: request ?? input,
				message: "Review is unavailable. Check the provider connection and try again.",
			};
		return false;
	} finally {
		pending = null;
	}
}

async function finishWaiting() {
	await tick();
	const accepted = await composer.finish(inspect);
	if (accepted && mounted && current && !current.provisional && request && !pending)
		await send(request, current, accepted);
}

async function changed(input: QueueInput, categories?: unknown) {
	if (!mounted || input !== request) return;
	pending = null;
	await inspect();
	if (mounted && request && current) feedback = { request, message: changedTerms(categories) };
}

function claimed(jobId: string, target?: ClaimTarget) {
	composer.claimed(jobId, target);
	submitted = null;
	clearTerms();
	activityPoller().nudge();
}

async function submit(sent: Submission, input: QueueInput | null) {
	pending = "queue";
	feedback = null;
	retryMessage = null;
	const tell = (message: string) => {
		if (input) feedback = { request: input, message };
		else retryMessage = message;
	};
	const refused = () => {
		if (!input) submitted = null;
		tell("The earlier request was not queued. Nothing was sent for it.");
	};
	try {
		const { files } = sent;
		const response = await post(files ? "/image/file-queue" : "/image/queue", sent.body);
		const result = await response.json().catch(() => null);
		if (response.ok) {
			const jobId = result?.jobId;
			if (typeof jobId !== "string" || !jobId) throw new Error();
			if (!sent.dispatch) return claimed(jobId, sent.target);
			activityPoller().nudge();
			submitted = null;
			clearTerms();
			if (mounted) void goto(`/jobs#job-${encodeURIComponent(jobId)}`);
			return;
		}
		if (response.status === 503) {
			const message = fileUnavailableMessage(result?.error, input ? "Queue" : "Retry");
			if (!message) throw new Error();
			return tell(message);
		}
		if (response.status === 429 || (response.status === 409 && result?.error === "cooldown")) {
			if (input && !current) return;
			return tell(
				cooldownMessage(
					result?.until,
					input ? (files ? "Queue again" : "Click Queue again") : "Retry",
				),
			);
		}
		if (files && (response.status === 413 || response.status === 400)) {
			const message = fileAnswerMessage(response.status, result, {
				fileWord: files.cleaned ? "cleaned copy" : "file",
				alternatives: files.alternatives,
				sources: files.sources,
			});
			if (message) {
				if (!input) submitted = null;
				return tell(message);
			}
		}
		if (
			!(
				[400, 409].includes(response.status) &&
				["changed", "stale", "invalid"].includes(result?.error)
			)
		)
			throw new Error();
		if (!input) return refused();
		if (!mounted || input !== request) return;
		if (result.error === "changed" && !result.review)
			return await changed(input, result.categories);
		if (files && result.error === "stale") return renewFiles(input, answerPositions(result));
		const editor = authorized?.editor;
		clearTerms();
		if (result.review && matchesReview(result.review, editor, reviewSlots(localFiles ?? []))) {
			if (applyTerms(input, result.review, editor)) tell(changedTerms(result.categories));
		} else
			tell(
				files
					? `Review the ${fileCount === 1 ? "file" : "files"} again before queuing.`
					: "Review is unavailable for these terms. Check the provider connection and review again.",
			);
		tabValue = "review";
		await focusReview("queue");
	} catch {
		submitted = sent;
		if (input) clearTerms();
		tell("Queue confirmation is unavailable. Check Jobs, or Retry to send the same request again.");
	} finally {
		pending = null;
	}
}

function retrySubmitted() {
	if (!submitted || pending || composer.waiting) return;
	cancelPrefill();
	void submit(submitted, null);
}

async function queue() {
	const input = request;
	if (!input || !current || !canQueue || pending || composer.waiting || tabValue !== "review")
		return;
	cancelPrefill();
	const flags: Accepted = {
		acceptUnknown: acceptedToken === current.token,
		acceptUploadCost,
		...(current.requiresAcknowledgement && { acknowledgeD4: true }),
	};
	if (current.provisional) {
		composer.wait(current, reviewOnly ? null : flags, modelId);
		return;
	}
	await send(input, current, flags);
}

async function send(input: QueueInput, reviewed: ReviewTerms, accepted: Accepted) {
	const editor = authorized?.editor;
	if (!dispatch && (!editor || !reviewed.batch || editor.revision !== composer.revision)) return;
	const approval =
		editor && reviewed.batch
			? queueEnvelope(editor, reviewed.batch.terms, accepted)
			: { acceptUnknown: accepted.acceptUnknown };
	let draft = input.draft;
	if (input.files) {
		const stages = new Map(reviewed.files?.map(({ position, stage }) => [position, stage]));
		const renew = (list: FileReference[], offset = 0) =>
			list.map((reference, index) => {
				const stage = stages.get(offset + index + 1);
				return stage ? { kind: "file" as const, stage } : reference;
			});
		const edit = draft as FileDraft;
		draft = {
			...edit,
			references: renew(edit.references),
			...(edit.guides && { guides: renew(edit.guides, edit.references.length) }),
		};
	}
	await submit(
		{
			body: JSON.stringify({ ...wire(input), draft, token: reviewed.token, ...approval }),
			dispatch,
			target: reviewed.batch && composer.target(reviewed.batch),
			files: input.files && {
				cleaned: input.files.some(({ stage }) => stage.transform !== "original"),
				alternatives: !catalogRow,
				sources,
			},
		},
		input,
	);
}

$effect(() => {
	const reviewed = terms;
	const input = request;
	const expiresAt = expiry;
	const watch = watchReviewExpiry(expiresAt, (time) => {
		browserNow = time;
		if (reviewed && input && expiresAt !== undefined && time >= expiresAt) {
			composer.cancel("Review expired. Review the request again before queuing.");
			clearTerms();
			feedback = {
				request: input,
				message: reviewed.files?.length
					? "File Review expired. Review the request again before queuing."
					: "The reviewed rates expired. Review the request again before queuing.",
			};
		}
	});
	window.addEventListener("focus", watch.refresh);
	document.addEventListener("visibilitychange", watch.refresh);
	return () => {
		watch.stop();
		window.removeEventListener("focus", watch.refresh);
		document.removeEventListener("visibilitychange", watch.refresh);
	};
});
</script>

{#snippet inventoryStatus()}
	{#if access.line}
		<span id={`${headingId}-access`}>{access.line}</span>
		<button
			type="button"
			class={styles.inlineAction}
			disabled={checking || !!pending || composer.waiting}
			aria-label={checking ? "Checking: ToAPIs model access" : "Check again: ToAPIs model access"}
			aria-describedby={`${headingId}-access`}
			onclick={checkAgain}
		>
			{checking ? "Checking…" : "Check again"}
		</button>
		{#if checkMessage}
			<span class={styles.warning} role="alert">{checkMessage}</span>
		{/if}
	{:else}
		Review the request to check this key's access to the model.
	{/if}
{/snippet}

{#snippet rateDates(sourceDate: string, expiresAt: string)}
	<p class={styles.note}>
		{selectedProvider === "toapis" ? "Feed collected" : "Rates dated"}
		<time datetime={sourceDate}>{sourceDate.slice(0, 10)}</time>
		· Expires
		<time datetime={expiresAt}
			>{current
				? `${new Date(expiresAt).toISOString().slice(0, 19).replace("T", " ")} UTC`
				: expiresAt.slice(0, 10)}</time
		>
	</p>
{/snippet}

<section class={styles.panel} aria-labelledby={headingId}>
	<h2 class={styles.heading} id={headingId} tabindex="-1">Review request</h2>
	<div class={styles.tabList} role="tablist" aria-labelledby={headingId}>
		{#each tabs as tab, index (tab.value)}
			<button
				type="button"
				class={styles.tab}
				role="tab"
				id={tabId(tab.value)}
				aria-controls={panelId(tab.value)}
				aria-selected={tabValue === tab.value}
				data-selected={tabValue === tab.value ? "" : undefined}
				tabindex={tabValue === tab.value ? 0 : -1}
				onclick={() => (tabValue = tab.value)}
				onkeydown={(event) => moveTab(event, index)}
			>
				{tab.label}
			</button>
		{/each}
	</div>
	<div
		role="tabpanel"
		tabindex={tabValue === "review" ? 0 : -1}
		id={panelId("review")}
		aria-labelledby={tabId("review")}
		class={styles.tabContent}
		hidden={tabValue !== "review"}
	>
		<dl class={styles.facts}>
			<div class={styles.fact}>
				<dt class={styles.term}>API provider</dt>
				<dd class={styles.detail}>{providerName ?? "None connected"}</dd>
			</div>
			{#if wording}
				<!-- Shown offline: what Siluet checked, and the path this model shares. -->
				<div class={styles.fact}>
					<dt class={styles.term}>Route evidence</dt>
					<dd class={styles.detail} data-studio-route-evidence>
						<p>{wording.access}</p>
						{#each wording.d4Notes ?? [] as note (note)}
							<p>{note}</p>
						{/each}
						{#if connected && selectedProvider === "toapis"}
							{@render inventoryStatus()}
						{/if}
						{#if filtering?.declaredField}
							<p>The model contract declares <code>{filtering.declaredField}: false</code>.</p>
						{/if}
						{#if refusedAt}
							<p data-studio-refusal>{refusalNote(refusedAt)}</p>
						{/if}
					</dd>
				</div>
				<div class={styles.fact}>
					<dt class={styles.term}>Contract</dt>
					<dd class={styles.detail} data-studio-contract>{wording.samePath}</dd>
				</div>
			{:else if entry && connected}
				<div class={styles.fact}>
					<dt class={styles.term}>Route evidence</dt>
					<dd class={styles.detail}>
						{#if entry.key.provider === "poyo"}
							The balance check accepted this key. Access to this model is unconfirmed.
						{:else}
							{@render inventoryStatus()}
						{/if}
						{#if filtering?.declaredField}
							The model contract declares <code>{filtering.declaredField}: false</code>.
						{/if}
						{#if refusedAt}
							<p data-studio-refusal>{refusalNote(refusedAt)}</p>
						{/if}
					</dd>
				</div>
			{/if}
			<div class={styles.fact}>
				<dt class={styles.term}>Operation</dt>
				<dd class={styles.detail}>
					{positioned
						? "Decompose image"
						: seriesKey?.operation === "sequential-image-set"
							? "Image series"
							: isEdit
								? "Reference-guided image edit"
								: "Text to image"}
				</dd>
			</div>
			<div class={styles.fact}>
				<dt class={styles.term}>{isEdit ? "Reference images" : "Media on submission"}</dt>
				<dd class={styles.detail}>
					{#if review?.sources.length}
						<!-- biome-ignore lint/a11y/noRedundantRoles: Safari needs an explicit role when list markers are hidden. -->
						<ol class={styles.mediaList} role="list">
							{#each review.sources as source, index}
								<li>
									{#if sources}
										{capitalised(slotLabel(index + 1, sources, "reference image"))}
										({referenceLabels[index]}) ·
									{:else if modelId !== zImageModel.id}
										{index + 1}. Reference {referenceLabels[index]} ·
									{/if}
									{source.label}{source.kind === "url" ? " (URL reference)" : " (local file)"}
								</li>
							{/each}
						</ol>
					{:else if isEdit}
						Complete the request to review the media.
					{:else}
						None
					{/if}
					{#if isEdit && wording?.edit}
						<p class={styles.note} data-studio-reference-order>{wording.edit.order}</p>
						<p class={styles.note} data-studio-reference-limit>{wording.edit.limit}</p>
						{#if wording.edit.guides}
							<p class={styles.note} data-studio-guides-order>{wording.edit.guides}</p>
						{/if}
						{#each wording.edit.fileLimits ?? [] as line (line)}
							<p class={styles.note} data-studio-reference-file-limit>{line}</p>
						{/each}
					{/if}
					{#if isEdit && selectedProvider && "aspectRatio" in draft.options}
						<ImageReferenceGuidance
							provider={selectedProvider}
							autoFraming={references.length > 1 && draft.options.aspectRatio === "auto"}
						/>
					{/if}
				</dd>
			</div>
			{#if positioned}
				<div class={styles.fact}>
					<dt class={styles.term}>Separation</dt>
					<dd class={styles.detail}>{draft.prompt.trim() || "Automatic"}</dd>
				</div>
				<div class={styles.fact}>
					<dt class={styles.term}>Output</dt>
					<dd class={styles.detail}>
						{"resolution" in draft.options ? String(draft.options.resolution) : ""} · Text
						recognition
						{"text_recognition" in draft.options && draft.options.text_recognition === true
							? "on"
							: "off"}
					</dd>
				</div>
			{:else if wording?.promptNote}
				<div class={styles.fact}>
					<dt class={styles.term}>Prompt limit</dt>
					<dd class={styles.detail}>{wording.promptNote}</dd>
				</div>
			{/if}
			{#if review?.framing}
				<div class={styles.fact}>
					<dt class={styles.term}>Framing</dt>
					<dd class={styles.detail}>{review.framing}</dd>
				</div>
			{/if}
			<div class={styles.fact}>
				<dt class={styles.term}>Expected type</dt>
				<dd class={styles.detail} data-studio-expected-type>
					{#if pngSeries && wording}
						<p data-studio-gallery>{wording.gallery}</p>
					{:else}
						{#if review?.expected}
							<p>{review.expected.name}, requested as <code>{review.expected.format}</code></p>
						{:else if review?.stated}
							<p>{review.stated.name}, as the provider documents for this model.</p>
						{:else if review}
							<p>The provider's choice. This model has no output format option.</p>
						{:else}
							<p>Complete the request to see the expected type.</p>
						{/if}
						{#if !positioned}
							<p class={styles.note}>
								Save records the type Gallery verifies: PNG, JPEG or still WebP. Any other type
								stays in Jobs.
							</p>
						{/if}
					{/if}
					{#if wording}
						{#each wording.defaults ?? [] as line (line)}
							<p class={styles.note} data-studio-default>{line}</p>
						{/each}
						{#each wording.images ?? [] as line (line)}
							<p class={styles.note} data-studio-images>{line}</p>
						{/each}
						{#if !pngSeries}
							<p class={styles.note} data-studio-gallery>{wording.gallery}</p>
						{/if}
					{/if}
				</dd>
			</div>
			<div class={styles.fact}>
				<dt class={styles.term}>Price</dt>
				<dd class={styles.detail} data-studio-price aria-live="polite">
					{#each wording?.priceNotes ?? [] as note (note)}
						<p class={styles.note}>{note}</p>
					{/each}
					{#if wording?.tier}
						<p data-studio-billed-tier>{wording.tier}</p>
					{/if}
					{#if uploadCount && selectedProvider === "toapis"}
						<p>
							{uploadCount === 1 ? "Upload cost" : "Upload costs"} unknown.
							{#if quote && quote.status !== "unknown"}
								The estimate below covers the edit.
							{/if}
						</p>
					{/if}
					{#if !catalogRow && selectedProvider === "toapis"}
						<span class={styles.note}>Standard-route pricing</span>
					{/if}
					{#if quote && quote.status !== "unknown" && "images" in quote && quote.images}
						<p data-studio-images-price>
							{quotedImagesLine(quote.images, providerName ?? "Poyo.ai")}
						</p>
					{/if}
					{#if quote?.status === "known"}
						<p>Estimated {quote.perRequest} {providerName} credits per request</p>
						{#if pngSeries && "images" in quote}
							<p>
								Estimated ${(Number(quote.perRequest) / klingCreditsPerUsd).toFixed(2)} USD for
								{quote.images?.count === 2 ? "both" : `all ${quote.images?.count}`} panels.
							</p>
							<!-- The series' rate covers one tier only, so this note goes with a known quote. -->
							<p class={styles.note}>
								The estimate assumes
								{quote.images?.count === 2
									? "both panels are"
									: `all ${quote.images?.count} panels are`}
								delivered.
							</p>
						{/if}
						{#if quote.unit === "toapis_credit"}
							<p>
								{catalogRow ? "Estimated" : "Standard-route estimate"} ${quote.usd.perRequest}
								USD.
							</p>
							{#if quote.referenceImages}
								<p>{reviewReferenceCharge(quote.referenceImages)}</p>
							{/if}
						{/if}
						{#if !current || count > 1 || retryLimit > 0}
							<p>Estimated {quote.batch} {providerName} credits for the initial batch</p>
						{/if}
						{#if count > 1 || retryLimit > 0}
							<p>
								Estimated {sumAmounts([quote.perRequest], maxAttempts)} {providerName} credits if
								all {maxAttempts} submissions are charged at this rate.
							</p>
						{/if}
						{@render rateDates(quote.sourceDate, quote.expiresAt)}
					{:else if quote?.status === "maximum"}
						<!-- A maximum is quoted in Poyo.ai credits only. -->
						<p>{quotedCredits(quote, "Poyo.ai")} per request</p>
						{#if reserve}
							<p class={styles.note} data-studio-reserve>{reserve}</p>
						{/if}
						{@render rateDates(quote.sourceDate, quote.expiresAt)}
					{:else if quote?.status === "unknown"}
						<p>Unknown. {reviewPriceReason(quote)}</p>
						{#if quote.advertisedUnitRate}
							{@const rate = quote.advertisedUnitRate}
							<p>About {rate.approximateCredits} {providerName} credits per million total tokens</p>
							{@render rateDates(rate.sourceDate, rate.expiresAt)}
						{/if}
					{:else}
						<p>Unknown. Complete the request to see an estimate.</p>
					{/if}
				</dd>
			</div>
		</dl>
		{#if modelId !== zImageModel.id && (count > 1 || retryLimit > 0)}
			<p class={styles.note}>
				{count} requests · {retryLimit} extra attempts per request · up to
				{maxAttempts} potentially charged submissions. Queue authorizes these retries. Each attempt
				sends the same prompt, options{isEdit ? " and full ordered reference URLs" : ""}
				and can incur a new charge. Dispatch can continue for two minutes if you leave this page.
			</p>
			<p class={styles.note}>
				{selectedProvider === "toapis"
					? "Maximum spend including fallback is unknown."
					: "The provider does not enforce the estimated spend as a cap."}
			</p>
		{/if}
		{#each localFiles ?? [] as { position, key, copy } (key)}
			<LocalCopyDetails
				{copy}
				headingId={`${headingId}-file-${key}`}
				status={localCopies.statusAt(position) ?? ""}
				label={fileCount === 1 ? null : nameOf(position)}
			/>
		{/each}
		{#if current?.files?.length && !current.provisional}
			{@const deadline = Math.min(...current.files.map(({ stage }) => stage.deadline))}
			<p class={styles.note}>
				Review valid until
				<time datetime={new Date(deadline).toISOString()}
					>{new Date(deadline).toISOString().slice(11, 19)} UTC</time
				>.
			</p>
		{/if}
		{#if disclosure}
			<h3 class={styles.disclosureHeading} id={`${headingId}-disclosure`}>Provider disclosure</h3>
			<ul class={styles.disclosure} aria-labelledby={`${headingId}-disclosure`}>
				{#each disclosure as line, index (index)}
					<li>{line}</li>
				{/each}
			</ul>
		{/if}
	</div>

	<div
		role="tabpanel"
		tabindex={tabValue === "batch" ? 0 : -1}
		id={panelId("batch")}
		aria-labelledby={tabId("batch")}
		class={styles.tabContent}
		hidden={tabValue !== "batch"}
	>
		<div class={styles.batch}>
			<label class={styles.batchLabel}>
				Batch count
				<select
					class={styles.batchSelect}
					bind:value={() => count, (value) => (batchCount = value)}
					disabled={!!catalogRow}
				>
					{#each reviewBatchCounts as requests (requests)}
						<option value={requests}>{requests} {requests === 1 ? "request" : "requests"}</option>
					{/each}
				</select>
			</label>
			<label class={styles.batchLabel}>
				Additional attempts per request
				<select
					class={styles.batchSelect}
					bind:value={() => retryLimit, (value) => (batchRetries = value)}
					disabled={!!catalogRow}
				>
					{#each reviewRetryLimits as retries (retries)}
						<option value={retries}>{retries}</option>
					{/each}
				</select>
			</label>
		</div>
		<p class={styles.note}>
			{catalogRow
				? "This model queues one request with zero additional attempts."
				: modelId === zImageModel.id
					? "Z-Image batches are available for offline estimates. Queue supports one request with zero retries."
					: "Each request runs independently. Initial batch estimates exclude retries."}
		</p>
	</div>

	<div
		role="tabpanel"
		tabindex={tabValue === "outgoing" ? 0 : -1}
		id={panelId("outgoing")}
		aria-labelledby={tabId("outgoing")}
		class={styles.tabContent}
		hidden={tabValue !== "outgoing"}
	>
		{#if review}
			<div class={styles.wire}>
				{#if request?.files && selectedProvider && selectedProvider in fileUploadRoutes}
					{@const provider = selectedProvider as keyof typeof fileUploadRoutes}
					{#each request.files as { position, stage } (position)}
						{#if uploadSlots?.some(
							(slot) => slot.position === position && slot.transfer === "share",
						)}
							<p>{nameOf(position)} · Reusing a hosted upload.</p>
						{:else}
							<p>
								{fileCount === 1
									? "Upload"
									: `Upload ${position === request.files[0].position ? "first" : "then"} · ${nameOf(position)}`}
							</p>
							<p><code>POST {fileUploadRoutes[provider]}</code></p>
							<p><code>Authorization: Bearer [API key hidden]</code></p>
							<p>
								Multipart file · {neutralFilename(stage.mime)} · {stage.mime} ·
								{stage.size.toLocaleString("en-US")} bytes (limit
								{referenceFileByteLimit(provider, catalogRow?.references).toLocaleString("en-US")})
							</p>
						{/if}
					{/each}
					<p>Edit</p>
				{/if}
				<p><code>{review.outgoing.method} {review.outgoing.url}</code></p>
				<p><code>Authorization: Bearer [API key hidden]</code></p>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users must be able to scroll the JSON.) -->
				<!-- biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard access to the scrollable JSON. -->
				<section class={styles.jsonScroller} tabindex="0" aria-label="JSON request body">
					<pre class={styles.json}><code>{JSON.stringify(outgoingBody, null, 2)}</code></pre>
				</section>
			</div>
		{:else}
			<p class={styles.note}>
				{selectedProvider
					? "Complete the request to preview its JSON."
					: "Connect an API provider to preview this request."}
			</p>
		{/if}
	</div>

	{#if !catalogRow && selectedProvider === "toapis"}
		<p class={styles.note}>
			ToAPIs may use a fallback for eligible accounts and regions. Fallback pricing is unknown.
		</p>
		<p class={styles.note}>{seedreamEligibilityNote}</p>
	{/if}
	{#if !dispatch && (tabValue === "review" || (!current && !unavailable))}
		<BatchPlan
			{composer}
			review={current}
			bind:accepted={acceptUploadCost}
			disabled={!!pending}
			files={localFiles ?? []}
		/>
	{/if}
	{#if !composer.waiting && !reviewOnly}
		{#if acknowledgement && current && tabValue === "review"}
			<label class={styles.consent} for={`${headingId}-acknowledgement`}>
				<input
					id={`${headingId}-acknowledgement`}
					type="checkbox"
					checked={acknowledgedToken === current.token}
					onchange={(event) =>
						(acknowledgedToken = event.currentTarget.checked ? (current?.token ?? null) : null)}
				>
				{acknowledgement}
			</label>
		{/if}
		{#if current?.requiresConsent && tabValue === "review"}
			<label class={styles.consent} for={`${headingId}-consent`}>
				<input
					id={`${headingId}-consent`}
					type="checkbox"
					checked={acceptedToken === current.token}
					onchange={(event) =>
						(acceptedToken = event.currentTarget.checked ? (current?.token ?? null) : null)}
				>
				{costAcceptance}
			</label>
		{/if}
	{/if}
	<div class={styles.actions}>
		{#if !unavailable && !current && !composer.waiting}
			<button
				type="button"
				id={`${headingId}-inspect`}
				class={styles.queue}
				disabled={!request || !!pending}
				onclick={inspect}
			>
				{pending === "review" ? "Reviewing…" : "Review request"}
			</button>
		{/if}
		<!-- More local files than one request uploads offer no Queue at all (S:59). -->
		{#if !tooManyLocalFiles && !composer.waiting}
			<button
				class={styles.queue}
				type="button"
				id={`${headingId}-queue`}
				disabled={!canQueue || !!pending || tabValue !== "review"}
				onclick={queue}
				aria-describedby={`${headingId}-exposure ${headingId}-availability`}
			>
				{pending === "queue"
					? "Queuing…"
					: current?.provisional
						? reviewOnly
							? "Review when ready"
							: "Queue when ready"
						: `Queue ${count} ${count === 1 ? "request" : "requests"}`}
			</button>
		{/if}
		{#if submitted || retryMessage}
			{#if submitted}
				<button
					type="button"
					class={styles.queue}
					disabled={!!pending || composer.waiting}
					onclick={retrySubmitted}
					aria-describedby={`${headingId}-retry`}
				>
					Retry
				</button>
				<p id={`${headingId}-retry`} class={styles.exposure}>
					Retry sends the same Queue request. If it was already accepted, Retry returns the original
					job.
				</p>
			{/if}
			<p class={styles.exposure} aria-live="polite">{retryMessage ?? ""}</p>
		{/if}
		<p id={`${headingId}-exposure`} class={styles.exposure} aria-live="polite">
			{#if uploadCount}
				{#if selectedProvider === "toapis"}
					Up to {uploadCount + 1} potentially billable requests: {uploadCount}
					{uploadLabel} and one edit.
				{:else}
					{uploadCount} {uploadLabel}, then one potentially billable edit.
				{/if}
			{:else}
				Up to {maxAttempts} potentially billable {maxAttempts === 1 ? "submission" : "submissions"}.
			{/if}
		</p>
	</div>
	<p id={`${headingId}-availability`} class={styles.note} role="status">
		{#if feedback && feedback.request === request}
			{feedback.message}
		{:else if unavailable}
			{unavailable}
		{:else if current && tabValue !== "review"}
			Open the Review tab to queue this request.
		{:else if current && access.blocked}
			{access.blockers.length
				? access.blockers.join(" ")
				: "Queue needs the model access shown under Route evidence."}
		{:else if current && !composer.waiting && !reviewOnly}
			{current.batch?.terms.requiresUploadConsent && !acceptUploadCost
				? "Accept the new upload cost to queue."
				: canQueue
					? "Ready to queue."
					: queueHint(missing)}
		{:else if !composer.waiting && !reviewOnly}
			Review the completed request to confirm its current terms.
		{/if}
	</p>
</section>
