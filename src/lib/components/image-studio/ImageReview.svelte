<script lang="ts">
import { onDestroy, tick } from "svelte";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import { isKlingSet, klingCreditsPerUsd } from "#lib/shared/gallery/kling-image-set.ts";
import { offersBriaGif } from "#lib/shared/image-studio/bria-gif.ts";
import {
	type DerivedDraft,
	referenceFileByteLimit,
	referenceFileShapeError,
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
	fileAnswerMessage,
	fileLimitMessage,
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
import { type ReleasedImageOperation, zImageModel } from "#lib/shared/media-catalog/registry.ts";
import { sumAmounts } from "#lib/shared/pricing/decimal.ts";
import type { PriceEstimate } from "#lib/shared/pricing/estimate.ts";
import type { PricingFeeds, PricingProvider } from "#lib/shared/pricing/feeds.ts";
import { goto } from "$app/navigation";
import ImageReferenceGuidance from "./ImageReferenceGuidance.svelte";
import * as styles from "./image-review-styles.ts";
import LocalCopyDetails from "./LocalCopyDetails.svelte";
import type { LocalCopies } from "./local-copy.svelte.ts";
import { derivedOfflineQuote } from "./offline-quote.ts";
import { hostedPreview } from "./outgoing-body.ts";
import { type ReviewedAccess, reviewAccess } from "./review-access.ts";

let {
	modelId,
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
	localCopies = undefined,
	catalogRow = null,
	refusedAt = null,
	pending = $bindable(null),
}: {
	modelId: string;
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
	localCopies?: LocalCopies;
	/** A Queue-eligible derived row. */
	catalogRow?: Omit<ReadQueueRow, "contract"> | null;
	/** The date Poyo.ai refused this model for this key, if it did. It never blocks Queue. */
	refusedAt?: number | null;
	/** The Review or Queue in flight. */
	pending?: "review" | "queue" | null;
} = $props();
const briaCopy = $derived(catalogRow && offersBriaGif(catalogRow.key) ? localCopies?.at(1) : null);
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
type FileReference = { kind: "url"; url: string } | { kind: "file"; stage: StageDescriptor };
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
// Set only for attached JPEG and PNG files in a Seedream edit, in reference order.
const localFiles = $derived(
	modelId !== zImageModel.id && isEdit && localCopies?.files.length ? localCopies.files : null,
);
const fileStages = $derived(
	localFiles?.every(({ copy }) => copy.stage)
		? localFiles.map(({ position, copy }) => ({
				position,
				stage: copy.stage as StageDescriptor,
			}))
		: null,
);
const fileCount = $derived(localFiles?.length ?? 0);
type ReviewTerms = ReviewedAccess & {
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
		if (fileStages) {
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
		const status = waiting && localCopies?.statusAt(waiting.position);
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
	// Each reference and guide in order: its exact URL, or its file's staged descriptor.
	const staged = new Map(fileStages.map(({ position, stage }) => [position, stage]));
	const withStages = (list: readonly { kind: string; url?: string }[], offset: number) =>
		list.map((reference, index): FileReference => {
			const stage = staged.get(offset + index + 1);
			return stage
				? { kind: "file", stage }
				: { kind: "url", url: reference.kind === "url" ? (reference.url ?? "") : "" };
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
// A file Queue whose response was lost. It may already be claimed and charged, so it
// survives edits and renewals, and Retry sends exactly this body again. `alternatives` records
// whether its provider had another one to choose, as its 413 advice says.
// It also keeps the role counts of the body it carries, which name that body's slots.
let submitted = $state.raw<{
	body: object;
	cleaned: boolean;
	alternatives: boolean;
	sources?: SlotSources;
} | null>(null);
let authorized = $state.raw<{ request: QueueInput; terms: ReviewTerms } | null>(null);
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
const terms = $derived(authorized?.request === request ? authorized.terms : null);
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
	const price = reviewPriceExpiry(terms?.quote ?? offlineQuote ?? undefined);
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
const canQueue = $derived(current && !access.blocked && !missing.acknowledgement && !missing.cost);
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
const fileWord = $derived(localCopies?.cleaned === false ? "file" : "cleaned copy");
const uploadCount = $derived(request?.files?.length ?? 0);
const uploadLabel = $derived(uploadCount === 1 ? "upload" : "uploads");
const costAcceptance = $derived.by(() => {
	if (!current) return "";
	if (current.files?.length && selectedProvider === "toapis") {
		const uploadCost = `I accept the unknown cost of the ${uploadLabel}`;
		if (catalogRow)
			return current.quote.status === "unknown" ? `${uploadCost} and edit.` : `${uploadCost}.`;
		return current.quote.status === "unknown"
			? `${uploadCost} and the unknown edit charge on the standard route or a fallback.`
			: `${uploadCost} and any unknown fallback edit charge.`;
	}
	if (count > 1 || retryLimit > 0)
		return "I accept unknown costs for this batch, including authorized retries and any applicable fallback.";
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
		request?.files ? new Set(request.files.map(({ position }) => position)) : null,
		sources,
	),
);

$effect(() => {
	if (authorized && authorized.request !== request) {
		authorized = null;
		acceptedToken = null;
		acknowledgedToken = null;
	}
	if (feedback && feedback.request !== request) feedback = null;
});

function post(path: string, body: object) {
	return fetch(path, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

// A file Review or Queue found copies stale. Listed positions are prepared again, and
// their copies' own status describes the preparation; with none listed only the terms
// changed, so every staged copy stays and a fresh Review is needed.
function renewFiles(input: QueueInput, positions: readonly number[]) {
	authorized = null;
	acceptedToken = null;
	acknowledgedToken = null;
	if (positions.length) localCopies?.renew(positions);
	else
		feedback = {
			request: input,
			message: "The terms changed. Review again before queuing.",
		};
}

function applyTerms(input: QueueInput, terms: ReviewTerms) {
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
		authorized = { request: input, terms };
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
	authorized = { request: input, terms };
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
	if (!input || pending) return;
	cancelPrefill();
	pending = "review";
	acceptedToken = null;
	acknowledgedToken = null;
	authorized = null;
	feedback = null;
	retryMessage = null;
	checkMessage = null;
	tabValue = "review";
	try {
		const response = await post(input.files ? "/image/file-review" : "/image/review", {
			...wire(input),
			acceptUnknown: false,
		});
		// A response for copies that are no longer current is dropped.
		if (!mounted || input !== request) return;
		if (input.files && response.status === 409) {
			const positions = answerPositions(await response.json().catch(() => null));
			// The request may have changed while the body arrived.
			if (mounted && input === request) renewFiles(input, positions);
			return;
		}
		if (input.files && (response.status === 413 || response.status === 400)) {
			const message = fileAnswerMessage(response.status, await response.json().catch(() => null), {
				fileWord,
				alternatives: !catalogRow,
				sources,
			});
			if (message) {
				feedback = { request: input, message };
				return;
			}
		}
		if (!response.ok) throw new Error();
		const terms: ReviewTerms = await response.json();
		if (input !== request) return;
		const serverNow = Date.parse(response.headers.get("date") ?? "") || Date.now();
		for (const { position, stage } of terms.files ?? [])
			localCopies?.at(position)?.extend(stage.deadline, serverNow);
		if (applyTerms(input, terms)) await focusReview("inspect");
	} catch {
		feedback = {
			request: input,
			message: "Review is unavailable. Check the provider connection and try again.",
		};
	} finally {
		pending = null;
	}
}

// One file Queue POST. An answer that cannot be read keeps the body for an exact Retry.
// `input` is null for that Retry: its outcome concerns the earlier request, never the
// current Review, its stages or its consent, and only a parsed `stale`, `invalid`,
// `limit` or `duplicate` clears it.
async function sendFile(
	body: object,
	cleaned: boolean,
	alternatives: boolean,
	input: QueueInput | null,
	sent?: SlotSources,
) {
	pending = "queue";
	feedback = null;
	retryMessage = null;
	const tell = (message: string) => {
		if (input) feedback = { request: input, message };
		else retryMessage = message;
	};
	const final = (message: string) => {
		if (!input) submitted = null;
		tell(message);
	};
	try {
		const response = await post("/image/file-queue", body);
		if (response.status === 503) {
			const result: { error?: unknown } | null = await response.json().catch(() => null);
			if (result?.error === "closing") {
				tell(
					input
						? "Siluet is shutting down · nothing sent. Review again after it restarts."
						: "Siluet is shutting down · this Retry sent nothing. Check Jobs after it restarts, or Retry then.",
				);
				return;
			}
			if (result?.error === "unavailable") {
				tell(
					`${input ? "Queue" : "Retry"} is unavailable. Nothing was sent. Check the provider connection and try again.`,
				);
				return;
			}
			tell(
				`Upload busy · nothing sent. ${input ? "Queue this Review" : "Retry"} again when another upload finishes.`,
			);
			return;
		}
		if (response.status === 413) {
			// The words describe the copies this body carries, which a Retry may not share with the form.
			final(
				fileLimitMessage(
					await response.json().catch(() => null),
					cleaned ? "cleaned copy" : "file",
					alternatives,
					sent,
				),
			);
			return;
		}
		if (response.status === 409) {
			const result: { error?: unknown; until?: unknown } | null = await response
				.json()
				.catch(() => null);
			if (result?.error === "cooldown") {
				// Nothing was claimed: the Review and its consent queue it after the cooldown.
				// Rounded up to the second; a time no date can hold reads as "shortly".
				const until =
					typeof result.until === "number" && Number.isFinite(result.until)
						? new Date(Math.ceil(result.until / 1000) * 1000)
						: null;
				const valid = until && Number.isFinite(until.getTime()) ? until : null;
				tell(
					`The provider is cooling down. Nothing was sent. ${input ? "Queue" : "Retry"} again${valid ? ` after ${valid.toISOString().slice(0, 19).replace("T", " ")} UTC` : " shortly"}.`,
				);
				return;
			}
			if (result?.error !== "stale") throw new Error();
			if (!input) return final("The earlier request was not queued. Nothing was sent for it.");
			// An answer about copies that are no longer current is dropped.
			if (mounted && input === request) renewFiles(input, answerPositions(result));
			return;
		}
		if (response.status === 400) {
			const result: { error?: unknown } | null = await response.json().catch(() => null);
			// A duplicate or more local files than one request uploads; nothing was sent.
			const named = fileAnswerMessage(400, result, {
				fileWord: cleaned ? "cleaned copy" : "file",
				alternatives,
				sources: sent,
			});
			if (named) return final(named);
			if (result?.error !== "invalid") throw new Error();
			if (!input) return final("The earlier request was not queued. Nothing was sent for it.");
			authorized = null;
			acceptedToken = null;
			acknowledgedToken = null;
			tell(`Review the ${fileCount === 1 ? "file" : "files"} again before queuing.`);
			return;
		}
		if (!response.ok) throw new Error();
		const { jobId } = await response.json();
		if (typeof jobId !== "string" || !jobId) throw new Error();
		submitted = null;
		activityPoller().nudge();
		if (mounted) await goto(`/jobs#job-${encodeURIComponent(jobId)}`);
	} catch {
		submitted = { body, cleaned, alternatives, ...(sent && { sources: sent }) };
		tell("Queue confirmation is unavailable. Check Jobs, or Retry to send the same request again.");
	} finally {
		pending = null;
	}
}

function retrySubmitted() {
	const lost = submitted;
	if (!lost || pending) return;
	cancelPrefill();
	void sendFile(lost.body, lost.cleaned, lost.alternatives, null, lost.sources);
}

async function queue() {
	const input = request;
	if (!input || !current || !canQueue || pending || tabValue !== "review") return;
	cancelPrefill();
	if (input.files && current.files) {
		const reviewed = new Map(current.files.map(({ position, stage }) => [position, stage]));
		const draft = input.draft as FileDraft;
		await sendFile(
			{
				...wire(input),
				draft: {
					...draft,
					references: draft.references.map((reference, index) => {
						const stage = reviewed.get(index + 1);
						return stage ? { kind: "file", stage } : reference;
					}),
					...(draft.guides && {
						guides: draft.guides.map((reference, index) => {
							const stage = reviewed.get(draft.references.length + index + 1);
							return stage ? { kind: "file", stage } : reference;
						}),
					}),
				},
				token: current.token,
				acceptUnknown: acceptedToken === current.token,
				...(current.requiresAcknowledgement && { acknowledgeD4: true }),
			},
			input.files.some(({ stage }) => stage.transform !== "original"),
			// Only a Seedream edit can switch to ToAPIs; a derived Poyo.ai row has no other provider.
			!catalogRow,
			input,
			sources,
		);
		return;
	}

	pending = "queue";
	feedback = null;
	retryMessage = null;
	const token = current.token;
	try {
		const response = await post("/image/queue", {
			...wire(input),
			token,
			acceptUnknown: acceptedToken === token,
			...(current.requiresAcknowledgement && { acknowledgeD4: true }),
		});
		if (response.status === 429) {
			const result: { until?: unknown } | null = await response.json().catch(() => null);
			// Expiry may have cleared this Review while the request was in flight.
			if (!mounted || input !== request || current?.token !== token) return;
			// No job was claimed, so the same Review token and consent queue it later.
			const until = result?.until;
			const date = new Date(
				typeof until === "number" ? Math.ceil(until / 1000) * 1000 : Number.NaN,
			);
			const deadline = Number.isNaN(date.getTime())
				? " shortly"
				: ` after ${date
						.toISOString()
						.replace(/\.\d{3}Z$/, "")
						.replace("T", " ")} UTC`;
			feedback = {
				request: input,
				message: `The provider is cooling down. Nothing was sent. Click Queue again${deadline}.`,
			};
			return;
		}
		if (response.status === 503) {
			const result: { error?: unknown } | null = await response.json().catch(() => null);
			// Shutting down claims nothing: the Review, its consent and any earlier Retry stay.
			if (result?.error === "closing") {
				if (mounted && input === request)
					feedback = {
						request: input,
						message: "Siluet is shutting down · nothing sent. Review again after it restarts.",
					};
				return;
			}
			throw new Error();
		}
		if (response.status === 409 || response.status === 400) {
			const result: { review?: ReviewTerms } | null = await response.json().catch(() => null);
			if (!mounted || input !== request) return;
			const fresh = result?.review;
			authorized = null;
			acceptedToken = null;
			acknowledgedToken = null;
			if (!fresh || applyTerms(input, fresh)) {
				feedback = {
					request: input,
					message: fresh
						? "The terms changed. Check the updated Review before queuing."
						: "Review is unavailable for these terms. Check the provider connection and review again.",
				};
			}
			tabValue = "review";
			await focusReview("queue");
			return;
		}
		if (!response.ok) throw new Error();
		const { jobId } = await response.json();
		if (typeof jobId !== "string" || !jobId) throw new Error();
		activityPoller().nudge();
		if (mounted) await goto(`/jobs#job-${encodeURIComponent(jobId)}`);
	} catch {
		feedback = {
			request: input,
			message: "Queue confirmation is unavailable. Check Jobs before starting another request.",
		};
	} finally {
		pending = null;
	}
}

$effect(() => {
	const reviewed = terms;
	const input = request;
	const expiresAt = expiry;
	const watch = watchReviewExpiry(expiresAt, (time) => {
		browserNow = time;
		if (reviewed && input && expiresAt !== undefined && time >= expiresAt) {
			authorized = null;
			acceptedToken = null;
			acknowledgedToken = null;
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
			disabled={checking || !!pending}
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
				status={localCopies?.statusAt(position) ?? ""}
				label={fileCount === 1 ? null : nameOf(position)}
			/>
		{/each}
		{#if current?.files?.length}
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
	<div class={styles.actions}>
		{#if !unavailable && !current}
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
		{#if !tooManyLocalFiles}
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
					: `Queue ${count} ${count === 1 ? "request" : "requests"}`}
			</button>
		{/if}
		{#if submitted || retryMessage}
			{#if submitted}
				<button
					type="button"
					class={styles.queue}
					disabled={!!pending}
					onclick={retrySubmitted}
					aria-describedby={`${headingId}-retry`}
				>
					Retry
				</button>
				<p id={`${headingId}-retry`} class={styles.exposure}>
					Retry sends the same Queue request. If it was already accepted, Retry opens the original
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
		{:else if current}
			{canQueue ? "Ready to queue." : queueHint(missing)}
		{:else}
			Review the completed request to confirm its current terms.
		{/if}
	</p>
</section>
