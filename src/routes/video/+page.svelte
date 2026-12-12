<script lang="ts">
import { onDestroy, untrack } from "svelte";
import * as style from "#lib/components/image-studio/image-review-styles.ts";
import { LocalCopies } from "#lib/components/image-studio/local-copy.svelte.ts";
import {
	referenceAction,
	requestControl,
	requestField,
	requestFields,
	requestFieldset,
	requestHelp,
	requestLabel,
	requestLegend,
} from "#lib/components/image-studio/request-styles.ts";
import ReviewOnlyPanel from "#lib/components/media-catalog/ReviewOnlyPanel.svelte";
import DerivedVideoFields from "#lib/components/video-studio/DerivedVideoFields.svelte";
import KeyframeFields from "#lib/components/video-studio/KeyframeFields.svelte";
import PoyoFrameFields from "#lib/components/video-studio/PoyoFrameFields.svelte";
import VideoReferenceFields, {
	referenceHelpIds,
} from "#lib/components/video-studio/VideoReferenceFields.svelte";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import { fileUploadRoutes, slotPlaceholder } from "#lib/shared/image-studio/file-edit.ts";
import { capitalised, labelList } from "#lib/shared/image-studio/references.ts";
import {
	reviewPriceExpiry,
	reviewPriceReason,
	watchReviewExpiry,
} from "#lib/shared/image-studio/review-price.ts";
import { isFrameOperation } from "#lib/shared/media-catalog/frame-roles.ts";
import {
	parsePickerToken,
	pickerToken,
	type ReviewOnlyRow,
	reviewOnlyFamily,
	reviewOnlyGroups,
	videoRowLabel,
} from "#lib/shared/media-catalog/picker-row.ts";
import {
	type QueueKey,
	sameQueueKey,
	type VideoComposerRow,
	type VideoQueueOperation,
} from "#lib/shared/media-catalog/queue-row.ts";
import type { RatioInput, RatioSource } from "#lib/shared/media-catalog/ratio-match.ts";
import {
	flashEditOperation,
	isFlashEditKey,
	releasedModels,
	releasedVideoOperations,
} from "#lib/shared/media-catalog/registry.ts";
import {
	expandToapisVideoComposerRows,
	expandVideoComposerRows,
} from "#lib/shared/media-catalog/video-cells-projection.ts";
import { localImageLimit } from "#lib/shared/media-staging/limits.ts";
import type { PriceEstimate } from "#lib/shared/pricing/estimate.ts";
import { consumePrefill } from "#lib/shared/prompts/consume-prefill.ts";
import { utcTime } from "#lib/shared/providers/inventory.ts";
import { offersCell } from "#lib/shared/video-studio/cells.ts";
import {
	createDerivedVideoDraft,
	frameErrorKey,
	rowPromptLimit,
	validateDerivedVideoDraft,
} from "#lib/shared/video-studio/derived-video.ts";
import { frameShapeRefusal } from "#lib/shared/video-studio/frame-shape.ts";
import {
	h3CombinedMediaMessage,
	h3ReferenceFileLimits,
	isH3LocalReference,
} from "#lib/shared/video-studio/h3-local-references.ts";
import {
	duplicateFrames,
	type FrameRole,
	frameLabels,
	frameUrlProblem,
	imageFrameHints,
} from "#lib/shared/video-studio/keyframes.ts";
import {
	frameLimitMessage,
	frameLimitNote,
	poyoFrameHint,
	poyoFrameLabels,
	poyoFrameNote,
} from "#lib/shared/video-studio/poyo-frames.ts";
import {
	promptEnvelope,
	promptProblem,
	promptSize,
} from "#lib/shared/video-studio/prompt-limit.ts";
import {
	seedanceResolutions,
	videoDefaults,
	videoRatios,
} from "#lib/shared/video-studio/seedance.ts";
import { seedanceReferenceKind } from "#lib/shared/video-studio/seedance-references.ts";
import { unknownVideoPriceAcceptance } from "#lib/shared/video-studio/seedance-review.ts";
import {
	wanClipLimits,
	wanGuidance,
	wanIntentWarning,
} from "#lib/shared/video-studio/wan-guidance.ts";
import { css, cx } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { goto } from "$app/navigation";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
// The class studioButton() returns (`className` in panda.config.ts). Panda's build transform
// resolves a recipe call with variants to its class names, but leaves a bare call to the recipe
// runtime and its helpers (about 8.9 KB of client bundle).
const primaryButton = "studio-button";
type Operation = (typeof releasedVideoOperations)[number] | typeof flashEditOperation;
// A model's first operation is its plain generation, so a model switch starts there.
const find = (model: string, operation?: string, provider?: QueueKey["provider"]) =>
	releasedVideoOperations.find(
		({ key }) =>
			key.model === model &&
			(!operation || key.operation === operation) &&
			(!provider || key.provider === provider),
	);
const frameRoles = (operation: Operation): readonly FrameRole[] =>
	"roles" in operation ? operation.roles : [];
const range = (min: number, max: number) =>
	Array.from({ length: max - min + 1 }, (_, index) => min + index);

// A Poyo descriptor lists its reviewed inputs. Seedance keeps its own controls and audio.
function controls(operation: Operation) {
	if (!("descriptor" in operation))
		return {
			durations: range(4, 10),
			resolutions: [...seedanceResolutions] as string[],
			ratios: [...videoRatios] as string[],
			defaults: videoDefaults as Record<string, string | number | boolean>,
			audio: true,
			prompt: promptEnvelope,
			cells: undefined,
		};
	const { duration, resolution, aspect_ratio } = operation.descriptor.fields;
	return {
		durations: range(duration.min, duration.max),
		resolutions: [...resolution.values] as string[],
		ratios: [...aspect_ratio.values] as string[],
		defaults: operation.descriptor.defaults as Record<string, string | number | boolean>,
		audio: false,
		// Poyo.ai's documented prompt limit, and the frame cells the descriptor holds.
		prompt: operation.descriptor.prompt ?? promptEnvelope,
		cells: operation.descriptor.cells,
	};
}

// Raw: registry entries are compared by identity and never mutated.
let operation = $state.raw<Operation>(
	untrack(
		() =>
			find(data.initialModel.model, undefined, data.initialModel.provider) ??
			releasedVideoOperations[0],
	),
);
const current = $derived(controls(operation));
const composerRows = $derived([
	...expandVideoComposerRows(data.poyoVideoComposer),
	...expandToapisVideoComposerRows(data.toapisVideoComposer),
]);
const initialDerived = untrack(() =>
	composerRows.find(({ key }) => data.initialDerived && sameQueueKey(key, data.initialDerived)),
);
let derivedRow = $state.raw<VideoComposerRow | null>(initialDerived ?? null);
let derivedOptions = $state<Record<string, string | number | boolean>>(
	initialDerived ? createDerivedVideoDraft(initialDerived).options : {},
);
// Where its aspect ratio came from (G15), in page memory only; a new row starts over.
let ratioSource = $state<RatioSource>("default");
// A derived frame row's public frame URLs by role, in this page's memory only (G8).
let derivedFrames = $state<Record<string, string>>({ start: "", end: "" });
// A reference row's public links, in the order sent, in this page's memory only.
let referenceType = $state("image");
let referenceVideo = $state("");
const canGuide = $derived(!!derivedRow?.references && wanGuidance(derivedRow.key));
const guidance = $derived(canGuide && referenceType === "video");
let derivedReferences = $state<string[]>(
	Array.from({ length: initialDerived?.references?.min ?? 0 }, () => ""),
);
// Its local JPEG or PNG frames by role (G8c). One File in both slots shares one staged copy.
let derivedFrameFiles = $state<Record<string, File | null>>({ start: null, end: null });
/** Each frame slot's local File, or null where it holds a link or the row takes none. */
const frameFiles = $derived(
	derivedRow?.frames?.map(({ role }) =>
		derivedRow?.localFrames ? (derivedFrameFiles[role] ?? null) : null,
	) ?? [],
);
const localReferences = $derived(!!derivedRow && isH3LocalReference(derivedRow.key));
const seedanceReferences = $derived(derivedRow ? seedanceReferenceKind(derivedRow.key) : null);
const localWav = $derived(data.localWavQualified && seedanceReferences === "image-audio");
const localReferenceFiles = $derived(localReferences || localWav);
let referenceFiles = $state<(File | null)[]>([null]);
const localFiles = $derived(localReferenceFiles ? referenceFiles : frameFiles);
const usesFiles = $derived(localFiles.some(Boolean));
const derivedReferenceValues = $derived(
	derivedReferences.map((value, index) =>
		localReferenceFiles && referenceFiles[index] ? slotPlaceholder(index + 1) : value,
	),
);
const localFrameLimit = $derived(
	localReferences
		? h3ReferenceFileLimits
		: derivedRow?.key.provider === "toapis"
			? `Choose a ${localImageLimit}. Its staged copy must fit ToAPIs’ 30 MB upload limit and 2:5 to 5:2 aspect range.`
			: derivedRow
				? frameLimitNote(derivedRow.key.model)
				: "",
);
// The starting frame the ratio follows (G15): empty, a link, or a local file with its copy's shape.
// The ending frame never sets it.
const startInput = $derived.by((): RatioInput => {
	const file = localFiles[0];
	if (file) {
		const copy = localCopies.forSlot(1);
		const own = copy?.file === file ? copy : null;
		return { kind: "file", file, shape: own?.shape ?? null, failed: !!own?.failed };
	}
	const link = localReferences ? (usesFiles ? derivedReferences[0] : "") : derivedFrames.start;
	return link?.trim() ? { kind: "link" } : { kind: "empty" };
});
// The staged copies of the frame files, which the server reviews and uploads.
const localCopies = new LocalCopies(
	() => localFiles.map((file, index) => (file ? { key: index + 1, file } : null)),
	() => data.cleaning,
	() => localFrameLimit,
	() => localWav,
);
// Choosing, sharing or removing a local file sets the current Review aside, as an edit does, and
// so does a staged copy prepared again for the same file, for example after a setting change.
$effect(() => {
	for (const [index, file] of localFiles.entries())
		if (file) void localCopies.at(index + 1)?.stage?.handle;
	untrack(() => {
		if (reviewed) clearReview();
	});
});
/** Every local file has a staged copy ready for Review. */
const filesReady = $derived(
	localFiles.every((file, index) => !file || !!localCopies.at(index + 1)?.stage),
);
const pendingWav = $derived(localWav && usesFiles && !!localCopies.at(2)?.pending);
let reviewWhenReady = $state<File | null>(null);
$effect(() => {
	if (!reviewWhenReady) return;
	const copy = localCopies.at(2);
	if (!copy || copy.file !== reviewWhenReady || copy.failed || copy.stage) {
		const ready = !!copy?.stage && copy.file === reviewWhenReady;
		reviewWhenReady = null;
		if (ready) untrack(() => void act(false));
		else notice = "Review cancelled.";
	}
});
// A file slot validates as its upload placeholder; the server checks the staged copy itself.
const derivedFrameValues = $derived(
	derivedRow?.frames?.map(({ role }, index) =>
		frameFiles[index] ? slotPlaceholder(index + 1) : (derivedFrames[role] ?? ""),
	) ?? [],
);
/** The tiers a row offers, in its order, as a refused frame names them. */
const offeredTiers = (row: VideoComposerRow) => [
	...new Set(
		(row.cells?.offered ?? [])
			.map((cell) => cell.resolution)
			.filter((tier): tier is string => typeof tier === "string"),
	),
];
const frameRoleNames = (row: VideoComposerRow) => row.frames?.map(({ role }) => role) ?? [];
const miniFrameHint = "Public HTTPS image URL, up to 2,048 UTF-8 bytes. Siluet never opens it.";
const operationNames: Record<VideoQueueOperation, string> = {
	"text-to-video": "Text to video",
	"first-frame-to-video": "Animate a still",
	"first-and-last-frame-to-video": "First and last frame",
	"reference-to-video": "Guide with reference images",
	"image-reference-to-video": "Guide with reference images",
	"video-reference-to-video": "Guide with reference videos",
	"multimodal-reference-to-video": "Guide with an image and audio",
};

// A model with a shipped operation keeps its picker entry; its frame operations derive (G8).
const shippedPoyo = new Set<string>(
	releasedVideoOperations.filter(({ key }) => key.provider === "poyo").map(({ key }) => key.model),
);
const queueProviders = ["poyo", "toapis"] as const;

const derivedPickerValue = (provider: QueueKey["provider"], model: string) =>
	provider === "poyo" ? model : pickerToken({ provider, model });
const providerName = (provider: QueueKey["provider"]) =>
	provider === "poyo" ? "Poyo.ai" : "ToAPIs";
/**
 * The derived operations a Poyo.ai model queues: a shipped model's frame and reference operations
 * only (G8, G8b).
 */
const derivedOperationsOf = (provider: QueueKey["provider"], model: string) =>
	composerRows
		.filter(
			(row) =>
				row.key.provider === provider &&
				row.key.model === model &&
				(provider !== "poyo" ||
					!shippedPoyo.has(model) ||
					isFrameOperation(row.key.operation) ||
					row.key.operation === "reference-to-video"),
		)
		.map((row) => row.key.operation);
const provider = $derived(derivedRow?.key.provider ?? operation.key.provider);
const poyo = $derived(provider === "poyo");
const flashEdit = $derived(!derivedRow && operation === flashEditOperation);
const derivedToapisFrames = $derived(!poyo && !!derivedRow?.frames?.length);
const model = $derived(releasedModels.find((entry) => entry.id === operation.modelId));
const title = $derived(
	`${flashEdit ? "Seedance 2.5 Flash" : model?.label} · ${poyo ? "Poyo.ai" : "ToAPIs"}`,
);
const modes = $derived(
	releasedVideoOperations.filter(
		(entry) =>
			entry.key.provider === operation.key.provider && entry.key.model === operation.key.model,
	),
);
const roles = $derived(derivedRow ? [] : frameRoles(operation));
// An edit's length and framing follow its source clip. A derived row is never an edit, even when
// it was chosen from a ToAPIs edit, so its Review names its frames.
const editing = $derived(!derivedRow && operation.mode === "edit");
// Frame URLs live only in this page's memory and the reviewed request.
const noFrames = (): Record<FrameRole, string> => ({
	first_frame: "",
	last_frame: "",
	reference_video: "",
});
let frames = $state(noFrames());
const frameErrors = $derived.by(() => {
	const errors: Partial<Record<FrameRole, string>> = {};
	for (const role of roles) {
		const problem = frameUrlProblem(role, frames[role]);
		if (problem) errors[role] = problem;
	}
	if (
		roles.length === 2 &&
		!errors.first_frame &&
		!errors.last_frame &&
		frames.first_frame.trim() === frames.last_frame.trim()
	)
		errors.last_frame = duplicateFrames;
	return errors;
});
// A derived row checks its own frame fields (derivedFrameErrors), so these never block it.
const frameError = $derived(
	derivedRow ? "" : (roles.map((role) => frameErrors[role]).find(Boolean) ?? ""),
);
let draft = $state(
	untrack(() => ({ ...videoDefaults, ...controls(operation).defaults, prompt: "" })),
);
let reviewed = $state<{
	token: string;
	quote: PriceEstimate;
	preview: Record<string, unknown>;
	frames: string[];
	disclosures: string[];
	blockers: string[];
	/** A local-frame Review's uploads and its frames' reviewed copies (G8c). */
	uploads?: number;
	uploadEndpoint?: string;
	files?: { position: number; stage: Record<string, unknown> }[];
	/** An H3 Max local-reference Review's charge-risk acceptance (G8d). */
	chargeRisk?: string;
	/** The ToAPIs access line for this exact model; Poyo.ai has none. */
	access: { state: string; text: string } | null;
	/** A derived closed-absent row's D4 acknowledgement, which Queue needs beside the consent. */
	acknowledgement?: string;
	/** A reference Review's references by position and host (G8b). */
	references?: string[];
	/** Why a derived row's price is unknown, beside the consent (G8b). */
	price?: string | null;
	acceptance?: string;
	/** A transfer acknowledgement Queue needs beside the price consent (G11c). */
	terms?: string;
	evidence?: { url: string; date: string; title?: string };
} | null>(null);
// A derived row's acknowledgement belongs to one Review token; a fresh token clears it.
let acknowledgedToken = $state<string | null>(null);
// The access line appears once: it leaves the blocker list, and still blocks Queue.
const visibleBlockers = $derived(
	reviewed?.blockers.filter((blocker) => blocker !== reviewed?.access?.text) ?? [],
);
let checking = $state(false);
let mounted = true;
onDestroy(() => {
	mounted = false;
});
// Check again records a new snapshot, which every open Review binds, so Review runs again.
async function checkAgain() {
	if (checking || pending) return;
	cancelPrefill();
	checking = true;
	try {
		const response = await fetch("/providers/inventory", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ scope: "video" }),
		});
		const answer: { outcome?: string; message?: string } | null = await response
			.json()
			.catch(() => null);
		// A page left during the check sends nothing more.
		if (!mounted) return;
		if (answer?.outcome === "recorded" || answer?.outcome === "superseded") {
			checking = false;
			await act(false);
			return;
		}
		notice = answer?.message ?? "The model check is unavailable. Try again.";
	} catch {
		notice = "The model check is unavailable. Try again.";
	} finally {
		checking = false;
	}
}
let acceptTerms = $state(false);
// The reviewed transfer acknowledgement, which starts unchecked on each Review (G11c).
let acceptTransfer = $state(false);
let acceptChargeRisk = $state(false);
const acceptedReview = $derived(
	reviewed?.chargeRisk
		? acceptChargeRisk && (reviewed.quote.status !== "unknown" || acceptTerms)
		: acceptTerms,
);
const flashTermsMissing = $derived(flashEdit && !(reviewed?.terms && reviewed.acceptance));
let pending = $state(false);
let notice = $state("");
// The exact body of a Queue whose outcome is unknown. Expiry and edits keep it for a byte-for-byte retry.
let attempt = $state<string | null>(null);
const edges = $derived(draft.aspect_ratio.split(":").map(Number));
const promptLimit = $derived(
	derivedRow ? rowPromptLimit(derivedRow, draft.prompt) : current.prompt,
);
const size = $derived(promptSize(promptLimit, draft.prompt));
// The row's own checks; an empty prompt keeps "Enter a video prompt." below.
const derivedErrors = $derived.by(() => {
	if (!derivedRow) return {};
	const template = createDerivedVideoDraft(
		derivedRow,
		draft.prompt || "x",
		derivedFrameValues,
		derivedRow.references ? derivedReferenceValues : undefined,
	);
	if (guidance) {
		delete template.references;
		template.referenceVideo = referenceVideo;
	}
	const checked = validateDerivedVideoDraft(derivedRow, { ...template, options: derivedOptions });
	return checked.ok ? {} : checked.errors;
});
// Each frame field's own error, by role, as the frame fields show it.
const derivedFrameErrors = $derived(
	Object.fromEntries(
		frameRoleNames(derivedRow ?? ({} as VideoComposerRow)).map((role) => [
			role,
			derivedErrors[frameErrorKey(role)],
		]),
	),
);
// A derived row's prompt minimum, such as the Seedance rows' 3 characters, shows here too.
const promptError = $derived(
	promptProblem(promptLimit, draft.prompt) ??
		(!size.used
			? // A derived row whose prompt is optional sends none when it is blank (G8).
				derivedRow?.prompt.optional
				? ""
				: "Enter a video prompt."
			: (derivedErrors.prompt ?? "")),
);
const derivedError = $derived(Object.values(derivedErrors).find(Boolean) ?? "");
// The ratio a resolution change moved, announced as the derived rows announce theirs. The next
// frame choice or another model replaces it.
let frameStatus = $state("");
// A held frame cell is never selected: another resolution moves the ratio to an offered one.
$effect(() => {
	if (offersCell(current.cells, draft)) return;
	const offered = current.ratios.find((ratio) =>
		offersCell(current.cells, { ...draft, aspect_ratio: ratio }),
	);
	if (!offered) return;
	frameStatus = `Aspect ratio changed from ${draft.aspect_ratio} to ${offered}, which this model offers with ${draft.resolution}.`;
	draft.aspect_ratio = offered;
});
function clearReview() {
	reviewWhenReady = null;
	reviewed = null;
	acceptTerms = false;
	acceptTransfer = false;
	acceptChargeRisk = false;
	acknowledgedToken = null;
	notice = "";
}
function edit() {
	cancelPrefill();
	clearReview();
}
// Another operation of the same model keeps the prompt and settings and clears the frames.
function switchMode(key: string) {
	const target = find(operation.key.model, key);
	if (!target || target === operation) return;
	frameStatus = "";
	operation = target;
	frames = noFrames();
	edit();
}
// The ToAPIs note names the Poyo.ai modes and the picker's reason for any remaining hold.
const poyoSeedance = $derived(data.poyoSeedance);
const poyoSeedanceModes = new Intl.ListFormat("en").format(
	derivedOperationsOf("poyo", "seedance-2.5").map((mode) => operationNames[mode]),
);
// A Review-only derived row. Choosing it sets the shipped draft aside, so nothing can queue.
let reviewOnly = $state.raw<ReviewOnlyRow | null>(untrack(() => data.initialReviewOnly ?? null));
let extensionSelected = $state(false);
let prefillNotice = $state("");
let disconnected = $state<QueueKey["provider"] | null>(null);
const cancelPrefill = consumePrefill<NonNullable<PageProps["data"]["prefill"]>>(
	() => data.prefill ?? null,
	(prefill, message) => {
		const saved = prefill && "draft" in prefill ? prefill : null;
		const key = saved?.model ?? releasedVideoOperations[0].key;
		operation =
			data.flashEditAvailable && isFlashEditKey(key)
				? flashEditOperation
				: (find(key.model, key.operation, key.provider) ?? releasedVideoOperations[0]);
		if (saved?.derived) {
			const key = saved.derived;
			chooseDerived(key.provider, key.model, key.operation as VideoQueueOperation);
			derivedOptions = saved.options;
			ratioSource = "chosen";
		} else derivedRow = null;
		draft = saved?.draft ?? { ...videoDefaults };
		frames = noFrames();
		frameStatus = "";
		reviewOnly = null;
		extensionSelected = false;
		attempt = null;
		clearReview();
		prefillNotice = message;
		disconnected = saved ? (data.disconnected ?? null) : null;
	},
);
// Keep the prompt and any compatible setting. Apply the target's defaults to the rest.
/** Changing a derived operation starts its options and media fields afresh. */
function chooseDerived(provider: QueueKey["provider"], model: string, chosen: VideoQueueOperation) {
	derivedRow =
		composerRows.find(
			({ key }) => key.provider === provider && key.model === model && key.operation === chosen,
		) ?? null;
	if (derivedRow) derivedOptions = createDerivedVideoDraft(derivedRow).options;
	ratioSource = "default";
	referenceFiles = [null];
	referenceType = "image";
	referenceVideo = "";
	derivedReferences = derivedRow?.references
		? Array.from({ length: derivedRow.references.min }, () => "")
		: [];
	derivedFrames = { start: "", end: "" };
	derivedFrameFiles = { start: null, end: null };
}
/**
 * The operations the composer offers for the current model: a shipped model's own modes and its
 * derived frame operations, or a derived model's queued operations (G8).
 */
const currentModel = $derived(derivedRow?.key.model ?? operation.key.model);
const extensionOperation = "video-extension";
const extensionLabel = "Extend video";
const extensionHold = $derived(
	data.extensionHolds.find(
		(row) =>
			row.provider === (reviewOnly?.provider ?? provider) &&
			row.model === (reviewOnly?.model ?? currentModel),
	),
);
const extensionOnly = $derived(
	reviewOnly?.operations.length === 1 && reviewOnly.operations[0] === extensionOperation,
);
const extensionReview = $derived(extensionSelected || extensionOnly ? extensionHold : undefined);
const heldReview = $derived(extensionReview ?? reviewOnly);
const firstFrame = $derived(data.firstFrameGuidance.get(reviewOnly?.model ?? currentModel));
const reviewOnlyFraming = $derived(
	reviewOnly?.provider === "poyo" ? firstFrame?.reviewDetail : undefined,
);
const queueOperationChoices = $derived([
	...(derivedRow && (!poyo || !shippedPoyo.has(derivedRow.key.model))
		? []
		: modes.map((mode) => ({ value: mode.key.operation as string, label: mode.label }))),
	...derivedOperationsOf(provider, currentModel).map((value) => ({
		value,
		label: operationNames[value],
	})),
	...(data.flashEditAvailable &&
	provider === flashEditOperation.key.provider &&
	currentModel === flashEditOperation.key.model
		? [{ value: flashEditOperation.key.operation, label: flashEditOperation.label }]
		: []),
]);
const operationChoices = $derived([
	...(reviewOnly
		? extensionHold && !extensionOnly
			? [{ value: "", label: "Model overview" }]
			: []
		: queueOperationChoices),
	...(extensionHold && !extensionOnly
		? [{ value: extensionOperation, label: extensionLabel }]
		: []),
]);
const composerOperation = $derived(derivedRow?.key.operation ?? operation.key.operation);
const selectedOperation = $derived(
	extensionReview ? extensionOperation : reviewOnly ? "" : composerOperation,
);
function chooseOperation(value: string) {
	if (pending) return;
	extensionSelected = value === extensionOperation;
	if (extensionSelected || reviewOnly || value === composerOperation) return edit();
	frameStatus = "";
	if (
		data.flashEditAvailable &&
		provider === flashEditOperation.key.provider &&
		currentModel === flashEditOperation.key.model &&
		value === flashEditOperation.key.operation
	) {
		if (!flashEdit) {
			derivedRow = null;
			operation = flashEditOperation;
			frames = noFrames();
			draft = { ...videoDefaults, prompt: draft.prompt };
			edit();
		}
		return;
	}
	const shippedMode =
		!derivedRow || (poyo && shippedPoyo.has(derivedRow.key.model))
			? find(operation.key.model, value, operation.key.provider)
			: undefined;
	if (shippedMode) {
		derivedRow = null;
		if (shippedMode !== operation) switchMode(value);
		else edit();
		return;
	}
	chooseDerived(provider, currentModel, value as VideoQueueOperation);
	edit();
}
function switchModel(id: string) {
	frameStatus = "";
	extensionSelected = false;
	const selected = parsePickerToken(id);
	const selectedProvider = selected?.provider ?? "poyo";
	const selectedModel = selected?.model ?? id;
	reviewOnly =
		data.reviewOnlyVideoRows.find(
			(row) => row.provider === selectedProvider && row.model === selectedModel,
		) ?? null;
	const queued = data.queueVideoModels.find(
		(row) => row.provider === selectedProvider && row.model === selectedModel,
	);
	derivedRow = null;
	if (queued) {
		const [first] = derivedOperationsOf(queued.provider, queued.model);
		if (first) chooseDerived(queued.provider, queued.model, first);
	}
	if (reviewOnly || derivedRow) return edit();
	const target = find(selectedModel, undefined, selected?.provider);
	// The current model, back from a Review-only or derived row, keeps its operation, frames and
	// settings; the Review of the row it leaves never carries over.
	if (
		!target ||
		(target.key.model === operation.key.model && target.key.provider === operation.key.provider)
	)
		return edit();
	operation = target;
	frames = noFrames();
	const next = controls(target);
	draft = {
		prompt: draft.prompt,
		aspect_ratio: next.ratios.includes(draft.aspect_ratio)
			? draft.aspect_ratio
			: String(next.defaults.aspect_ratio),
		duration: next.durations.includes(draft.duration)
			? draft.duration
			: Number(next.defaults.duration),
		resolution: next.resolutions.includes(draft.resolution)
			? draft.resolution
			: String(next.defaults.resolution),
		generate_audio: videoDefaults.generate_audio,
	};
	edit();
}
function requestDraft() {
	if (roles.length) {
		const { prompt, duration, resolution, generate_audio } = draft;
		const slots = roles.map((role) => ({ role, url: frames[role] }));
		if (editing) return { prompt, resolution, generate_audio, frames: slots };
		return { prompt, duration, resolution, generate_audio, frames: slots };
	}
	if (current.audio) return draft;
	const { prompt, duration, resolution, aspect_ratio } = draft;
	return { prompt, duration, resolution, aspect_ratio };
}
// An expired estimate withdraws consent and needs a fresh Review.
$effect(() => {
	const expiresAt = reviewPriceExpiry(reviewed?.quote);
	if (!reviewed || expiresAt === undefined) return;
	const watch = watchReviewExpiry(expiresAt, (time) => {
		if (time < expiresAt) return;
		reviewed = null;
		acceptTerms = false;
		acceptTransfer = false;
		acceptChargeRisk = false;
		// An interrupted Queue may already be claimed; its retry is the safe next step.
		notice = attempt
			? "The reviewed rates expired. Retry the interrupted request or check Jobs before reviewing again."
			: "The reviewed rates expired. Review the request again before queuing.";
	});
	window.addEventListener("focus", watch.refresh);
	document.addEventListener("visibilitychange", watch.refresh);
	return () => {
		watch.stop();
		window.removeEventListener("focus", watch.refresh);
		document.removeEventListener("visibilitychange", watch.refresh);
	};
});
type DerivedWording = {
	samePath: string;
	routing?: string;
	d4: string[];
	save: string | null;
	output: string;
	access: string;
	framing: string | null;
	references: string[] | null;
	scalarOptions?: string[];
	price: string | null;
	acceptance?: string;
	terms?: string;
	evidence?: { url: string; date: string; title?: string };
};
/**
 * A Review as this page shows it. A derived Review states its wording as disclosures, and a
 * closed-absent row's acknowledgement becomes its own checkbox.
 */
function shown(
	result: NonNullable<typeof reviewed> & {
		wording?: DerivedWording;
		requiresAcknowledgement?: boolean;
		uploadDisclosure?: string[];
	},
) {
	if (!result.wording) return result;
	const {
		samePath,
		routing,
		d4,
		save,
		output,
		access,
		framing,
		references,
		scalarOptions,
		price,
		acceptance,
		terms,
		evidence,
	} = result.wording;
	// A local-frame Review (G8c) adds its upload disclosure after the frame statement.
	const uploads = result.uploadDisclosure ?? [];
	const [acknowledgement, ...rest] = result.requiresAcknowledgement ? d4 : [undefined, ...d4];
	return {
		...result,
		// A frame row's Review names each frame by role and host (G8).
		frames: result.frames ?? [],
		access: result.access,
		acknowledgement,
		// A reference request states its frame expectation, order and hint after the frame statement,
		// and its unknown-price reason beside the consent (G8b).
		price,
		acceptance,
		terms,
		evidence,
		disclosures: [
			samePath,
			routing,
			...rest,
			framing,
			...(references ?? []),
			...(scalarOptions ?? []),
			...uploads,
			save,
			output,
			result.access ? null : access,
		].filter((part): part is string => !!part),
	};
}
const uploadsWord = (count: number) => `${count} upload${count === 1 ? "" : "s"}`;
/** A frame file body sends staged frames, so it goes to the file routes (G8c). */
const sendsFiles = (body: string) => {
	const draft = (JSON.parse(body) as { draft?: { frames?: unknown[]; references?: unknown[] } })
		.draft;
	return (draft?.frames ?? draft?.references ?? []).some(
		(slot) => !!slot && typeof slot === "object" && (slot as { kind?: unknown }).kind === "file",
	);
};
/**
 * A file-route answer that sent nothing: the Review, its consent and any interrupted request's
 * Retry stay (G8c). `closing` answers before any lookup, so it proves nothing about an earlier
 * request, and shutting down discards the staged copies, so a Queue reviews again after it.
 */
function frameHold(
	status: number,
	answer: Record<string, unknown> | null,
	queue: boolean,
	retry: boolean,
) {
	const again = retry ? "Retry" : queue ? "Queue this Review again" : "Review again";
	if (status === 409 && answer?.error === "cooldown") {
		// Rounded up to the second; a time no date can hold reads as "shortly".
		const until =
			typeof answer.until === "number" && Number.isFinite(answer.until)
				? new Date(Math.ceil(answer.until / 1000) * 1000)
				: null;
		const valid = until && Number.isFinite(until.getTime()) ? until : null;
		return `Nothing sent. The upload window is full or a provider cooldown is active. ${again}${valid ? ` after ${utcTime(valid.getTime())}` : " shortly"}.`;
	}
	if (status !== 503) return null;
	if (answer?.error === "busy")
		return `Upload busy · nothing sent. ${again} when another upload finishes.`;
	if (answer?.error === "unavailable")
		return `${queue ? "Queue" : "Review"} is unavailable. Nothing was sent. Check the provider connection and try again.`;
	if (answer?.error === "closing")
		return retry
			? "Siluet is shutting down · this Retry sent nothing. Check Jobs after it restarts, or Retry then."
			: "Siluet is shutting down · nothing sent. Review again after it restarts.";
	return null;
}
/** Local file slots' lowercase names: frames by role, else "reference image k". */
const localSlotNames = (positions: readonly number[]) =>
	labelList(
		positions,
		{ frames: derivedRow?.frames?.map(({ role }) => role) ?? [] },
		localReferences ? "reference image" : "reference",
	);
/** What a local-frame Review or Queue refusal tells the creator, or null for the shared paths. */
function frameRefusal(status: number, answer: Record<string, unknown> | null) {
	if (!answer || !derivedRow) return null;
	if (status === 400 && answer.error === "frame-shape") {
		const { tier, width, height } = answer;
		if (typeof tier !== "string" || typeof width !== "number" || typeof height !== "number")
			return null;
		if (derivedRow.key.provider === "toapis")
			return `The Starting frame is ${width} × ${height} px. Choose a file with an aspect ratio between 2:5 and 5:2.`;
		const { model, operation } = derivedRow.key;
		const shape =
			operation === "first-frame-to-video"
				? data.firstFrameGuidance.get(model)?.shapeLimits.get(tier.toLowerCase())
				: undefined;
		return frameShapeRefusal(tier, width, height, offeredTiers(derivedRow), shape);
	}
	if (status === 400 && answer.error === "combined-media") return h3CombinedMediaMessage;
	if (status === 413) {
		if (localWav)
			return "The WAV to upload exceeds 15 MB. Attach a smaller file or turn on metadata removal in Settings.";
		if (localReferences)
			return `Reference image ${answer.position} exceeds Siluet's 10,000,000-byte prepared-file limit. Choose a smaller JPEG or PNG.`;
		return derivedRow.key.provider === "toapis"
			? "The Starting frame exceeds ToAPIs’ 30 MB upload limit. Choose a smaller file."
			: frameLimitMessage(answer, derivedRow.key.model);
	}
	if (status === 409 && answer.error === "stale" && Array.isArray(answer.positions)) {
		const positions = answer.positions.filter((position): position is number =>
			Number.isSafeInteger(position),
		);
		localCopies.renew(positions);
		const frames = localSlotNames(positions);
		return `Siluet is preparing the ${frames} again. Review the request again when ${positions.length === 1 ? "it is" : "they are"} ready.`;
	}
	if (status === 400 && typeof answer.reason === "string")
		return "This model does not take local frames yet. Use public links instead.";
	return null;
}
const stageSlot = (index: number, queue: boolean) => ({
	kind: "file",
	stage:
		(queue && reviewed?.files?.find(({ position }) => position === index + 1)?.stage) ||
		localCopies.at(index + 1)?.stage,
});
async function act(queue: boolean, replay?: string) {
	if (pending || heldReview) return;
	const acknowledged = !reviewed?.acknowledgement || acknowledgedToken === reviewed.token;
	if (
		replay === undefined &&
		(promptError ||
			frameError ||
			(derivedRow && derivedError) ||
			(queue && (!reviewed || flashTermsMissing || !acceptedReview || !acknowledged)) ||
			(queue && !!reviewed?.terms && !acceptTransfer) ||
			(usesFiles && !filesReady))
	)
		return;
	cancelPrefill();
	pending = true;
	const body =
		replay ??
		JSON.stringify(
			derivedRow
				? {
						draft: {
							model: derivedRow.key.model,
							operation: derivedRow.key.operation,
							prompt: draft.prompt,
							options: derivedOptions,
							...(derivedRow.frames && {
								// A local frame sends its staged copy: the reviewed one on Queue (G8c).
								frames: derivedRow.frames.map(({ role }, index) => {
									if (!frameFiles[index]) return derivedFrames[role] ?? "";
									return stageSlot(index, queue);
								}),
							}),
							...(guidance
								? { referenceVideo }
								: derivedRow.references && {
										references: derivedReferences.map((url, index) =>
											localReferenceFiles && referenceFiles[index] ? stageSlot(index, queue) : url,
										),
									}),
						},
						operationKey: derivedRow.key,
						count: 1,
						retryLimit: 0,
						acceptUnknown: queue && acceptTerms && reviewed?.quote.status === "unknown",
						// G8d's charge-risk acceptance replaces the Save acceptance a local frame sends.
						...(queue &&
							usesFiles &&
							(reviewed?.chargeRisk ? acceptChargeRisk : acceptTerms) && { acceptTerms: true }),
						...(queue && reviewed?.terms && acceptTransfer && { acceptTerms: true }),
						...(queue && { token: reviewed?.token }),
						...(queue && reviewed?.acknowledgement && { acknowledgeD4: true }),
					}
				: {
						draft: requestDraft(),
						operationKey: operation.key,
						count: 1,
						retryLimit: 0,
						acceptTerms: flashEdit ? queue && acceptTransfer : acceptTerms,
						...(flashEdit && { acceptUnknown: queue && acceptTerms }),
						...(queue && { token: reviewed?.token }),
					},
		);
	try {
		const files = sendsFiles(body);
		const route = files
			? queue
				? "/video/file-queue"
				: "/video/file-review"
			: queue
				? "/video/queue"
				: "/video/review";
		const response = await fetch(route, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body,
		});
		if (!response.ok && files) {
			const answer = await response
				.clone()
				.json()
				.catch(() => null);
			const hold = frameHold(response.status, answer, queue, body === attempt);
			if (hold) {
				notice = hold;
				return;
			}
			const message = frameRefusal(response.status, answer);
			if (message) {
				if (body === attempt) attempt = null;
				reviewed = null;
				acceptTerms = false;
				acceptTransfer = false;
				acceptChargeRisk = false;
				notice = message;
				return;
			}
		}
		if (!response.ok) {
			if (queue && response.status === 429) {
				const result = await response.json();
				if (result.error === "cooldown" && Number.isFinite(result.until)) {
					notice = `Nothing sent. Provider cooldown until ${new Date(result.until).toISOString()}. Retry this reviewed request after that time.`;
					return;
				}
			}
			// Shutting down claims nothing, so an earlier interrupted request's Retry stays.
			if (queue && response.status === 503) {
				const answer = await response
					.clone()
					.json()
					.catch(() => null);
				const hold = answer?.error === "closing" && frameHold(503, answer, queue, body === attempt);
				if (hold) {
					notice = hold;
					return;
				}
			}
			if (queue && response.status >= 500) throw new Error("Queue interrupted.");
			// Only the Queue service's own refusal proves that a token was never claimed.
			// A session, origin or size refusal comes before the token is looked up.
			const refusal = queue ? await response.json().catch(() => null) : null;
			const unclaimed = refusal?.error === "stale" || refusal?.error === "invalid";
			if (replay !== undefined) {
				if (!unclaimed) {
					notice =
						"The retry could not be confirmed. Sign in again if needed, then check Jobs before queuing.";
					return;
				}
				attempt = null;
				// A newer Review keeps its consent; the refused one does not.
				if (JSON.parse(replay).token !== reviewed?.token) {
					notice = "The interrupted request was never queued. Nothing was sent.";
					return;
				}
				clearReview();
				notice =
					"The interrupted request was never queued. Nothing was sent. Review the request again before queuing.";
				return;
			}
			if (unclaimed && body === attempt) attempt = null;
			// A stale refusal carries a fresh Review; its terms need consent again.
			if (refusal?.error === "stale" && refusal.review?.token) {
				reviewed = shown(refusal.review);
				acceptTerms = false;
				acceptTransfer = false;
				acceptChargeRisk = false;
				acknowledgedToken = null;
				notice = "The terms changed. Check the updated Review before queuing.";
				return;
			}
			clearReview();
			notice = "Review the current request and its terms again.";
			return;
		}
		const result = await response.json();
		if (queue) {
			activityPoller().nudge();
			await goto(`/jobs#job-${encodeURIComponent(result.jobId)}`);
		} else {
			// A copy prepared again while Review was in flight makes this answer stale.
			const replaced = (result.files ?? []).flatMap(
				({ position, stage }: { position: number; stage?: { handle?: unknown } }) =>
					stage?.handle === localCopies.at(position)?.stage?.handle ? [] : [position],
			);
			if (replaced.length) {
				clearReview();
				notice = `${capitalised(localSlotNames(replaced))} ${replaced.length === 1 ? "was" : "were"} prepared again. Review the request again.`;
				return;
			}
			reviewed = shown(result);
			acceptTransfer = false;
			// Review moved each reviewed copy's idle deadline on the server.
			const serverNow = Date.parse(response.headers.get("date") ?? "") || Date.now();
			for (const { position, stage } of result.files ?? [])
				if (typeof stage?.deadline === "number")
					localCopies.at(position)?.extend(stage.deadline, serverNow);
			acceptTerms = false;
			acceptChargeRisk = false;
			acknowledgedToken = null;
			notice = "Request reviewed.";
		}
	} catch {
		if (queue) attempt = body;
		notice = queue
			? "The Queue response was interrupted. Retry the same reviewed request or check Jobs."
			: "Review is unavailable. Try again.";
	} finally {
		pending = false;
	}
}
const columns = css({
	display: "grid",
	gap: "1rem",
	alignItems: "start",
	gridTemplateColumns: "minmax(0,1fr)",
	"@media(min-width: 980px)": { gridTemplateColumns: "minmax(0,1.25fr) minmax(0,1fr)" },
});
const frame = css({
	marginInline: "auto",
	width: "min(100%,var(--frame-width))",
	maxHeight: "14rem",
	border: "1px solid {colors.line}",
	background: "canvas",
	display: "grid",
	placeItems: "center",
	color: "muted",
	borderRadius: "6px",
});
</script>
<svelte:head><title>Video Studio · Siluet</title></svelte:head>
<h1>Video Studio</h1>
{#if prefillNotice}
	<p class={requestHelp} role="status">{prefillNotice}</p>
{/if}
<div class={columns}>
	<form
		class={style.panel}
		oninput={edit}
		onchangecapture={cancelPrefill}
		onsubmit={(e) => {
			e.preventDefault();
			if (pendingWav && !derivedError && !promptError && referenceFiles[1]) {
				cancelPrefill();
				reviewWhenReady = referenceFiles[1];
				notice = "Review will open when the WAV is ready.";
			} else void act(false);
		}}
	>
		<header>
			<label class={requestField}
				><span class={requestLabel}>Video model and provider</span>
				<select
					class={requestControl}
					value={(reviewOnly && derivedPickerValue(reviewOnly.provider, reviewOnly.model)) ??
						(derivedRow
							? derivedPickerValue(derivedRow.key.provider, derivedRow.key.model)
							: flashEdit
								? derivedPickerValue(operation.key.provider, operation.key.model)
								: operation.key.model)}
					disabled={pending}
					onchange={(event) => switchModel(event.currentTarget.value)}
				>
					{#each data.routes as family (family.label)}
						<optgroup label={family.label}>
							{#each family.routes as route (route.id)}
								<option value={route.id} disabled={!!route.reason}>
									{route.label}{route.reason ? ` (${route.reason})` : ""}
								</option>
							{/each}
						</optgroup>
					{/each}
					{#each queueProviders as id (id)}
						<optgroup label={`${reviewOnlyFamily("video", id)} · Queue`}>
							{#each data.queueVideoModels.filter((row) => row.provider === id) as row (row.model)}
								<option value={derivedPickerValue(id, row.model)}>
									{videoRowLabel(row.model)}
								</option>
							{/each}
						</optgroup>
					{/each}
					{#each reviewOnlyGroups(data.reviewOnlyVideoRows) as group (group.provider)}
						<optgroup label={reviewOnlyFamily("video", group.provider)}>
							{#each group.rows as row (row.model)}
								<option value={derivedPickerValue(group.provider, row.model)}>
									{row.model} (Review only: {row.reason})
								</option>
							{/each}
						</optgroup>
					{/each}
				</select></label
			>
			<p class={style.note}>
				{reviewOnly
					? reviewOnlyFamily(reviewOnly.media, reviewOnly.provider)
					: derivedRow || flashEdit
						? reviewOnlyFamily("video", provider)
						: model?.family}
			</p>
			<h2 class={style.heading}>
				{reviewOnly
					? `${reviewOnly.model} · ${providerName(reviewOnly.provider)}`
					: derivedRow
						? `${derivedRow.key.model} · ${providerName(provider)}`
						: title}
			</h2>
			{#if operationChoices.length > 1}
				<!-- A shipped model's modes beside its derived frame operations, or a derived model's queued operations (G8). -->
				<fieldset class={requestFieldset} disabled={pending}>
					<legend class={requestLegend}>Operation</legend>
					<div class={style.actions}>
						{#each operationChoices as choice (choice.value)}
							<label
								><input
									type="radio"
									name="operation"
									value={choice.value}
									checked={choice.value === selectedOperation}
									onchange={() => chooseOperation(choice.value)}
								>
								{choice.label}</label
							>
						{/each}
					</div>
				</fieldset>
			{:else if !heldReview}
				<p>{derivedRow ? operationNames[derivedRow.key.operation] : operation.label}</p>
			{/if}
		</header>
		{#if !heldReview}
			<fieldset
				disabled={pending}
				class={cx(requestFieldset, css({ display: "grid", gap: "1rem" }))}
			>
				<label class={requestField}
					><span class={requestLabel}>Prompt</span
					><textarea
						autocomplete="off"
						rows="4"
						class={requestControl}
						required={!derivedRow?.prompt.optional}
						bind:value={draft.prompt}
						aria-describedby="prompt-help"
						aria-invalid={!!promptError && !!draft.prompt}
					></textarea></label
				>
				<p class={style.note} id="prompt-help">
					{promptError || `${size.used} of ${size.of.toLocaleString("en-US")} ${size.unit}`}
					{#if guidance}
						{wanIntentWarning}
					{/if}
				</p>
				{#if derivedRow}
					<!-- A fresh component per row, so a reset announced on one row never returns with it. -->
					{#key `${pickerToken(derivedRow.key)} ${derivedRow.key.operation}`}
						{#if derivedRow.frames}
							<PoyoFrameFields
								onchange={edit}
								roles={frameRoleNames(derivedRow)}
								bind:values={derivedFrames}
								bind:files={derivedFrameFiles}
								errors={derivedFrameErrors}
								labels={poyoFrameLabels}
								hints={derivedToapisFrames
									? { start: miniFrameHint, end: miniFrameHint }
									: { start: poyoFrameHint, end: poyoFrameHint }}
								note={derivedToapisFrames
									? "ToAPIs does not say whether the selected ratio or the starting frame sets the clip's shape."
									: poyoFrameNote(derivedRow)}
								copies={localCopies}
								local={!!derivedRow.localFrames}
								limitNote={derivedRow.localFrames ? localFrameLimit : ""}
							/>
						{/if}
						{#if canGuide}
							<label class={requestField}
								><span class={requestLabel}>Reference type</span>
								<select class={requestControl} bind:value={referenceType} onchange={edit}>
									<option value="image">Reference images</option>
									<option value="video">Reference video</option>
								</select></label
							>
						{/if}
						{#if guidance}
							<label class={requestField}
								><span class={requestLabel}>Reference video</span>
								<input
									type="text"
									inputmode="url"
									autocomplete="off"
									spellcheck="false"
									class={requestControl}
									required
									bind:value={referenceVideo}
									aria-describedby="wan-clip"
									aria-invalid={!!referenceVideo && !!derivedErrors.referenceVideo}
								>
							</label>
							<p class={style.note} id="wan-clip">
								Queue sends the full video link to Poyo.ai.
								{(referenceVideo && derivedErrors.referenceVideo) || wanClipLimits}
							</p>
						{:else if derivedRow.references}
							<VideoReferenceFields
								references={derivedRow.references}
								kind={seedanceReferences}
								bind:values={derivedReferences}
								bind:files={referenceFiles}
								copies={localReferenceFiles ? localCopies : undefined}
								{localWav}
								errors={derivedErrors}
								onchange={edit}
							/>
						{/if}
						<DerivedVideoFields
							{guidance}
							onchange={edit}
							row={derivedRow}
							bind:options={derivedOptions}
							bind:ratioSource
							input={(derivedRow.frames && (!derivedToapisFrames || !usesFiles)) || localReferences
								? startInput
								: undefined}
							role={localReferences ? "reference image 1" : "the starting frame"}
							errors={derivedErrors}
						/>
					{/key}
				{:else if roles.length}
					<KeyframeFields
						{roles}
						bind:values={frames}
						errors={frameErrors}
						labels={frameLabels}
						hints={{
							...imageFrameHints,
							reference_video: flashEdit
								? data.sourceEditCopy.flashHint
								: data.sourceEditCopy.regularHint,
						}}
						note={flashEdit
							? "Edit length follows the source clip. ToAPIs chooses the framing."
							: roles.includes("reference_video")
								? "Edit length and framing follow the source clip."
								: "Framing follows the starting frame."}
					/>
				{:else}
					<fieldset class={requestFieldset}>
						<legend class={requestLegend}>Aspect ratio</legend>
						<div class={style.actions}>
							{#each current.ratios as ratio (ratio)}
								<label
									><input
										type="radio"
										name="ratio"
										value={ratio}
										disabled={!offersCell(current.cells, { ...draft, aspect_ratio: ratio })}
										bind:group={draft.aspect_ratio}
										onchange={() => (frameStatus = "")}
									>
									{ratio}</label
								>
							{/each}
						</div>
					</fieldset>
					<div
						class={frame}
						style:--frame-width={`${14 * Math.min(1, edges[0] / edges[1])}rem`}
						style:aspect-ratio={draft.aspect_ratio.replace(":", "/")}
					>
						Framing · {draft.aspect_ratio}
					</div>
				{/if}
				{#if !derivedRow}
					<div class={requestFields}>
						{#if !editing}
							<label class={requestField}
								>Duration (seconds)<select class={requestControl} bind:value={draft.duration}>
									{#each current.durations as s (s)}
										<option value={s}>{s}</option>
									{/each}
								</select></label
							>
						{/if}
						<label class={requestField}
							>Resolution<select
								class={requestControl}
								bind:value={draft.resolution}
								onchange={() => (frameStatus = "")}
							>
								{#each current.resolutions as resolution (resolution)}
									<option>{resolution}</option>
								{/each}
							</select></label
						>
					</div>
					<p class={[requestHelp, css({ _empty: { position: "absolute" } })]} role="status">
						{frameStatus}
					</p>
				{/if}
				{#if current.audio && !derivedRow}
					<details>
						<summary>Advanced options</summary>
						<label
							><input type="checkbox" bind:checked={draft.generate_audio}> Generate audio</label
						>
					</details>
				{/if}
				<button
					type="submit"
					class={primaryButton}
					disabled={!!promptError ||
						!!frameError ||
						(!!derivedRow && !!derivedError) ||
						(usesFiles && !filesReady && !pendingWav) ||
						!!reviewWhenReady}
					aria-describedby={[
						"prompt-help",
						...(derivedRow
							? frameRoleNames(derivedRow).map((role) => `${role}-help`)
							: roles.map((role) => `${role}-help`)),
						...(guidance
							? ["wan-clip"]
							: derivedRow?.references
								? referenceHelpIds(derivedReferences.length)
								: []),
					].join(" ")}
				>
					{pendingWav ? "Review when ready" : "Review request"}
				</button>
				{#if reviewWhenReady}
					<button type="button" class={referenceAction} onclick={clearReview}>Cancel review</button>
				{/if}
			</fieldset>
		{/if}
	</form>
	{#if heldReview}
		<ReviewOnlyPanel
			row={heldReview}
			headingId="video-review"
			title="Review"
			detail={extensionReview ? undefined : reviewOnlyFraming}
			heldOperation={extensionReview ? extensionLabel : undefined}
		/>
	{:else}
		<section class={style.panel} aria-labelledby="video-review">
			<h2 class={style.heading} id="video-review">Review</h2>
			<p role="status">{notice}</p>
			{#if poyo && firstFrame?.hold}
				<p class={style.note}>Animate a still is Review only. {firstFrame.hold}.</p>
			{/if}
			{#if attempt}
				<p id="queue-retry">
					Retry sends the same Queue request. If it was already accepted, Retry opens the original
					job.
				</p>
				<button
					type="button"
					class={primaryButton}
					disabled={pending}
					aria-describedby="queue-retry"
					onclick={() => act(true, attempt ?? undefined)}
				>
					Retry the interrupted request
				</button>
			{/if}
			{#if reviewed}
				<p>
					{derivedRow
						? `${operationNames[derivedRow.key.operation]} · ${videoRowLabel(derivedRow.key.model)} · ${providerName(provider)}`
						: `${operation.label} · ${title}${poyo ? "" : " · MP4"}`}
				</p>
				{#if reviewed.uploads}
					<p id="video-uploads">
						{uploadsWord(reviewed.uploads)}, then 1 potentially billable video generation
					</p>
				{:else}
					<p>1 potentially billable submission</p>
				{/if}
				{#if reviewed.frames.length}
					<p>
						One clip, zero retries,
						{reviewed.uploads ? uploadsWord(reviewed.uploads) : "zero uploads"}
					</p>
					<ul
						class={cx(style.mediaList, style.detail)}
						aria-label={editing ? "Source clip" : "Frames"}
					>
						{#each reviewed.frames as frame (frame)}
							<li>{frame}</li>
						{/each}
					</ul>
				{/if}
				{#if reviewed.references?.length}
					<ul
						class={cx(style.mediaList, style.detail)}
						aria-label={guidance
							? "Reference video"
							: seedanceReferences === "video"
								? reviewed.references.length === 1
									? "Video reference"
									: "Video references"
								: seedanceReferences === "image-audio"
									? "Reference image and audio"
									: "Reference images"}
					>
						{#each reviewed.references as reference (reference)}
							<li>{reference}</li>
						{/each}
					</ul>
				{/if}
				{#if reviewed.quote.status !== "unknown" && reviewed.quote.unit === "poyo_credit"}
					{@const priceLabel = reviewed.quote.status === "maximum" ? "At most" : "Estimated"}
					<p>
						{priceLabel} {reviewed.quote.perRequest} Poyo.ai credits ·
						<a
							href={`https://github.com/PoyoAPI/poyo-devtools/blob/${reviewed.quote.revision}/artifacts/capability-catalog.json`}
							rel="noreferrer"
							>Public catalog, {reviewed.quote.sourceDate.slice(0, 10)}</a
						>
					</p>
					<p class={style.note}>
						Public list rates can differ from the charge on your account. Task credits and wallet
						changes appear in Jobs.
					</p>
				{:else if reviewed.quote.status === "known" && reviewed.quote.unit === "toapis_credit"}
					<p>
						Estimated ${reviewed.quote.usd.perRequest} USD · approximately
						{reviewed.quote.perRequest}
						ToAPIs credits ·
						<a href={reviewed.quote.source.url} rel="noreferrer">
							ToAPIs, {reviewed.quote.sourceDate.slice(0, 10)}
						</a>
					</p>
				{:else if reviewed.quote.status === "unknown"}
					<p>Total unknown. {reviewPriceReason(reviewed.quote)}</p>
					{#if reviewed.quote.advertisedSecondRate}
						{@const rate = reviewed.quote.advertisedSecondRate}
						<p>
							Public rate · {rate.credits} credits per billed second ·
							<a
								href={`https://github.com/PoyoAPI/poyo-devtools/blob/${rate.revision}/artifacts/capability-catalog.json`}
								rel="noreferrer"
								>Poyo.ai, {rate.sourceDate.slice(0, 10)}</a
							>
							· Rate expires
							<time datetime={rate.expiresAt}>{utcTime(Date.parse(rate.expiresAt))}</time>
						</p>
					{/if}
					{#if reviewed.quote.advertisedUnitRate}
						{@const rate = reviewed.quote.advertisedUnitRate}
						<p>
							Public rate · ${rate.usd} per million total tokens
							{#if seedanceReferences && rate.approximateCredits}
								(≈{rate.approximateCredits} ToAPIs credits)
							{/if}
							·
							<a href={rate.source.url} rel="noreferrer">ToAPIs, {rate.sourceDate.slice(0, 10)}</a>
							· Rate expires
							<time datetime={rate.expiresAt}>{utcTime(Date.parse(rate.expiresAt))}</time>
						</p>
					{/if}
				{/if}
				<details>
					<summary>Outgoing request</summary>
					{#if reviewed.uploads}
						{@const uploadEndpoint = reviewed.uploadEndpoint ?? fileUploadRoutes[provider]}
						<p>
							{uploadsWord(reviewed.uploads)} · {`POST ${uploadEndpoint}`}
							{reviewed.uploads > 1
								? reviewed.chargeRisk
									? " · in reference order"
									: " · starting frame first"
								: ""}
						</p>
						<p>Video generation</p>
					{/if}
					<p>{(derivedRow ?? operation).key.route}</p>
					<pre class={cx(style.json, style.wire)}>{JSON.stringify(reviewed.preview, null, 2)}</pre>
				</details>
				{#if reviewed.evidence}
					<p class={style.note}>
						<a href={reviewed.evidence.url} rel="noreferrer">
							{reviewed.evidence.title ?? "Seedance 2 API reference"} · {reviewed.evidence.date}
						</a>
					</p>
				{/if}
				<ul class={style.disclosure}>
					{#each reviewed.disclosures as disclosure (disclosure)}
						<li>{disclosure}</li>
					{/each}
				</ul>
				{#if reviewed.access}
					<div class={style.actions}>
						<p id="video-access">{reviewed.access.text}</p>
						<button
							type="button"
							class={studioButton({ appearance: "secondary" })}
							disabled={pending || checking}
							aria-label={checking
								? "Checking: ToAPIs model access"
								: "Check again: ToAPIs model access"}
							aria-describedby="video-access"
							onclick={checkAgain}
						>
							{checking ? "Checking…" : "Check again"}
						</button>
					</div>
				{/if}
				<div id="queue-terms">
					{#each visibleBlockers as blocker (blocker)}
						<p>{blocker}</p>
					{/each}
					{#if reviewed.acknowledgement}
						<label
							><input
								type="checkbox"
								disabled={pending}
								checked={acknowledgedToken === reviewed.token}
								onchange={(event) =>
									(acknowledgedToken = event.currentTarget.checked
										? (reviewed?.token ?? null)
										: null)}
							>
							{reviewed.acknowledgement}</label
						>
					{/if}
					{#if reviewed.price}
						<p>{reviewed.price}</p>
					{/if}
					{#if reviewed.terms && !flashTermsMissing}
						<label
							><input type="checkbox" disabled={pending} bind:checked={acceptTransfer}>
							{reviewed.terms}</label
						>
					{/if}
					{#if reviewed.chargeRisk}
						<label
							><input type="checkbox" disabled={pending} bind:checked={acceptChargeRisk}>
							{reviewed.chargeRisk}
						</label>
						{#if reviewed.quote.status === "unknown"}
							<label
								><input type="checkbox" disabled={pending} bind:checked={acceptTerms}>
								I accept that the generation price is unknown.</label
							>
						{/if}
					{:else if !flashTermsMissing}
						<label
							><input type="checkbox" disabled={pending} bind:checked={acceptTerms}>
							{reviewed.quote.status === "known"
								? "I accept the estimate and Gallery Save limitations."
								: reviewed.quote.status === "maximum"
									? "I accept the maximum and Gallery Save limitations."
									: (reviewed.acceptance ??
										(editing
											? data.sourceEditCopy.regularAcceptance
											: unknownVideoPriceAcceptance))}</label
						>
					{/if}
				</div>
				{#if !flashTermsMissing}
					<button
						type="button"
						class={cx(primaryButton, style.queue)}
						disabled={pending ||
							!acceptedReview ||
							(!!reviewed.terms && !acceptTransfer) ||
							!!reviewed.blockers.length ||
							(!!reviewed.acknowledgement && acknowledgedToken !== reviewed.token)}
						aria-describedby={[
							reviewed.access ? "video-access" : null,
							reviewed.uploads ? "video-uploads" : null,
							"queue-terms",
						]
							.filter(Boolean)
							.join(" ")}
						onclick={() => act(true)}
					>
						Queue 1 request
					</button>
				{/if}
			{:else}
				<p>Review the prompt and settings before queuing one request.</p>
			{/if}
			<p class={style.note}>
				{disconnected === provider
					? `Connect ${providerName(provider)} to queue.`
					: derivedRow && poyo
						? `Poyo.ai confirms account access through your balance check. ${derivedRow.key.model} access for this key is unverified until Poyo.ai accepts a request.`
						: poyo
							? "Poyo.ai confirms account access through your balance check. H3 Max access for this key is unverified until Poyo.ai accepts a request."
							: !derivedRow && !flashEdit && poyoSeedance
								? poyoSeedance.queue?.length
									? `Poyo.ai Seedance 2.5 can queue ${poyoSeedanceModes}.${poyoSeedance.operations.length > poyoSeedance.queue.length ? ` Its other modes are Review only: ${poyoSeedance.reason}.` : ""}`
									: `Poyo.ai Seedance 2.5 is Review only: ${poyoSeedance.reason}.`
								: ""}
				<a href={`/settings/providers/${provider}`}>{providerName(provider)} settings</a>
			</p>
		</section>
	{/if}
</div>
