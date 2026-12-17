<script lang="ts">
import { onDestroy, tick, untrack } from "svelte";
import ReviewOnlyPanel from "#lib/components/media-catalog/ReviewOnlyPanel.svelte";
import BatchPlan from "#lib/components/studio/BatchPlan.svelte";
import {
	type Accepted,
	changedTerms,
	type Editor,
	matchesReview,
	reviewSlot,
	reviewSlots,
} from "#lib/components/studio/batch.ts";
import { type ClaimTarget, studioComposer } from "#lib/components/studio/composer.svelte.ts";
import { LocalCopies } from "#lib/components/studio/local-copy.svelte.ts";
import {
	requestControl,
	requestField,
	requestFields,
	requestFieldset,
	requestHelp,
	requestLabel,
	requestLegend,
} from "#lib/components/studio/request-styles.ts";
import * as style from "#lib/components/studio/review-styles.ts";
import DerivedVideoFields from "#lib/components/video-studio/DerivedVideoFields.svelte";
import {
	frameHold,
	frameRefusal,
	localSlotNames,
} from "#lib/components/video-studio/file-response.ts";
import KeyframeFields from "#lib/components/video-studio/KeyframeFields.svelte";
import Mp4Source from "#lib/components/video-studio/Mp4Source.svelte";
import { flashEditBlocked, overMiniDuration } from "#lib/components/video-studio/mp4.ts";
import PoyoFrameFields from "#lib/components/video-studio/PoyoFrameFields.svelte";
import {
	controls,
	findOperation,
	frameProblems,
	frameRoles,
	noFrames,
	type Operation,
	switchDraft,
} from "#lib/components/video-studio/released.ts";
import { shownReview, type VideoReview } from "#lib/components/video-studio/review.ts";
import { videoBody, videoEndpoint } from "#lib/components/video-studio/submission.ts";
import VideoReferenceFields, {
	referenceHelpIds,
} from "#lib/components/video-studio/VideoReferenceFields.svelte";
import VideoReviewFacts from "#lib/components/video-studio/VideoReviewFacts.svelte";
import { activityPoller } from "#lib/shared/activity/poller.ts";
import { fileUnavailableMessage, slotPlaceholder } from "#lib/shared/image-studio/file-edit.ts";
import { capitalised } from "#lib/shared/image-studio/references.ts";
import { reviewPriceExpiry, watchReviewExpiry } from "#lib/shared/image-studio/review-price.ts";
import { isFlashFrame } from "#lib/shared/media-catalog/flash-frames.ts";
import { isFrameOperation } from "#lib/shared/media-catalog/frame-roles.ts";
import { isGeminiOmniFrame } from "#lib/shared/media-catalog/gemini-omni.ts";
import { isHailuoFrame } from "#lib/shared/media-catalog/hailuo.ts";
import { isHappyHorseFrame } from "#lib/shared/media-catalog/happyhorse.ts";
import { isToapisHappyWanReference } from "#lib/shared/media-catalog/happywan-reference.ts";
import { isMagiKey } from "#lib/shared/media-catalog/magi.ts";
import {
	parsePickerToken,
	pickerToken,
	type ReviewOnlyRow,
	reviewOnlyFamily,
	reviewOnlyGroups,
	videoRowLabel,
} from "#lib/shared/media-catalog/picker-row.ts";
import { isHappyWanReference } from "#lib/shared/media-catalog/poyo-happywan.ts";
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
	seedanceEditOperation,
} from "#lib/shared/media-catalog/registry.ts";
import { isGrokFrame, isGrokReference } from "#lib/shared/media-catalog/toapis-grok-frames.ts";
import {
	expandToapisVideoComposerRows,
	expandVideoComposerRows,
} from "#lib/shared/media-catalog/video-cells-projection.ts";
import { isViduFrame } from "#lib/shared/media-catalog/vidu-frames.ts";
import {
	extensionMp4ProfileHeader,
	flashMp4ProfileHeader,
	miniMp4ProfileHeader,
} from "#lib/shared/media-staging/descriptor.ts";
import { consumePrefill } from "#lib/shared/prompts/consume-prefill.ts";
import { providerIds, providerNames } from "#lib/shared/providers/connections.ts";
import { offersCell } from "#lib/shared/video-studio/cells.ts";
import {
	checkVideoFields,
	createDerivedVideoDraft,
	frameErrorKey,
	rowPromptLimit,
} from "#lib/shared/video-studio/derived-video.ts";
import { isH3LocalReference } from "#lib/shared/video-studio/h3-local-references.ts";
import { frameLabels } from "#lib/shared/video-studio/keyframes.ts";
import { klingLink, klingReferenceKey } from "#lib/shared/video-studio/kling-references.ts";
import { poyoFrameLabels, poyoFrameNote } from "#lib/shared/video-studio/poyo-frames.ts";
import { referenceErrorKey } from "#lib/shared/video-studio/poyo-references.ts";
import { promptProblem, promptSize } from "#lib/shared/video-studio/prompt-limit.ts";
import { seedanceSeed, videoDefaults } from "#lib/shared/video-studio/seedance.ts";
import {
	type ExtensionModel,
	extensionTotals,
} from "#lib/shared/video-studio/seedance-extension.ts";
import { seedanceReferenceKind } from "#lib/shared/video-studio/seedance-references.ts";
import { unknownVideoPriceAcceptance } from "#lib/shared/video-studio/seedance-review.ts";
import { wanGuidance } from "#lib/shared/video-studio/wan-guidance.ts";
import { css, cx } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";

import { beforeNavigate } from "$app/navigation";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
// Raw: registry entries are compared by identity and never mutated.
let operation = $state.raw<Operation>(
	untrack(
		() =>
			findOperation(data.initialModel.model, undefined, data.initialModel.provider) ??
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
// One reference group per operation. Mini's videos use either links or files throughout.
let referenceType = $state("image");
let referenceVideo = $state("");
let referenceAudio = $state("");
let audioCount = $state(1);
// The first list holds the optional start. Each subsequent list holds one subject's ordered views.
let groups = $state<string[][]>([[]]);
const extra = $derived(
	derivedRow && sameQueueKey(derivedRow.key, klingReferenceKey)
		? {
				...(groups[0].length && { startImage: groups[0][0] }),
				...(groups.length > 1 && { subjects: groups.slice(1) }),
			}
		: undefined,
);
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
const localWav = $derived(seedanceReferences === "image-audio");
const canAttachVideos = $derived(data.localMiniMp4Qualified && seedanceReferences === "video");
const localVideo = $derived(canAttachVideos && referenceType === "files");
const localReferenceFiles = $derived(localReferences || localWav || localVideo);
let referenceFiles = $state<(File | null)[]>([null]);
const offersFlashEdit = $derived(data.flashEditAvailable || data.localFlashMp4Qualified);
const flashEdit = $derived(!derivedRow && operation === flashEditOperation);
// A Review-only derived row. Choosing it sets the shipped draft aside, so nothing can queue.
let reviewOnly = $state.raw<ReviewOnlyRow | null>(untrack(() => data.initialReviewOnly ?? null));
let extensionSelected = $state(false);
const provider = $derived(derivedRow?.key.provider ?? operation.key.provider);
const currentModel = $derived(derivedRow?.key.model ?? operation.key.model);
let requestedTotal = $state<number | null | undefined>();
let watermark = $state(false);
// Keep the original text so a fraction cannot round to a valid integer.
let seedText = $state("");
const seed = $derived(/^-?\d+$/.test(seedText) ? Number(seedText) : undefined);
const invalidSeed = $derived(seedText !== "" && !seedanceSeed(seed));
const extensionModel = $derived(
	data.mp4Hints.extension &&
		!reviewOnly &&
		provider === "toapis" &&
		(currentModel === "seedance-2-5" || currentModel === "seedance-2-5-flash")
		? currentModel
		: null,
);
const extending = $derived(extensionSelected && !!extensionModel);
const generatingSeedance = $derived(
	!derivedRow &&
		!reviewOnly &&
		!extending &&
		currentModel === "seedance-2-5" &&
		operation.mode !== "edit",
);
const localFlash = $derived(!extending && flashEdit && data.localFlashMp4Qualified);
const localMp4 = $derived(
	extending ||
		localFlash ||
		(data.localMp4Qualified && !derivedRow && operation === seedanceEditOperation),
);
let sourceFile = $state<File | null>(null);
// Flash edit and local extension have no link fallback, even before attachment or after removal.
const usesMp4 = $derived(extending || localFlash || (localMp4 && !!sourceFile));
const videoFiles = $derived({
	extending,
	derivedRow,
	usesMp4,
	localFlash,
	localVideo,
	localReferences,
	localWav,
	referenceCount: derivedReferences.length,
});
const localFiles = $derived(
	localMp4 ? [sourceFile] : localReferenceFiles ? referenceFiles : frameFiles,
);
const usesFiles = $derived(localFiles.some(Boolean));
const derivedReferenceValues = $derived(
	derivedReferences.map((value, index) =>
		localReferenceFiles && referenceFiles[index] ? slotPlaceholder(index + 1) : value,
	),
);
const localFrameLimit = $derived(
	localReferences
		? data.referenceHints.h3ReferenceFileLimits
		: derivedRow?.key.provider === "toapis"
			? data.frameHints.miniLimit
			: derivedRow
				? (data.frameHints.poyoUploads[derivedRow.key.model]?.note ?? "")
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
// Each operation stages only its own kind of file.
const localCopies = new LocalCopies(
	() => localFiles.map((file, index) => (file ? { key: index + 1, file } : null)),
	() => data.cleaning,
	() => (localWav || localMp4 || localVideo ? "" : localFrameLimit),
	() => (localMp4 || localVideo ? "video" : localWav ? "audio" : "image"),
	(): Record<string, string> =>
		extending && extensionModel
			? { [extensionMp4ProfileHeader]: extensionModel }
			: localFlash
				? { [flashMp4ProfileHeader]: "1" }
				: localVideo
					? { [miniMp4ProfileHeader]: "1" }
					: {},
);
const totals = $derived.by(() => {
	if (!extending || !sourceFile) return null;
	const copy = localCopies.at(1);
	const measured = copy?.mp4?.extension;
	return copy?.file === sourceFile && measured?.model === extensionModel
		? extensionTotals(measured.counted, requestedTotal)
		: null;
});
const preparing = $derived(localCopies.files.some(({ copy }) => !!copy.pendingSlot));
const canReviewFiles = $derived(
	(!(extending || generatingSeedance) || !invalidSeed) &&
		(!extending || (!!sourceFile && (preparing || !!totals?.selected))) &&
		localFiles.every((file, index) => {
			if (!file) return !localVideo && !localFlash;
			const copy = localCopies.at(index + 1);
			return copy?.file === file && !!reviewSlot(copy);
		}),
);
// A file slot validates as its upload placeholder; the server checks the staged copy itself.
const derivedFrameValues = $derived(
	derivedRow?.frames?.map(({ role }, index) =>
		frameFiles[index] ? slotPlaceholder(index + 1) : (derivedFrames[role] ?? ""),
	) ?? [],
);
const frameRoleNames = (row: VideoComposerRow) => row.frames?.map(({ role }) => role) ?? [];
// A model with a shipped operation keeps its picker entry; its frame operations derive (G8).
const shippedPoyo = new Set<string>(
	releasedVideoOperations.filter(({ key }) => key.provider === "poyo").map(({ key }) => key.model),
);

const derivedPickerValue = (provider: QueueKey["provider"], model: string) =>
	provider === "poyo" ? model : pickerToken({ provider, model });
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
const poyo = $derived(provider === "poyo");
function frameGuidance(row: VideoComposerRow) {
	const hints = data.frameHints;
	if (row.key.provider === "poyo")
		return {
			link: hints.poyoFrameHint,
			note:
				firstFrame?.kling4 && firstFrame.reviewDetail
					? firstFrame.reviewDetail
					: poyoFrameNote(row),
		};
	if (isHailuoFrame(row.key))
		return { link: hints.hailuoLink, note: row.following ? hints.hailuoPair : hints.hailuoStart };
	if (isHappyHorseFrame(row.key)) return hints.happyHorse;
	if (isGeminiOmniFrame(row.key)) return { link: hints.viduLink, note: hints.geminiNote };
	if (isGrokFrame(row.key)) return hints.grok;
	if (isFlashFrame(row.key)) return hints.flash;
	if (isViduFrame(row.key)) return { link: hints.viduLink, note: hints.miniNote };
	if (isMagiKey(row.key)) return { link: hints.magiLink, note: hints.magiNote };
	const kling = hints.kling[row.key.model];
	if (kling) return kling;
	return row.following
		? { link: hints.h3Link, note: hints.followingNote }
		: { link: data.referenceHints.image, note: hints.miniNote };
}
const derivedToapisFrames = $derived(provider === "toapis" && !!derivedRow?.frames?.length);
const model = $derived(releasedModels.find((entry) => entry.id === operation.modelId));
const title = $derived(
	`${flashEdit ? "Seedance 2.5 Flash" : model?.label} · ${providerNames[provider]}`,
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
let frames = $state(noFrames());
const frameErrors = $derived(frameProblems(roles, frames, usesMp4));
// A derived row checks its own frame fields (derivedFrameErrors), so these never block it.
const frameError = $derived(
	derivedRow ? "" : (roles.map((role) => frameErrors[role]).find(Boolean) ?? ""),
);
let draft = $state(
	untrack(() => ({ ...videoDefaults, ...controls(operation).defaults, prompt: "" })),
);
let reviewed = $state.raw<VideoReview | null>(null);
let blockedAccess = $state.raw<VideoReview["access"]>(null);
const access = $derived(reviewed?.access ?? blockedAccess);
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
	const blocked = blockedAccess;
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
		// Leaving the page or changing the blocked draft cancels its follow-up Review.
		if (!mounted || blocked !== blockedAccess) return;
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
let acceptUploadCost = $state(false);
let editor: Editor | undefined;
const reviewOnlyWhenReady = $derived(!!reviewed?.provisional && reviewed.unresolved.length > 0);
// The reviewed transfer acknowledgement, which starts unchecked on each Review (G11c).
let acceptTransfer = $state(false);
let acceptChargeRisk = $state(false);
const acceptedReview = $derived(
	reviewed?.chargeRisk
		? acceptChargeRisk && (reviewed.quote.status !== "unknown" || acceptTerms)
		: acceptTerms,
);
const flashBlocked = $derived(!extending && flashEdit && !!reviewed && flashEditBlocked(reviewed));
let pending = $state(false);
let notice = $state("");
// The exact body of a Queue whose outcome is unknown. Expiry and edits keep it for a byte-for-byte retry.
let attempt = $state.raw<{ body: string; target?: ClaimTarget } | null>(null);
const interrupted = $derived(attempt && JSON.parse(attempt.body).token === reviewed?.token);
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
	} else if (referenceAudio) template.referenceAudio = referenceAudio;
	else if (localWav && audioCount > 1) template.audioCount = audioCount;
	const { errors } = checkVideoFields(derivedRow, { ...template, options: derivedOptions });
	if (extra) {
		const { klingError } = data.referenceHints;
		for (const [index, url] of derivedReferences.entries())
			if (!klingLink(url)) errors[referenceErrorKey(index + 1)] = klingError;
		// Empty required slots block Review silently until there is a link to correct.
		for (const url of groups.flat())
			if (!klingLink(url)) errors[url ? "kling" : "draft"] = klingError;
	}
	return localVideo && overMiniDuration(localCopies.files)
		? { ...errors, references: "The videos exceed 15 seconds in total. Choose shorter clips." }
		: errors;
});
// The last pending slot can put the group over its limit, even before Review when ready is pressed.
$effect(() => {
	if (localVideo && reviewed?.provisional && derivedErrors.references) clearReview();
	if (extending && (reviewed?.provisional || blockedAccess) && !canReviewFiles) clearReview();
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
	acceptUploadCost = false;
	editor = undefined;
	reviewed = null;
	blockedAccess = null;
	acceptTerms = false;
	acceptTransfer = false;
	acceptChargeRisk = false;
	acknowledgedToken = null;
	notice = "";
}
function edit() {
	cancelPrefill();
	if (localWav) composer.cancel();
	clearReview();
}
// Another operation of the same model keeps the prompt and settings and clears the frames.
function switchMode(key: string) {
	const target = findOperation(operation.key.model, key);
	if (!target || target === operation) return;
	frameStatus = "";
	operation = target;
	frames = noFrames();
	edit();
}
// The ToAPIs note names the Poyo.ai modes and the picker's reason for any remaining hold.
const poyoSeedance = $derived(data.poyoSeedance);
const poyoSeedanceModes = new Intl.ListFormat("en").format(
	derivedOperationsOf("poyo", "seedance-2.5").map((mode) => data.operationNames[mode]),
);
// Extension shares the edition's source picker and resolution controls with editing.
function extensionControls(model: ExtensionModel) {
	return model === "seedance-2-5" ? seedanceEditOperation : flashEditOperation;
}
// An interrupted Queue survives edits, but its body must never follow Run again.
let prefillGeneration = 0;
let prefillNotice = $state("");
let earlierQueue = $state("");
let disconnected = $state<QueueKey["provider"] | null>(null);
const cancelPrefill = consumePrefill<NonNullable<PageProps["data"]["prefill"]>>(
	() => data.prefill ?? null,
	(prefill, message) => {
		const saved = prefill && "draft" in prefill ? prefill : null;
		const key = saved?.model ?? releasedVideoOperations[0].key;
		++prefillGeneration;
		composer.close();
		operation =
			key.operation === "video-extension"
				? extensionControls(key.model)
				: offersFlashEdit && isFlashEditKey(key)
					? flashEditOperation
					: (findOperation(key.model, key.operation, key.provider) ?? releasedVideoOperations[0]);
		if (saved?.derived) {
			const key = saved.derived;
			chooseDerived(key.provider, key.model, key.operation as VideoQueueOperation);
			derivedOptions = saved.options;
			ratioSource = "chosen";
		} else {
			derivedRow = null;
			derivedOptions = {};
			resetDerivedMedia();
		}
		draft = saved?.draft ?? { ...videoDefaults };
		frames = noFrames();
		sourceFile = null;
		frameStatus = "";
		reviewOnly = null;
		extensionSelected = !!saved?.extension;
		requestedTotal = saved?.extension?.duration;
		const controls =
			saved?.extension ?? (saved && "generation" in saved ? saved.generation : undefined);
		seedText = controls?.seed?.toString() ?? "";
		watermark = controls?.watermark ?? false;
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
	resetDerivedMedia();
}
function resetDerivedMedia() {
	ratioSource = "default";
	referenceFiles = [null];
	referenceType = "image";
	referenceVideo = "";
	referenceAudio = "";
	audioCount = 1;
	groups = [[]];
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
const extensionReview = $derived(
	!extending && (extensionSelected || extensionOnly) ? extensionHold : undefined,
);
function operationHold(provider: QueueKey["provider"], model: string, operation: string) {
	return data.operationHolds.find(
		(row) => row.provider === provider && row.model === model && row.operations.includes(operation),
	);
}
const heldMode = $derived(
	derivedRow && operationHold(provider, currentModel, derivedRow.key.operation),
);
const heldReview = $derived(extensionReview ?? reviewOnly ?? heldMode);
const firstFrame = $derived(
	(reviewOnly?.provider ?? provider) === "poyo"
		? data.firstFrameGuidance.get(reviewOnly?.model ?? currentModel)
		: undefined,
);
const reviewOnlyFraming = $derived(reviewOnly ? firstFrame?.reviewDetail : undefined);
const flashModel = $derived(
	offersFlashEdit &&
		provider === flashEditOperation.key.provider &&
		currentModel === flashEditOperation.key.model,
);
function modeName(operation: VideoComposerRow["key"]["operation"]) {
	return derivedRow && isToapisHappyWanReference({ ...derivedRow.key, operation })
		? data.referenceHints.happyWanMode
		: data.operationNames[operation];
}
const queueOperationChoices = $derived([
	...(derivedRow && (!poyo || !shippedPoyo.has(derivedRow.key.model))
		? []
		: modes.map((mode) => ({ value: mode.key.operation as string, label: mode.label }))),
	...derivedOperationsOf(provider, currentModel).map((value) => ({
		value,
		label: modeName(value),
	})),
	...(flashModel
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
const composerOperation = $derived(
	extending ? extensionOperation : (derivedRow?.key.operation ?? operation.key.operation),
);
const composer = studioComposer(
	() => provider,
	(purpose) => {
		const options = { ...derivedOptions };
		const chosen = purpose === "review" && ratioSource === "chosen";
		if (purpose === "review" && !chosen && localFiles[0] && !derivedToapisFrames && !localVideo)
			delete options.aspect_ratio;
		return [
			currentModel,
			composerOperation,
			// Measuring a new source can choose the minimum without cancelling Review when ready.
			...(extending ? [purpose === "review" ? requestedTotal : totals?.selected] : []),
			...(extending || generatingSeedance ? [seedText, watermark] : []),
			heldReview?.model,
			draft,
			options,
			chosen,
			frames,
			derivedFrames,
			derivedReferences,
			audioCount,
			referenceType,
			extra,
			referenceVideo,
			referenceAudio,
		];
	},
	localCopies,
	() => {
		if (reviewed || blockedAccess) clearReview();
	},
	finishWaiting,
	() => !heldReview && !reviewed && !pending,
);

beforeNavigate(({ shallow, willUnload }) => {
	if (!shallow && !willUnload) composer.cancel();
});

async function finishWaiting() {
	await tick();
	if (extending && composer.waiting && !totals?.selected) {
		composer.cancel("Choose a total longer than the new clip, then review the request.");
		clearReview();
		return;
	}
	const accepted = await composer.finish(async () => !!(await act(false)));
	if (accepted && mounted && reviewed && !reviewed.provisional)
		await act(true, undefined, accepted);
}
const selectedOperation = $derived(
	extensionReview ? extensionOperation : reviewOnly ? "" : composerOperation,
);
function chooseOperation(value: string) {
	if (pending) return;
	if (value !== composerOperation) {
		sourceFile = null;
		if (extending || value === extensionOperation) {
			seedText = "";
			watermark = false;
		}
	}
	if (value === extensionOperation && extensionModel && !extending) {
		operation = extensionControls(extensionModel);
		derivedRow = null;
		draft = { ...videoDefaults, prompt: draft.prompt };
		frames = noFrames();
		frameStatus = "";
		requestedTotal = undefined;
		extensionSelected = true;
		return edit();
	}
	extensionSelected = value === extensionOperation;
	if (extensionSelected || reviewOnly || value === composerOperation) return edit();
	frameStatus = "";
	if (flashModel && value === flashEditOperation.key.operation) {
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
			? findOperation(operation.key.model, value, operation.key.provider)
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
	if (extending) {
		seedText = "";
		watermark = false;
	}
	sourceFile = null;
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
		const first = derivedOperationsOf(queued.provider, queued.model).find(
			(mode) => !operationHold(queued.provider, queued.model, mode),
		);
		if (first) chooseDerived(queued.provider, queued.model, first);
	}
	if (reviewOnly || derivedRow) return edit();
	const target = findOperation(selectedModel, undefined, selected?.provider);
	// The current model, back from a Review-only or derived row, keeps its operation, frames and
	// settings; the Review of the row it leaves never carries over.
	if (
		!target ||
		(target.key.model === operation.key.model && target.key.provider === operation.key.provider)
	)
		return edit();
	operation = target;
	frames = noFrames();
	draft = switchDraft(target, draft);
	seedText = "";
	watermark = false;
	edit();
}
// An expired estimate withdraws consent and needs a fresh Review.
$effect(() => {
	const quoteExpiry = reviewPriceExpiry(reviewed?.quote);
	const expiresAt = reviewed?.provisional
		? Math.min(reviewed.deadline, quoteExpiry ?? Infinity)
		: quoteExpiry;
	if (!reviewed || expiresAt === undefined) return;
	const watch = watchReviewExpiry(expiresAt, (time) => {
		if (time < expiresAt) return;
		composer.cancel("Review expired. Review the request again before queuing.");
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
const newUploads = $derived.by(() => {
	if (!reviewed?.batch) return reviewed?.uploads ?? 0;
	const transfers = reviewed.batch.terms.slots.filter((slot) => slot.transfer !== "share");
	// Repeated slots can refer to the same file. Pending slots are an upper bound.
	return new Set(
		transfers.map(({ position }) => localCopies.at(position)?.stage?.digest ?? position),
	).size;
});
async function act(
	queue: boolean,
	replay?: string,
	automatic?: Accepted,
): Promise<boolean | undefined> {
	if (pending || heldReview || !mounted) return;
	const generation = prefillGeneration;
	const revision = composer.revision;
	const provisional = !queue && preparing;
	const slots = reviewSlots(localCopies.files);
	const accepted: Accepted = automatic ?? {
		acceptUploadCost,
		acceptUnknown: acceptTerms && reviewed?.quote.status === "unknown",
		...((usesFiles && (reviewed?.chargeRisk ? acceptChargeRisk : acceptTerms)) ||
		(reviewed?.requiresTerms && !reviewed.terms && acceptTerms) ||
		(reviewed?.terms && acceptTransfer)
			? { acceptTerms: true }
			: {}),
		...(reviewed?.acknowledgement && { acknowledgeD4: true }),
	};
	if (replay === undefined) {
		if (promptError || frameError || derivedError || !canReviewFiles) return;
		if (queue) {
			if (
				!reviewed?.batch ||
				flashBlocked ||
				(!reviewOnlyWhenReady && reviewed.blockers.length) ||
				!editor ||
				editor.revision !== revision ||
				interrupted ||
				composer.waiting
			)
				return;
			if (
				!automatic &&
				!reviewOnlyWhenReady &&
				(!acceptedReview ||
					(reviewed.acknowledgement && acknowledgedToken !== reviewed.token) ||
					(reviewed.terms && !acceptTransfer) ||
					(reviewed.batch.terms.requiresUploadConsent && !acceptUploadCost))
			)
				return;
			if (reviewed.provisional) {
				composer.wait(reviewed, reviewOnlyWhenReady ? null : accepted, videoRowLabel(currentModel));
				return;
			}
			if (preparing) return;
		} else {
			clearReview();
			editor = composer.review(localCopies.files.map(({ copy }) => copy.attachment));
		}
	}
	cancelPrefill();
	earlierQueue = "";
	pending = true;
	const target = replay
		? attempt?.target
		: queue && reviewed?.batch
			? composer.target(reviewed.batch)
			: undefined;
	const body =
		replay ??
		videoBody(
			{ queue, editor, reviewed, accepted },
			localCopies,
			derivedRow
				? {
						row: derivedRow,
						prompt: draft.prompt,
						options: derivedOptions,
						ratioChosen: provisional ? ratioSource === "chosen" : undefined,
						frames: derivedFrames,
						frameFiles,
						references: derivedReferences,
						audioCount,
						extra,
						referenceFiles: localReferenceFiles ? referenceFiles : [],
						localVideo,
						referenceVideo: guidance ? referenceVideo : undefined,
						referenceAudio: referenceAudio || undefined,
					}
				: {
						operation,
						draft,
						frames,
						usesMp4,
						acceptTerms,
						acceptTransfer,
						generation: generatingSeedance
							? { seed, watermark: watermark || undefined }
							: undefined,
						extension: extending
							? {
									duration: preparing ? (requestedTotal ?? null) : (totals?.selected ?? null),
									watermark,
									seed,
								}
							: undefined,
					},
		);
	try {
		if (
			derivedRow &&
			(isHappyWanReference(derivedRow.key) || isToapisHappyWanReference(derivedRow.key)) &&
			new TextEncoder().encode(body).length > 512 * 1024
		) {
			notice = "This request exceeds 512 KiB. Shorten the links or prompt and review again.";
			return;
		}
		const matches = (result: VideoReview | undefined) =>
			!!editor &&
			!!result &&
			(result.inspection === true
				? !result.token &&
					!result.batch &&
					!!result.blockers.length &&
					!slots.length &&
					!!derivedRow &&
					isToapisHappyWanReference(derivedRow.key)
				: matchesReview(result, editor, slots));
		if (replay) {
			const confirmed = await composer.confirmEdits(JSON.parse(replay).batch);
			if (!mounted || generation !== prefillGeneration) return;
			if (!confirmed) {
				notice = "The retry could not be confirmed. Check Jobs before queuing.";
				return;
			}
		}
		const { files, route } = videoEndpoint(body, queue);
		const response = await fetch(route, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body,
		});
		if (queue && response.ok) activityPoller().nudge();
		const answer = await response.json().catch(() => null);
		if (queue && response.ok && (typeof answer?.jobId !== "string" || !answer.jobId))
			throw new Error("Missing queued job.");
		// A known shutdown claims nothing. Other server failures may hide a queued job.
		const hold =
			!response.ok &&
			(files || (queue && response.status === 503)) &&
			frameHold(response.status, answer, queue, body === attempt?.body);
		if (queue && response.status >= 500 && !hold) throw new Error("Queue interrupted.");
		if (!mounted || generation !== prefillGeneration) return;
		if (!queue && revision !== composer.revision) {
			// A renewed copy invalidates the response, even if the attachment stayed in place.
			const replaced = slots.flatMap(({ position, handle }, i) => {
				const copy = localCopies.at(position);
				return handle &&
					copy &&
					copy.attachment === editor?.attachments[i] &&
					handle !== copy.stage?.handle
					? [position]
					: [];
			});
			if (replaced.length)
				notice = `${capitalised(localSlotNames(replaced, videoFiles))} ${replaced.length === 1 ? "was" : "were"} prepared again. Review the request again.`;
			return;
		}
		if (hold) {
			notice = hold;
			return;
		}
		if (!response.ok && files) {
			if (!queue && extending && response.status === 409 && answer?.error === "access") {
				clearReview();
				blockedAccess = answer.access;
				return;
			}
			// An old body's slot numbers never describe the current attachments.
			if (replay && answer?.error === "stale") {
				attempt = null;
				if (JSON.parse(replay).token === reviewed?.token) clearReview();
				notice = "The interrupted request was never queued. Nothing was sent.";
				return;
			}
			const refusal = frameRefusal(response.status, answer, videoFiles, data);
			if (refusal) {
				if (refusal.positions) localCopies.renew(refusal.positions);
				if (body === attempt?.body) attempt = null;
				if (!replay || JSON.parse(replay).token === reviewed?.token) clearReview();
				notice = refusal.message;
				return;
			}
		}
		if (!response.ok) {
			if (queue && response.status === 429) {
				if (answer?.error === "cooldown" && Number.isFinite(answer.until)) {
					notice = `Nothing sent. Provider cooldown until ${new Date(answer.until).toISOString()}. Retry this reviewed request after that time.`;
					return;
				}
			}
			// Only the Queue service's own refusal proves that a token was never claimed.
			// A session, origin or size refusal comes before the token is looked up.
			const refusal = response.status === 429 && queue ? null : answer;
			const unclaimed =
				refusal?.error === "stale" || refusal?.error === "invalid" || refusal?.error === "changed";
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
			if (queue && !unclaimed) throw new Error("Queue interrupted.");
			if (
				queue &&
				refusal?.error === "changed" &&
				!refusal.review &&
				revision === composer.revision
			) {
				pending = false;
				if (await act(false)) notice = changedTerms(refusal.categories);
				return;
			}
			// A stale refusal carries a fresh Review; its terms need consent again.
			if (unclaimed && matches(refusal.review) && revision === composer.revision) {
				acceptUploadCost = false;
				reviewed = shownReview(refusal.review, videoFiles);
				acceptTerms = false;
				acceptTransfer = false;
				acceptChargeRisk = false;
				acknowledgedToken = null;
				notice = changedTerms(refusal.categories);
				return;
			}
			clearReview();
			notice =
				fileUnavailableMessage(refusal?.error, "Review") ??
				"Review the current request and its terms again.";
			return;
		}
		const result = answer;
		if (queue) {
			composer.claimed(result.jobId, target);
			attempt = null;
			clearReview();
		} else {
			if (!matches(result)) throw new Error();
			const shown = shownReview(result, videoFiles);
			reviewed = shown;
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
			return !provisional && !shown.blockers.length;
		}
	} catch {
		if (generation !== prefillGeneration) {
			if (queue) earlierQueue = "Check Jobs for the earlier request.";
			return;
		}
		if (queue) {
			attempt = { body, target };
		} else if (revision === composer.revision) clearReview();
		else return;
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
	"@container (min-width: 41rem)": { gridTemplateColumns: "minmax(0,1.25fr) minmax(0,1fr)" },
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
{#if prefillNotice || earlierQueue}
	<p class={requestHelp} role="status">{prefillNotice} {earlierQueue}</p>
{/if}
<div class={columns}>
	<form
		id="video-request"
		class={style.panel}
		oninput={edit}
		onchangecapture={cancelPrefill}
		onsubmit={(e) => {
			e.preventDefault();
			if (!composer.waiting) void act(false);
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
					{#each providerIds as id (id)}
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
					? `${reviewOnly.model} · ${providerNames[reviewOnly.provider]}`
					: derivedRow
						? `${derivedRow.key.model} · ${providerNames[provider]}`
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
				<p>{derivedRow ? modeName(derivedRow.key.operation) : operation.label}</p>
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
						{data.referenceHints.wanIntentWarning}
					{/if}
				</p>
				{#if derivedRow}
					<!-- A fresh component per row, so a reset announced on one row never returns with it. -->
					{#key `${pickerToken(derivedRow.key)} ${derivedRow.key.operation}`}
						{#if derivedRow.frames}
							{@const frameHelp = frameGuidance(derivedRow)}
							<PoyoFrameFields
								onchange={edit}
								roles={frameRoleNames(derivedRow)}
								bind:values={derivedFrames}
								bind:files={derivedFrameFiles}
								errors={derivedFrameErrors}
								labels={poyoFrameLabels}
								hints={{ start: frameHelp.link, end: frameHelp.link }}
								note={frameHelp.note}
								copies={localCopies}
								local={!!derivedRow.localFrames}
								limitNote={derivedRow.localFrames ? localFrameLimit : ""}
							/>
						{/if}
						{#if canAttachVideos}
							<label class={requestLabel}>
								<input
									type="checkbox"
									checked={localVideo}
									onchange={(event) => {
										referenceType = event.currentTarget.checked ? "files" : "links";
										derivedReferences = [""];
										referenceFiles = [null];
										edit();
									}}
								>
								Use local MP4 files
							</label>
						{:else if canGuide}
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
								{(referenceVideo && derivedErrors.referenceVideo) ||
									data.referenceHints.wanClipLimits}
							</p>
						{:else if derivedRow.references}
							{#key localVideo}
								<VideoReferenceFields
									hints={data.referenceHints}
									imageLinkHint={isGrokReference(derivedRow.key)
										? data.frameHints.grok.link
										: undefined}
									references={derivedRow.references}
									kind={seedanceReferences}
									bind:values={derivedReferences}
									bind:audioCount
									bind:groups
									kling={!!extra}
									bind:files={referenceFiles}
									copies={localReferenceFiles ? localCopies : undefined}
									mp4Hint={localVideo ? data.mp4Hints.mini : ""}
									errors={derivedErrors}
									onchange={(swappedEqualLinks) => {
										edit();
										// The draft key cannot detect a swap of identical links.
										if (swappedEqualLinks) composer.changed();
									}}
								/>
							{/key}
							{#if isHappyWanReference(derivedRow.key) || isToapisHappyWanReference(derivedRow.key)}
								<label class={requestField}>
									<span class={requestLabel}
										>Reference audio 1 · prompt name {poyo ? "Audio1" : "Audio 1"} (optional)</span
									>
									<input
										type="text"
										inputmode="url"
										autocomplete="off"
										spellcheck="false"
										class={requestControl}
										bind:value={referenceAudio}
										aria-describedby="happywan-audio"
										aria-invalid={!!derivedErrors.referenceAudio}
									>
								</label>
								<p class={style.note} id="happywan-audio">
									{derivedErrors.referenceAudio ||
										(poyo
											? data.referenceHints.happyWanAudio
											: data.referenceHints.toapisHappyWanAudio)}
								</p>
							{/if}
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
						roles={usesMp4 ? [] : roles}
						bind:values={frames}
						errors={frameErrors}
						labels={frameLabels}
						hints={{
							...data.frameHints.imageFrameHints,
							reference_video: flashEdit
								? data.sourceEditCopy.flashHint
								: data.sourceEditCopy.regularHint,
						}}
						note={extending
							? "ToAPIs chooses the framing. Describe how to extend the source clip in your prompt."
							: flashEdit
								? "Edit length follows the source clip. ToAPIs chooses the framing."
								: roles.includes("reference_video")
									? "Edit length and framing follow the source clip."
									: "BytePlus says the video keeps the starting frame’s aspect ratio."}
					/>
					{#if localMp4}
						<Mp4Source
							hint={extending
								? data.mp4Hints.extension
								: localFlash
									? data.mp4Hints.flash
									: data.mp4Hints.source}
							file={sourceFile}
							copies={localCopies}
							onchange={(file) => {
								frames.reference_video = "";
								if (totals) requestedTotal = totals.selected;
								sourceFile = file;
								edit();
							}}
						/>
					{/if}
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
						{#if extending}
							<label class={requestField}
								>Total output length (seconds)
								<select
									class={requestControl}
									disabled={!totals}
									value={totals?.selected ?? ""}
									onchange={(event) => (requestedTotal = Number(event.currentTarget.value))}
								>
									{#if !totals?.selected}
										<option disabled value="">
											{totals
												? "Choose a new total"
												: preparing
													? "Measuring clip…"
													: sourceFile
														? "Clip unavailable"
														: "Attach a clip"}
										</option>
									{/if}
									{#each totals?.choices ?? [] as seconds (seconds)}
										<option value={seconds}>{seconds}</option>
									{/each}
								</select>
							</label>
						{:else if !editing}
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
						{#if extending}
							{totals && !totals.selected
								? "Choose a new total longer than the replacement clip."
								: "Total length includes the source clip."}
						{:else}
							{frameStatus}
						{/if}
					</p>
				{/if}
				{#if current.audio && !derivedRow}
					<details>
						<summary>Advanced options</summary>
						<label
							><input type="checkbox" bind:checked={draft.generate_audio}> Generate audio</label
						>
						{#if extending || generatingSeedance}
							<label><input type="checkbox" bind:checked={watermark}> Watermark</label>
							<label class={requestField}
								>Seed (optional)
								<input
									class={requestControl}
									type="text"
									aria-describedby="seedance-seed"
									aria-invalid={invalidSeed}
									bind:value={seedText}
								>
							</label>
							<p id="seedance-seed" class={requestHelp}>
								{invalidSeed
									? "Invalid seed. Enter a whole number from -1 to 4,294,967,295."
									: "Use a whole number from -1 to 4,294,967,295 or leave this blank."}
							</p>
						{/if}
					</details>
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
			heldOperation={extensionReview
				? extensionLabel
				: heldMode && derivedRow
					? modeName(derivedRow.key.operation)
					: undefined}
		/>
	{:else}
		<section class={style.panel} aria-labelledby="video-review">
			<h2 class={style.heading} id="video-review">Review</h2>
			<p role="status">
				{#if blockedAccess}
					<span id="video-access">{blockedAccess.text}</span>
				{/if}
				{notice}
			</p>
			{#if !reviewed}
				<BatchPlan
					{composer}
					review={reviewed}
					bind:accepted={acceptUploadCost}
					disabled={pending}
					files={localCopies.files}
				/>
			{/if}
			<button
				type="submit"
				form="video-request"
				disabled={pending ||
					!!promptError ||
					!!frameError ||
					(!!derivedRow && !!derivedError) ||
					!canReviewFiles ||
					composer.waiting}
				aria-describedby={[
					"prompt-help",
					...(derivedRow
						? frameRoleNames(derivedRow).map((role) => `${role}-help`)
						: (localFlash || extending) && !sourceFile
							? ["mp4-limit", "mp4-status"]
							: roles.map((role) => `${role}-help`)),
					...(guidance
						? ["wan-clip"]
						: derivedRow?.references
							? referenceHelpIds(derivedReferences.length, !!extra)
							: []),
				].join(" ")}
			>
				Review request
			</button>
			{#if reviewed?.provisional}
				{#each localCopies.files as { position, copy } (position)}
					{#if copy.pending}
						<p class={style.note}>
							{usesMp4
								? "Source clip · MP4"
								: localWav
									? "WAV"
									: capitalised(localSlotNames([position], videoFiles))}
							·
							{localCopies.statusAt(position)} ·
							{copy.cleaned
								? localWav || usesMp4 || localVideo
									? "Cleaned"
									: "Cleaned; re-encoded if rotated"
								: "Not cleaned"}
						</p>
					{/if}
				{/each}
			{/if}
			{#if poyo && firstFrame?.hold}
				<p class={style.note}>Animate a still is Review only. {firstFrame.hold}.</p>
			{/if}
			{#if attempt}
				<p id="queue-retry">
					Retry sends the same Queue request. If it was already accepted, Retry returns the original
					job.
				</p>
				<button
					type="button"
					disabled={pending || composer.waiting}
					aria-describedby="queue-retry"
					onclick={() => act(true, attempt?.body)}
				>
					Retry the interrupted request
				</button>
			{/if}
			{#if reviewed}
				<p>
					{derivedRow
						? `${modeName(derivedRow.key.operation)} · ${videoRowLabel(derivedRow.key.model)} · ${providerNames[provider]}`
						: `${extending ? extensionLabel : operation.label} · ${title}${poyo ? "" : " · MP4"}`}
				</p>
				<VideoReviewFacts
					{reviewed}
					operationKey={(derivedRow ?? operation).key}
					{videoFiles}
					{editing}
					{guidance}
					{seedanceReferences}
					{newUploads}
					{flashBlocked}
				/>
			{/if}
			{#if access}
				<div class={style.actions}>
					{#if !blockedAccess}
						<p id="video-access">{access.text}</p>
					{/if}
					<button
						type="button"
						class={studioButton({ appearance: "secondary" })}
						disabled={pending || checking || composer.waiting}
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
			{#if reviewed}
				{#if !flashBlocked}
					<BatchPlan
						{composer}
						review={reviewed}
						bind:accepted={acceptUploadCost}
						disabled={pending}
						files={localCopies.files}
					/>
				{/if}
				<div id="queue-terms">
					{#each visibleBlockers as blocker (blocker)}
						<p>{blocker}</p>
					{/each}
					{#if !reviewed.inspection && !flashBlocked && !composer.waiting && !reviewOnlyWhenReady}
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
						{#if reviewed.terms}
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
						{:else}
							<label
								><input type="checkbox" disabled={pending} bind:checked={acceptTerms}>
								{usesMp4
									? reviewed.acceptance
									: reviewed.quote.status === "known"
										? "I accept the estimate and Gallery Save limitations."
										: reviewed.quote.status === "maximum"
											? "I accept the maximum and Gallery Save limitations."
											: (reviewed.acceptance ??
												(editing
													? data.sourceEditCopy.regularAcceptance
													: unknownVideoPriceAcceptance))}</label
							>
						{/if}
					{/if}
				</div>
				{#if !reviewed.inspection && !flashBlocked && !composer.waiting}
					<button
						type="button"
						class={style.queue}
						disabled={pending ||
							!!interrupted ||
							(!reviewOnlyWhenReady &&
								(!!reviewed.blockers.length ||
									!acceptedReview ||
									(!!reviewed.terms && !acceptTransfer) ||
									(!!reviewed.batch?.terms.requiresUploadConsent && !acceptUploadCost) ||
									(!!reviewed.acknowledgement && acknowledgedToken !== reviewed.token)))}
						aria-describedby={[
							reviewed.access ? "video-access" : null,
							newUploads ? "video-uploads" : null,
							"queue-terms",
						]
							.filter(Boolean)
							.join(" ")}
						onclick={() => act(true)}
					>
						{reviewed.provisional
							? reviewOnlyWhenReady
								? "Review when ready"
								: "Queue when ready"
							: "Queue 1 request"}
					</button>
				{/if}
			{:else}
				<p>Review the prompt and settings before queuing one request.</p>
			{/if}
			<p class={style.note}>
				{disconnected === provider
					? `Connect ${providerNames[provider]} to queue.`
					: derivedRow && poyo
						? `Poyo.ai confirms account access through your balance check. ${derivedRow.key.model} access for this key is unverified until Poyo.ai accepts a request.`
						: poyo
							? "Poyo.ai confirms account access through your balance check. H3 Max access for this key is unverified until Poyo.ai accepts a request."
							: !derivedRow && !flashEdit && poyoSeedance
								? poyoSeedance.queue?.length
									? `Poyo.ai Seedance 2.5 can queue ${poyoSeedanceModes}.${poyoSeedance.operations.length > poyoSeedance.queue.length ? ` Its other modes are Review only: ${poyoSeedance.reason}.` : ""}`
									: `Poyo.ai Seedance 2.5 is Review only: ${poyoSeedance.reason}.`
								: ""}
				<a href={`/settings/providers/${provider}`}>{providerNames[provider]} settings</a>
			</p>
		</section>
	{/if}
</div>
