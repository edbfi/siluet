<script lang="ts">
import { onDestroy, tick, untrack } from "svelte";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import { isKlingSet } from "#lib/shared/gallery/kling-image-set.ts";
import { offersBriaGif } from "#lib/shared/image-studio/bria-gif.ts";
import { continuationNotice } from "#lib/shared/image-studio/continued.ts";
import {
	type DerivedDraft,
	referenceFileByteLimit,
	shapeField,
} from "#lib/shared/image-studio/derived.ts";
import type { ImageTemplate } from "#lib/shared/image-studio/derived-request.ts";
import { draftWording, queueHint, refusalNote } from "#lib/shared/image-studio/derived-review.ts";
import {
	answerPositions,
	cooldownMessage,
	fileAnswerMessage,
	fileUnavailableMessage,
	fileUploadRoutes,
	neutralFilename,
	type StageDescriptor,
} from "#lib/shared/image-studio/file-edit.ts";
import { isRecraftRaster, normalizeColorOptions } from "#lib/shared/image-studio/recraft-colors.ts";
import {
	elementSources,
	isGifReference,
	isLocalizedKey,
	localReferenceLimit,
	maskSources,
	referenceCap,
	rowElementLimits,
	type SlotSources,
	slotLabel,
	uploadLimitMessageFor,
} from "#lib/shared/image-studio/references.ts";
import type { ImageReviewData, ReviewOperation } from "#lib/shared/image-studio/review.ts";
import {
	estimateDecodedImageReviewPrice,
	maximumReviewAttempts,
	observeReviewExpiry,
	reviewBatchCounts,
	reviewRetryLimits,
} from "#lib/shared/image-studio/review-price.ts";
import type { SeedreamDraft } from "#lib/shared/image-studio/seedream.ts";
import type { ZImageDraft } from "#lib/shared/image-studio/z-image.ts";
import type { expandImageComposer } from "#lib/shared/media-catalog/image-queue-row.ts";
import type { ImageQueueRow, QueueKey, ReadQueueRow } from "#lib/shared/media-catalog/queue-row.ts";
import type { RatioSource } from "#lib/shared/media-catalog/ratio-match.ts";
import { type ReleasedImageOperation, zImageModel } from "#lib/shared/media-catalog/registry.ts";
import { postJson } from "#lib/shared/post-json.ts";
import type { PricingFeeds, PricingProvider } from "#lib/shared/pricing/feeds.ts";
import { checkInventory } from "#lib/shared/providers/check-inventory.ts";
import { providerNames } from "#lib/shared/providers/connections.ts";
import { capitalised, grouped } from "#lib/shared/text.ts";
import { beforeNavigate, goto } from "$app/navigation";
import BatchPlan from "../studio/BatchPlan.svelte";
import {
	type Accepted,
	changedTerms,
	type Editor,
	firstUploads,
	matchesReview,
	reviewSlots,
} from "../studio/batch.ts";
import { type ClaimTarget, studioComposer } from "../studio/composer.svelte.ts";
import type { LocalCopies } from "../studio/local-copy.svelte.ts";
import * as styles from "../studio/review-styles.ts";
import ImageReferenceGuidance from "./ImageReferenceGuidance.svelte";
import LocalCopyDetails from "./LocalCopyDetails.svelte";
import { derivedOfflineQuote } from "./offline-quote.ts";
import { hostedPreview } from "./outgoing-body.ts";
import ImageEstimate from "./review/ImageEstimate.svelte";
import { fileAvailability } from "./review/references.ts";
import { type QueueInput, queueBody, stagedDraft, wire } from "./review/request.ts";
import {
	costConsent,
	hasDisclosure,
	providerDisclosure,
	type ReviewTerms,
	reviewExpiry,
} from "./review/terms.ts";
import { reviewAccess } from "./review-access.ts";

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
	derivedTemplate,
	refusedAt = null,
	pending = $bindable(null),
}: {
	modelId: string;
	ratioSource: RatioSource;
	held: boolean;
	catalog: ReturnType<typeof expandImageComposer>;
	cancelPrefill: () => void;
	connected: boolean;
	/** The exact released or derived operation. */
	entry: { key: ReleasedImageOperation["key"] | QueueKey } | null;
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
	derivedTemplate?: ImageTemplate;
	/** The date Poyo.ai refused this model for this key, if it did. It never blocks Queue. */
	refusedAt?: number | null;
	/** The Review or Queue in flight. */
	pending?: "review" | "queue" | null;
} = $props();
const notes = $derived(catalog.review);
const briaCopy = $derived(catalogRow && offersBriaGif(catalogRow.key) ? localCopies.at(1) : null);
// What a derived Review states and binds, shown offline before any Review request: with the
// draft's options, the billed tier and each omitted optional field's default. Its references count
// toward a documented total with Images, above which it names no set.
const guidance = $derived(catalogRow && catalog.guidanceFor(catalogRow.key));
const bound = $derived(
	catalogRow && guidance
		? draftWording(
				guidance,
				catalogRow,
				"options" in draft ? (draft.options as Record<string, unknown>) : {},
				("references" in draft ? draft.references : undefined)?.length ?? 0,
				!!briaCopy &&
					(briaCopy.stage ? briaCopy.stage.mime === "image/gif" : isGifReference(briaCopy.file)),
				"elementViews" in draft ? draft.elementViews : undefined,
			)
		: null,
);
// How many references Queue takes: the derived row's own range, or Seedream 5.5's 1–10.
const referenceRange = $derived(catalogRow?.references ?? { min: 1, max: referenceCap });
const continues = $derived("continues" in draft ? draft.continues : undefined);
const references = $derived(("references" in draft ? draft.references : undefined) ?? []);
// A second-role edit's guides follow the references in one position space (G6b).
const guides = $derived(("guides" in draft ? draft.guides : undefined) ?? []);
const slots = $derived([...references, ...guides]);
// Its role counts name each slot by role; without them every name is today's.
const sources = $derived<SlotSources | undefined>(
	catalogRow && isLocalizedKey(catalogRow.key)
		? maskSources(guides.length)
		: catalogRow?.guides
			? { references: references.length, guides: guides.length }
			: elementSources(
					references.length,
					"elementViews" in draft ? draft.elementViews : undefined,
					...rowElementLimits(catalogRow?.references),
				),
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
// O3 text sends element views but makes a new image. Its media are elements, never references.
const elementsOnly = $derived(catalogRow?.references?.max === 0);
// The Kling series saves PNG only, so its bound Gallery line is its one expected-type statement.
// The derived row names the series before the draft validates and sets an entry.
const seriesKey = $derived(entry?.key ?? catalogRow?.key);
const pngSeries = $derived(!!seriesKey && isKlingSet(seriesKey));
const positioned = $derived(seriesKey?.operation === "image-layer-decomposition");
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
// A derived Review binds its D4 wording, so an open-absent row can queue with its disclosure.
const filtering = $derived(entry && catalog.filteringFor(entry.key));
const unavailable = $derived.by(() => {
	// More local files than one request uploads: no Review, no Queue, whatever else holds.
	if (continues && localFileTotal) return "Follow-ups take public image links only.";
	if (tooManyLocalFiles)
		return uploadLimitMessageFor(uploadProvider, localFileTotal - localLimit, localLimit);
	if (!connected && (modelId === zImageModel.id || catalogRow))
		return `Connect ${providerName ?? "Poyo.ai"} in Settings to queue.`;
	if (filtering?.unavailable) return filtering.unavailable;
	if (isEdit && duplicateWarning) return duplicateWarning;
	if (localFiles) {
		if (!connected) return notes.connect;
		if (count !== 1 || retryLimit !== 0) return notes.localLimit;
		return fileAvailability(
			localCopies,
			localFileTotal,
			uploadProvider,
			catalogRow?.references,
			sources,
		);
	}
	if (modelId === zImageModel.id && (count !== 1 || retryLimit !== 0)) return notes.zImageLimit;
	if (modelId === zImageModel.id && isEdit && references.length !== 1) return notes.zImageSource;
	if (
		isEdit &&
		(references.length < referenceRange.min ||
			// Views are no references, even while an element still needs one. The fields say so.
			references.length -
				(("elementViews" in draft && draft.elementViews) || []).reduce((sum, n) => sum + n, 0) >
				referenceRange.max ||
			// A file that cannot be staged, in either role, never reaches the URL-only route.
			slots.some((reference) => reference.kind !== "url"))
	) {
		return guidance?.reference?.requirement ?? catalog.seedreamRequirement;
	}
	return null;
});
const request = $derived.by((): QueueInput | null => {
	if (!review || !entry || unavailable) return null;
	// Typed through object: a derived draft's recursive option values defeat Snapshot's inference.
	const snapshot = $state.snapshot(draft as object) as QueueInput["draft"];
	if (!fileStages || modelId === zImageModel.id)
		return { operationKey: entry.key, draft: snapshot, count, retryLimit };
	return {
		operationKey: entry.key,
		draft: stagedDraft(snapshot, localCopies),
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
		// Every edit still invalidates Review, even when the batch keeps the same colors.
		if (purpose === "batch" && catalogRow && isRecraftRaster(catalogRow.key))
			normalizeColorOptions(options);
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
	continues
		? ({ status: "unknown", reason: "unsupported-input", maxAttempts: 1 } as const)
		: review &&
				(catalogRow && derivedTemplate
					? derivedOfflineQuote(
							feeds,
							catalogRow as ImageQueueRow,
							derivedTemplate,
							browserNow ?? nowMs,
							guidance?.imageCount,
						)
					: estimateDecodedImageReviewPrice(feeds, review.pricing, batch, browserNow ?? nowMs)),
);
const expiry = $derived(reviewExpiry(terms, terms?.quote ?? offlineQuote));
const expired = $derived(expiry !== undefined && (browserNow ?? nowMs) >= expiry);
const current = $derived(!expired ? terms : null);
const quote = $derived(current?.quote ?? offlineQuote);
// Once authorised, Review shows what the server bound, which is what Queue claims.
const wording = $derived(bound && (current?.wording ?? bound));
const disclosure = $derived(
	providerDisclosure(wording, current, isEdit, modelId, operation, notes.zImage),
);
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
	const answer = await checkInventory("image");
	checking = false;
	// A Review closed during the check sends nothing more.
	if (!mounted) return;
	if (answer.refreshed) await inspect();
	else checkMessage = answer.message;
}
const fileWord = $derived(localCopies.cleaned === false ? "file" : "cleaned copy");
const uploadSlots = $derived(current?.batch?.terms.slots ?? composer.preview?.slots);
const uploadCount = $derived(
	uploadSlots?.filter((slot) => slot.transfer !== "share").length ??
		(request?.files ? firstUploads(localFiles ?? []).length : 0),
);
const uploadLabel = $derived(uploadCount === 1 ? "upload" : "uploads");
const costAcceptance = $derived(
	costConsent(current, batch, catalogRow, fileCount, notes.consent, selectedProvider),
);
// The redacted preview body, with each file position naming its hosted upload instead.
const outgoingBody = $derived(
	hostedPreview(
		review?.outgoing.body,
		request?.files && localFiles ? new Set(localFiles.map(({ position }) => position)) : null,
		sources,
		continues,
	),
);

$effect(() => {
	if (authorized && !terms) clearTerms();
	if (feedback && feedback.request !== request) feedback = null;
});

// A file Review or Queue found copies stale. Listed positions are prepared again, and
// their copies' own status describes the preparation; with none listed only the terms
// changed, so every staged copy stays and a fresh Review is needed.
function renewFiles(input: QueueInput, positions: readonly number[]) {
	clearTerms();
	if (positions.length) localCopies.renew(positions);
	else
		feedback = {
			request: input,
			message: notes.changed,
		};
}

function applyTerms(input: QueueInput, terms: ReviewTerms, editor?: Editor, expected = bound) {
	if (
		editor &&
		(!terms.batch ||
			terms.batch.terms.revision !== editor.revision ||
			editor.revision !== composer.revision)
	)
		return false;
	if (!hasDisclosure(input, terms, catalogRow, expected)) {
		authorized = null;
		feedback = {
			request: request ?? input,
			message: notes.disclosure,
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
	// Reference matching can finish before the provisional reply arrives.
	const submittedWording = bound;
	const provisional = !!input.files && input.files.length < fileCount;
	const valid = () =>
		mounted &&
		!!request &&
		(!editor || editor.revision === composer.revision) &&
		(input === request || provisional);
	try {
		const response = await postJson(input.files ? "/image/file-review" : "/image/review", {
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
				continues && response.status === 400
					? "This job is unavailable for a follow-up. Start fresh or check Jobs."
					: response.status === 503
						? fileUnavailableMessage(result, "Review")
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
		if (!applyTerms(input, answer, editor, submittedWording)) return false;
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
				message: notes.unavailable,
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
		tell(notes.refused);
	};
	try {
		const { files } = sent;
		const response = await postJson(files ? "/image/file-queue" : "/image/queue", sent.body);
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
			const message = fileUnavailableMessage(result, input ? "Queue" : "Retry");
			if (!message) throw new Error();
			// A refused claim proves that the earlier request never became a job.
			if (!input && result.refused) submitted = null;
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
					: notes.invalidated,
			);
		tabValue = "review";
		await focusReview("queue");
	} catch {
		submitted = sent;
		if (input) clearTerms();
		tell(notes.retry);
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
	await submit(
		{
			body: queueBody(input, reviewed, accepted, editor),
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
	return observeReviewExpiry(expiresAt, (time) => {
		browserNow = time;
		if (reviewed && input && expiresAt !== undefined && time >= expiresAt) {
			composer.cancel(notes.expired);
			clearTerms();
			feedback = {
				request: input,
				message: reviewed.files?.length ? notes.fileExpired : notes.ratesExpired,
			};
		}
	});
});
</script>

<!-- `hook` names a data attribute the tests find the line by. -->
{#snippet fact(term: string, value: string, hook?: string)}
	<div class={styles.fact}>
		<dt class={styles.term}>{term}</dt>
		<dd class={styles.detail} {...hook && { [hook]: "" }}>{value}</dd>
	</div>
{/snippet}
{#snippet note(text: string, hook?: string)}
	<p class={styles.note} {...hook && { [hook]: "" }}>{text}</p>
{/snippet}
{#snippet notesOf(lines: readonly string[] | undefined, hook: string)}
	{#each lines ?? [] as line (line)}
		{@render note(line, hook)}
	{/each}
{/snippet}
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
		{notes.checkAccess}
	{/if}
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
	{#snippet reviewPanel()}
		<dl class={styles.facts}>
			{@render fact("API provider", providerName ?? "None connected")}
			{#if wording || (entry && connected)}
				<div class={styles.fact}>
					<dt class={styles.term}>Route evidence</dt>
					<dd class={styles.detail} data-studio-route-evidence={wording ? "" : undefined}>
						{#if wording}
							<p>{wording.access}</p>
							{#each wording.d4Notes ?? [] as note (note)}
								<p>{note}</p>
							{/each}
						{:else if entry?.key.provider === "poyo"}
							{notes.poyoAccess}
						{/if}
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
			{/if}
			{#if wording}
				{@render fact("Contract", wording.samePath, "data-studio-contract")}
			{/if}
			{@render fact(
				"Operation",
				seriesKey && isLocalizedKey(seriesKey)
					? "Localized mask edit"
					: positioned
						? "Decompose image"
						: seriesKey?.operation === "sequential-image-set"
							? "Image series"
							: seriesKey?.operation === "image-translation"
								? "Translate image"
								: isEdit && !elementsOnly
									? "Reference-guided image edit"
									: "Text to image",
			)}
			<div class={styles.fact}>
				<dt class={styles.term}>
					{!isEdit ? "Media on submission" : elementsOnly ? "Elements" : "Reference images"}
				</dt>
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
						{notes.media}
					{:else}
						None
					{/if}
					{#if isEdit && wording?.edit}
						{@render note(wording.edit.order, "data-studio-reference-order")}
						{@render note(wording.edit.limit, "data-studio-reference-limit")}
						{#if wording.edit.guides}
							{@render note(wording.edit.guides, "data-studio-guides-order")}
						{/if}
						{@render notesOf(wording.edit.fileLimits, "data-studio-reference-file-limit")}
					{/if}
					{#if isEdit && selectedProvider && "aspectRatio" in draft.options}
						<ImageReferenceGuidance
							guidance={notes.seedream}
							provider={selectedProvider}
							autoFraming={references.length > 1 && draft.options.aspectRatio === "auto"}
						/>
					{/if}
				</dd>
			</div>
			{#if continues}
				{@render fact("Follow-up", current?.notice ?? continuationNotice(continues))}
				{@const choices = draft.options as DerivedDraft["options"]}
				{@render fact("Size", String(choices.size ?? "Choose a size"))}
				{@render fact(
					"Resolution",
					String(choices["metadata.resolution"] ?? "Choose a resolution"),
				)}
			{/if}
			{#if positioned}
				{@render fact("Separation", draft.prompt.trim() || "Automatic")}
				{@render fact(
					"Output",
					`${"resolution" in draft.options ? String(draft.options.resolution) : ""} · Text recognition ${"text_recognition" in draft.options && draft.options.text_recognition === true ? "on" : "off"}`,
				)}
			{:else if wording?.promptNote}
				{@render fact("Prompt limit", wording.promptNote)}
			{/if}
			{#if wording?.safety}
				{@render fact("Safety settings", wording.safety)}
			{/if}
			{#if wording?.thinking}
				{@render fact("Reasoning", wording.thinking, "data-studio-thinking")}
			{/if}
			{#if review?.framing}
				{@render fact("Framing", review.framing)}
			{/if}
			<div class={styles.fact}>
				<dt class={styles.term}>Expected type</dt>
				<dd class={styles.detail} data-studio-expected-type>
					{#if pngSeries && wording}
						<p data-studio-gallery>{wording.gallery}</p>
					{:else}
						{#if review?.expected}
							<p>
								{review.expected.name}, requested as
								<code>{review.expected.format}</code>{wording?.output?.quality
									? `. ${wording.output.quality}`
									: ""}
							</p>
						{:else if review?.stated}
							<p>{review.stated.name}, as the provider documents for this model.</p>
						{:else if review}
							<p>{notes.noFormat}</p>
						{:else}
							<p>{notes.expectedType}</p>
						{/if}
						{#if !positioned}
							{@render note(current?.deliveryNotice ?? notes.delivery)}
						{/if}
					{/if}
					{#if wording}
						{#if wording.colorNote}
							{@render note(wording.colorNote)}
						{/if}
						{@render notesOf(wording.defaults, "data-studio-default")}
						{@render notesOf(wording.images, "data-studio-images")}
						{#if !pngSeries}
							{@render note(wording.gallery, "data-studio-gallery")}
						{/if}
					{/if}
				</dd>
			</div>
			<ImageEstimate
				{quote}
				{selectedProvider}
				{catalogRow}
				wording={reviewOnly && guidance?.museSizeNote ? bound : wording}
				{pngSeries}
				{maxAttempts}
				{uploadCount}
				current={!!current}
				copy={notes.price}
			/>
		</dl>
		{#if modelId !== zImageModel.id && (count > 1 || retryLimit > 0)}
			<p class={styles.note}>
				{count} requests · {retryLimit} extra attempts per request · up to
				{maxAttempts} {isEdit ? notes.attempts.edit : notes.attempts.generate}
			</p>
			{@render note(selectedProvider === "toapis" ? notes.fallbackSpend : notes.estimate)}
		{/if}
		{#each localFiles ?? [] as { position, key, copy } (key)}
			<LocalCopyDetails
				guidance={notes.localCopy}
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
	{/snippet}

	{#snippet batchPanel()}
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
		{@render note(
			catalogRow ? notes.single : modelId === zImageModel.id ? notes.zImageBatch : notes.batch,
		)}
	{/snippet}

	{#snippet outgoingPanel()}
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
								{grouped(stage.size)} bytes (limit
								{grouped(referenceFileByteLimit(provider, catalogRow?.references))})
							</p>
						{/if}
					{/each}
					<p>{elementsOnly ? "Generate" : "Edit"}</p>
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
			{@render note(selectedProvider ? notes.preview : notes.previewConnect)}
		{/if}
	{/snippet}

	{#each Object.entries({ review: reviewPanel, batch: batchPanel, outgoing: outgoingPanel }) as [
		value,
		panel,
	] (value)}
		<div
			role="tabpanel"
			tabindex={tabValue === value ? 0 : -1}
			id={panelId(value)}
			aria-labelledby={tabId(value)}
			class={styles.tabContent}
			hidden={tabValue !== value}
		>
			{@render panel()}
		</div>
	{/each}

	{#if !catalogRow && selectedProvider === "toapis"}
		{@render note(notes.fallback)}
		{@render note(notes.eligibility)}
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
					{notes.resend}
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
					{uploadCount} {uploadLabel}, then one potentially billable
					{elementsOnly ? "generation" : "edit"}.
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
			{notes.reviewTab}
		{:else if current && access.blocked}
			{access.blockers.length ? access.blockers.join(" ") : notes.access}
		{:else if current && !composer.waiting && !reviewOnly}
			{current.batch?.terms.requiresUploadConsent && !acceptUploadCost
				? notes.uploadCost
				: canQueue
					? "Ready to queue."
					: queueHint(missing, notes.confirm)}
		{:else if !composer.waiting && !reviewOnly}
			{notes.confirmTerms}
		{/if}
	</p>
</section>
