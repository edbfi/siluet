<script lang="ts">
import { tick, untrack } from "svelte";
import DerivedImageFields from "#lib/components/image-studio/DerivedImageFields.svelte";
import { getImageDraftContext } from "#lib/components/image-studio/draft-context.ts";
import ImageComposer from "#lib/components/image-studio/ImageComposer.svelte";
import ImagePrompt from "#lib/components/image-studio/ImagePrompt.svelte";
import ImageReview from "#lib/components/image-studio/ImageReview.svelte";
import SeedreamFields from "#lib/components/image-studio/SeedreamFields.svelte";
import ZImageFields from "#lib/components/image-studio/ZImageFields.svelte";
import ReviewOnlyPanel from "#lib/components/media-catalog/ReviewOnlyPanel.svelte";
import { LocalCopies } from "#lib/components/studio/local-copy.svelte.ts";
import { referenceAction, requestHelp, setAside } from "#lib/components/studio/request-styles.ts";
import { offersBriaGif } from "#lib/shared/image-studio/bria-gif.ts";
import {
	type ComposerDraft,
	createGuideDraft,
	createReferenceDraft,
	referenceLabel,
	restoredRatioSource,
} from "#lib/shared/image-studio/composer-draft.ts";
import {
	checkImageFields,
	createDerivedDraft,
	type DerivedDraft,
} from "#lib/shared/image-studio/derived.ts";
import { buildDerivedFor } from "#lib/shared/image-studio/derived-request.ts";
import { statedOutput } from "#lib/shared/image-studio/derived-review.ts";
import {
	isBriaWebpKey,
	isQwenWebpKey,
	qwenWebpProfile,
	qwenWebpProfileHeader,
} from "#lib/shared/image-studio/local-webp.ts";
import {
	duplicateReferenceSlots,
	elementLabel,
	isLocalizedKey,
	isWebpReferenceFile,
	labelList,
	maskSources,
	repeatMessage,
	type SeedreamReference,
	slotLabel,
	stageableReferences,
} from "#lib/shared/image-studio/references.ts";
import { createImageReview } from "#lib/shared/image-studio/review.ts";
import {
	buildSeedreamRequest,
	createSeedreamDraft,
	validateSeedreamDraft,
} from "#lib/shared/image-studio/seedream-draft.ts";
import {
	buildZImageRequest,
	checkZImageFields,
	createZImageDraft,
} from "#lib/shared/image-studio/z-image.ts";
import { decodeProjection } from "#lib/shared/media-catalog/decode-projection.ts";
import { geminiOutput } from "#lib/shared/media-catalog/gemini-output.ts";
import {
	expandImageComposer,
	imageChoiceRowFor,
} from "#lib/shared/media-catalog/image-queue-row.ts";
import {
	type PickerProvider,
	parsePickerToken,
	pickerToken,
	type ReviewOnlyRow,
	reviewOnlyFamily,
} from "#lib/shared/media-catalog/picker-row.ts";
import type { ImageQueueOperation } from "#lib/shared/media-catalog/queue-row.ts";
import type { RatioSource } from "#lib/shared/media-catalog/ratio-match.ts";
import {
	releasedImageOperations,
	seedreamModel,
	seedreamRoutes,
	zImageModel,
} from "#lib/shared/media-catalog/registry.ts";
import { consumePrefill } from "#lib/shared/prompts/consume-prefill.ts";
import { hasRunAgain } from "#lib/shared/prompts/run-again.ts";
import { capitalised } from "#lib/shared/text.ts";
import { css } from "#styled-system/css";
import { page } from "$app/state";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
type Catalog = ReturnType<typeof expandImageComposer>;
const packedComposer = $derived(data.imageComposer);
let catalog = $state.raw<Catalog | null>();
$effect(() => {
	let current = true;
	catalog = undefined;
	void decodeProjection(packedComposer)
		.then(expandImageComposer)
		.then(
			(value: Catalog) => {
				if (current) catalog = value;
			},
			() => {
				if (current) catalog = null;
			},
		);
	return () => {
		current = false;
	};
});
const memory = getImageDraftContext();
// A history navigation starts a new draft before local-file preparation can observe it.
const initialUrl = untrack(() => page.shallow?.url ?? page.url);
let rememberDraft = $state(!hasRunAgain(initialUrl));
let continuationBlocked = $state(initialUrl.searchParams.has("continue"));
const initialMemory = untrack(() => (rememberDraft ? memory : {}));
const headingId = "studio-review-title";
const reviewOnlyHeadingId = "studio-review-only-title";
const freshComposer = (): ComposerDraft => ({
	model: "seedream-5.5",
	request: createSeedreamDraft(data.seedreamChoices, data.eligibleProviders[0] ?? null),
	references: createReferenceDraft(),
});
let composer = $state<ComposerDraft>(untrack(() => initialMemory.draft ?? freshComposer()));
const parentJob = $derived(composer.model === "derived" ? composer.request.continues : undefined);
// Keep each group's filled slots in exactly the same order as its media.
const elements = $derived(composer.model === "derived" ? composer.references.elements : undefined);
const editSources = (): readonly SeedreamReference[] | null => {
	if (composer.model === "seedream-5.5")
		return composer.request.operation === "edit" ? composer.request.references : null;
	if (composer.model !== "derived" || !(composer.request.references || elements)) return null;
	return [
		...composer.sources,
		...(elements?.flatMap((group) => group.views) ?? composer.guideSources),
	];
};
const editSlots = () => {
	if (composer.model === "z-image") return [];
	const { slots, guides } = composer.references;
	if (composer.model !== "derived" || (!elements && !guides)) return slots;
	return [
		...slots.slice(0, composer.sources.length),
		...(elements?.flatMap((g) => g.slots.slice(0, g.views.length)) ??
			guides?.slice(0, composer.guideSources.length) ??
			[]),
	];
};
const elementViews = $derived(elements?.length ? elements.map((g) => g.views.length) : undefined);
const qwenWebp = () => !!derivedRow && isQwenWebpKey(derivedRow.key);
// Siluet cleans each attached local file as soon as it is attached, in its own draft.
const localCopies = new LocalCopies(
	() => {
		const sources = editSources();
		if (!catalog || parentJob || composer.model === "z-image" || !sources) return null;
		const bria = !!derivedRow && isBriaWebpKey(derivedRow.key);
		if (!stageableReferences(sources, bria || (qwenWebp() && sources.length === 1), stageGif))
			return null;
		const slots = editSlots();
		return sources.map((reference, index) =>
			reference.kind === "file" ? { key: slots[index].key, file: reference.file } : null,
		);
	},
	() => data.cleaning,
	undefined,
	undefined,
	(file): Record<string, string> =>
		qwenWebp() && isWebpReferenceFile(file) ? { [qwenWebpProfileHeader]: qwenWebpProfile } : {},
);
// Where the edit's shape field value came from (G15).
let ratioSource = $state<RatioSource>(untrack(() => restoredRatioSource(initialMemory)));
let shell = $state<ReturnType<typeof ImageComposer>>();
let previewIndex = $state(0);
// A Review-only row sets the composer's draft aside, so nothing can queue. The draft's fields and
// Review stay mounted, hidden, so a lost Queue's Retry and any file check survive.
let reviewOnly = $state.raw<ReviewOnlyRow | null>(null);
let pending = $state<"review" | "queue" | null>(null);
let prefillNotice = $state("");
let prefillStatus = $state<HTMLParagraphElement>();
let heldPrefill = $state(false);
let keepProvider = $state(false);
let draftVersion = $state(0);
const cancelPrefill = consumePrefill<NonNullable<PageProps["data"]["prefill"]>>(
	() => data.prefill ?? null,
	(prefill, message, continuation) => {
		const saved = prefill && "composer" in prefill ? prefill.composer : null;
		continuationBlocked = continuation && !(saved?.model === "derived" && saved.request.continues);
		composer = saved ?? freshComposer();
		prefillNotice =
			continuation && !prefill && message
				? "Couldn’t open this follow-up. Try again from Jobs."
				: message;
		keepProvider = saved?.model === "seedream-5.5";
		// In ToAPIs Seedream a missing or rejected history ratio still follows reference 1.
		const seedreamRatio =
			saved?.model === "seedream-5.5" &&
			saved.request.provider === "toapis" &&
			saved.request.operation === "edit" &&
			saved.request.options.toapisRatio !== undefined;
		ratioSource = saved?.model === "derived" || seedreamRatio ? "chosen" : "default";
		previewIndex = 0;
		reviewOnly = prefill && "held" in prefill ? (prefill.held ?? null) : null;
		heldPrefill = !!reviewOnly;
		draftVersion += 1;
		rememberDraft = false;
	},
	() => {
		if (continuationBlocked) startFresh();
	},
);
function editDraft() {
	cancelPrefill();
	rememberDraft = true;
}
function startFresh(event?: Event) {
	editDraft();
	if (continuationBlocked && memory.draft) {
		composer = memory.draft;
		ratioSource = restoredRatioSource(memory);
	}
	if (composer.model === "derived") delete composer.request.continues;
	continuationBlocked = false;
	prefillNotice = "Starting fresh. This request excludes the earlier conversation.";
	// Only the disappearing button moves focus. A model change keeps focus on its picker.
	if (event) void tick().then(() => prefillStatus?.focus());
}
function editField({ target }: Event) {
	// A candidate URL or file becomes part of the draft only when attachment succeeds.
	if (target instanceof Element && target.closest('form, input[type="file"]')) cancelPrefill();
	else editDraft();
}
// A Queue-eligible derived row for one operation, by its provider and exact model ID.
const queueRow = (provider: PickerProvider, model: string, ...operations: ImageQueueOperation[]) =>
	imageChoiceRowFor(catalog?.rows ?? [], provider, model, ...operations);
const derivedOperations = $derived(
	Object.keys(catalog?.review.fields.operations ?? {}) as ImageQueueOperation[],
);
// The picker's value: a released model's ID, or a derived row's `provider:model` token.
const composerModel = $derived(
	composer.model === "derived"
		? pickerToken({ provider: composer.provider, model: composer.request.model })
		: composer.model,
);
/** Whether the composer is editing with references, whatever its model. */
const editing = $derived(
	composer.model === "derived"
		? composer.request.operation !== "text-to-image" &&
				composer.request.operation !== "sequential-image-set"
		: composer.request.operation === "edit",
);
// The composer previews references on an edit, and on a series once it carries some (S9).
const withReferences = $derived(
	editing ||
		!!elementViews ||
		(composer.model === "derived" &&
			composer.request.operation === "sequential-image-set" &&
			composer.sources.length > 0),
);
/** A derived row's draft for one operation, keeping the prompt and starting fresh references. */
function derivedComposer(row: NonNullable<ReturnType<typeof queueRow>>, prompt: string) {
	return {
		model: "derived" as const,
		provider: row.key.provider,
		request: createDerivedDraft(row, prompt),
		...(row.key.operation === "image-translation" && { priorPrompt: prompt }),
		references: row.guides ? createGuideDraft() : createReferenceDraft(),
		sources: [],
		guideSources: [],
	};
}
function switchModel(id: string) {
	reviewOnly = data.reviewOnlyImageRows.find((row) => pickerToken(row) === id) ?? null;
	if (parentJob && id !== composerModel) startFresh();
	if (heldPrefill && !reviewOnly) {
		heldPrefill = false;
		prefillNotice = "";
		editDraft();
	}
	if (reviewOnly || id === composerModel) {
		cancelPrefill();
		return;
	}
	const prompt =
		composer.model === "derived"
			? (composer.priorPrompt ?? composer.request.prompt)
			: composer.request.prompt;
	const operation = editing ? "edit" : "generate";
	// The same kind of request where the model offers it, else the model's first.
	const preferred = editing ? "reference-image-edit" : "text-to-image";
	const derived = parsePickerToken(id);
	const eligible =
		derived && queueRow(derived.provider, derived.model, preferred, ...derivedOperations);
	if (!eligible && id !== zImageModel.id && id !== seedreamModel.id) {
		cancelPrefill();
		catalog = null;
		return;
	}
	editDraft();
	keepProvider = false;
	ratioSource = "default";
	composer = eligible
		? derivedComposer(eligible, prompt)
		: id === zImageModel.id
			? { model: id, request: createZImageDraft(operation, prompt), privateName: "" }
			: {
					model: seedreamModel.id,
					request: {
						...createSeedreamDraft(
							data.seedreamChoices,
							data.eligibleProviders[0] ?? null,
							operation,
						),
						prompt,
					},
					references: createReferenceDraft(),
				};
	previewIndex = 0;
}
function switchOperation(operation: ImageQueueOperation) {
	if (composer.model !== "derived") return;
	const row = queueRow(composer.provider, composer.request.model, operation);
	if (!row || row.key.operation === composer.request.operation) return;
	editDraft();
	const next = derivedComposer(row, composer.request.prompt);
	if (parentJob) {
		next.request.continues = parentJob;
		// Both operations share these options. A missing size or tier still needs a choice.
		next.request.options = composer.request.options;
	}
	composer = next;
	ratioSource = parentJob ? "chosen" : "default";
	previewIndex = 0;
}
// An operation switch remounts the fields; only this switch returns focus to Operation.
let operationFocus = $state(false);
async function chooseOperation(operation: ImageQueueOperation) {
	operationFocus = true;
	switchOperation(operation);
	await tick();
	operationFocus = false;
}
const derivedRow = $derived(
	composer.model === "derived"
		? queueRow(composer.provider, composer.request.model, composer.request.operation)
		: null,
);
const linksOnly = $derived(!!derivedRow && isLocalizedKey(derivedRow.key));
const roleCounts = $derived(
	composer.model === "derived" && linksOnly
		? maskSources(composer.guideSources.length)
		: composer.model === "derived" && (elementViews || composer.request.guides)
			? {
					references: composer.sources.length,
					...(elementViews ? { elementViews } : { guides: composer.guideSources.length }),
					named: derivedRow?.references?.elements === "named",
				}
			: undefined,
);
const stageGif = $derived(!!derivedRow && offersBriaGif(derivedRow.key));
const derivedOffered = $derived.by(() => {
	if (composer.model !== "derived") return [];
	const { provider } = composer;
	const { model } = composer.request;
	return derivedOperations.filter((operation) => !!queueRow(provider, model, operation));
});
// The derived draft as signed: each reference and guide a public URL, or a file slot by position.
const derivedDraft = $derived.by((): DerivedDraft | null => {
	if (composer.model !== "derived") return null;
	if (!composer.request.references && !elementViews) return composer.request;
	const signed = (list: readonly SeedreamReference[]) =>
		list.map((source): NonNullable<DerivedDraft["references"]>[number] =>
			source.kind === "url" ? { kind: "url", url: source.url } : { kind: "file" },
		);
	return {
		...composer.request,
		references: signed(elementViews ? (editSources() ?? []) : composer.sources),
		...(elementViews && { elementViews }),
		...(composer.request.guides && { guides: signed(composer.guideSources) }),
	};
});
const derivedCheck = $derived(
	derivedDraft && derivedRow && catalog
		? checkImageFields(derivedRow, derivedDraft, catalog.guidanceFor(derivedRow.key).imageCount)
		: null,
);
// The active model's exact Poyo.ai ID: a derived row's, Z-Image's, or Seedream 5.5's on Poyo.ai.
const derivedConnected = $derived(
	derivedRow?.key.provider === "toapis"
		? data.eligibleProviders.includes("toapis")
		: data.zImageConnected,
);
const poyoModel = $derived(
	composer.model === "derived"
		? derivedRow?.key.provider === "poyo"
			? derivedRow.key.model
			: undefined
		: composer.model === "z-image"
			? zImageModel.id
			: composer.request.provider === "poyo"
				? seedreamRoutes.poyo.model
				: undefined,
);
const refusedAt = $derived(
	data.refusals.find((refusal) => refusal.model === poyoModel)?.refusedAt ?? null,
);
// One duplicate rule across both roles: a set that includes a source image says which reference
// image repeats it; any other set names its slots, by role where the row has roles.
const duplicateWarning = $derived.by(() => {
	const sources = editSources();
	if (!sources) return null;
	const roles = roleCounts;
	const crosses = (positions: readonly number[]) =>
		!!roles && positions[0] <= roles.references && (positions.at(-1) ?? 0) > roles.references;
	const positions = duplicateReferenceSlots(sources);
	if (positions) {
		if (crosses(positions)) return repeatMessage(positions[0], positions[1], roles);
		const kind = sources[positions[0] - 1]?.kind === "file" ? "file" : "URL";
		return `${capitalised(labelList(positions, roles, "reference image"))} use the same ${kind}.`;
	}
	const same = localCopies.duplicates();
	if (!same.length) return null;
	if (crosses(same)) return repeatMessage(same[0], same.at(-1) as number, roles);
	return `${capitalised(labelList(same, roles, "reference image"))} are the same file.`;
});
const seedream = $derived(
	composer.model === "seedream-5.5"
		? validateSeedreamDraft(data.seedreamChoices, composer.request, data.eligibleProviders)
		: null,
);
const zImage = $derived(composer.model === "z-image" ? checkZImageFields(composer.request) : null);
const active = $derived.by(() => {
	if (derivedCheck?.ok && derivedRow && composer.model === "derived") {
		// A file slot keeps its placeholder here; Review shows it as a local image.
		const request = buildDerivedFor(derivedRow, derivedCheck.draft);
		const format =
			derivedCheck.draft.options.output_format ??
			derivedCheck.draft.options["metadata.output_format"] ??
			derivedCheck.draft.options[geminiOutput.mime];
		const sources = derivedRow.references ? (editSources() ?? []) : [];
		return {
			entry: { key: derivedRow.key },
			derivedTemplate: request,
			review: createImageReview(
				{
					provider: derivedRow.key.provider,
					// A series is an edit only while it carries references (S9).
					operation: derivedRow.references && sources.length ? "edit" : "generate",
					references: sources,
					...(typeof format === "string" && { outputFormat: format }),
					stated: statedOutput(derivedRow, request.body.input ?? request.body),
				},
				request,
			),
		};
	}
	if (zImage?.ok) {
		const { input } = zImage;
		return {
			entry:
				releasedImageOperations.find(
					(entry) => entry.modelId === input.model && entry.mode === input.operation,
				) ?? null,
			review: createImageReview(input, buildZImageRequest(input)),
		};
	}
	if (seedream?.ok) {
		const { input, entry } = seedream;
		return {
			entry,
			review: createImageReview(
				input,
				buildSeedreamRequest(input, (source) =>
					source.kind === "url" ? source.url : "[local image]",
				),
			),
		};
	}
	return null;
});
// The previewed slot: its reference and, on a second-role edit, its name by role. The guide group's
// positions follow the source slots, filled or not.
const preview = $derived.by(() => {
	if (composer.model !== "derived" || !composer.request.guides)
		return {
			reference: editSources()?.[previewIndex],
			name:
				capitalised(elementLabel(previewIndex + 1, roleCounts) ?? "") ||
				// Without any view the pane shows the first element's empty slot.
				(elementViews && derivedRow?.references?.max === 0 ? "@Element1 frontal view" : undefined),
		};
	if (linksOnly)
		return {
			reference: editSources()?.[previewIndex],
			name: capitalised(slotLabel(previewIndex + 1, roleCounts)),
		};
	const offset = composer.references.slots.length;
	return previewIndex < offset
		? { reference: composer.sources[previewIndex], name: "Source image" }
		: {
				reference: composer.guideSources[previewIndex - offset],
				name: `Reference image ${previewIndex - offset + 1}`,
			};
});
$effect(() => {
	if (rememberDraft || !stageGif) return;
	const source = editSources()?.[0];
	const copy = localCopies.at(1);
	if (source?.kind === "file" && copy?.file === source.file && copy.stage?.mime === "image/gif")
		editDraft();
});
$effect(() => {
	// A draft from Jobs belongs to this view. The ordinary draft survives separately in memory.
	if (rememberDraft) {
		memory.draft = composer;
		memory.ratioSource = ratioSource;
	}
});
</script>
<svelte:head><title>Image Studio · Siluet</title></svelte:head>
{#if continuationBlocked}
	<h1>Image Studio</h1>
	<p class={requestHelp} role="status">{prefillNotice || "Checking the earlier job…"}</p>
	<button type="button" class={referenceAction} onclick={startFresh}>Start fresh</button>
{:else if catalog}
	{@const reviewCatalog = catalog}
	<ImageComposer
		bind:this={shell}
		linksOnly={linksOnly || !!parentJob}
		{stageGif}
		previewCopy={reviewCatalog.review.sourcePreview}
		modelId={reviewOnly ? pickerToken(reviewOnly) : composerModel}
		family={reviewOnly
			? reviewOnlyFamily("image", reviewOnly.provider)
			: composer.model === "derived"
				? reviewOnlyFamily("image", composer.provider)
				: (composer.model === "z-image" ? zImageModel : seedreamModel).family}
		reviewOnly={!!reviewOnly}
		locked={!!pending}
		modelGroups={data.modelGroups}
		onModel={switchModel}
		reviewHref={`#${reviewOnly ? reviewOnlyHeadingId : headingId}`}
		operation={withReferences ? "edit" : "generate"}
		{previewIndex}
		reference={composer.model === "z-image"
			? composer.request.references[previewIndex]
			: preview.reference}
		previewName={preview.name}
	>
		{#snippet fields()}
			{#if parentJob || prefillNotice}
				<p
					bind:this={prefillStatus}
					class={[requestHelp, css({ overflowWrap: "anywhere" })]}
					role="status"
					tabindex="-1"
				>
					{parentJob ? `Continuing job ${parentJob}` : prefillNotice}
				</p>
			{/if}
			{#if parentJob}
				<button type="button" class={referenceAction} onclick={startFresh} disabled={!!pending}>
					Start fresh
				</button>
			{/if}
			{#if heldPrefill && composer.model === "seedream-5.5"}
				<!-- A prompt edit alone must not remember the fallback model as a selection. -->
				<ImagePrompt
					copy={reviewCatalog.review.fields.prompt}
					bind:prompt={composer.request.prompt}
					operation="generate"
					onEdit={cancelPrefill}
				/>
			{/if}
			<div
				class={setAside}
				hidden={!!reviewOnly}
				oninputcapture={editField}
				onchangecapture={editField}
				onsubmitcapture={cancelPrefill}
			>
				{#key draftVersion}
					{#if !heldPrefill && composer.model === "seedream-5.5" && seedream}
						<SeedreamFields
							choices={data.seedreamChoices}
							guidance={reviewCatalog.review.seedream}
							prompts={reviewCatalog.review.fields.prompt}
							onEdit={editDraft}
							{keepProvider}
							eligibleProviders={data.eligibleProviders}
							unavailableProviders={data.unavailableProviders}
							bind:draft={composer.request}
							bind:referenceDraft={composer.references}
							bind:ratioSource
							validation={seedream}
							{duplicateWarning}
							{localCopies}
							bind:previewIndex
							focusPreview={() => shell?.focusPreview()}
						/>
					{:else if composer.model === "derived" && derivedRow}
						{#key `${derivedRow.key.provider} ${derivedRow.key.model} ${derivedRow.key.operation}`}
							<DerivedImageFields
								onEdit={editDraft}
								bind:draft={composer.request}
								bind:sources={composer.sources}
								bind:guideSources={composer.guideSources}
								bind:referenceDraft={composer.references}
								bind:museTier={composer.museTier}
								bind:previewIndex
								bind:ratioSource
								row={derivedRow}
								guidance={reviewCatalog.guidanceFor(derivedRow.key)}
								copy={reviewCatalog.review.fields}
								operations={derivedOffered}
								onOperation={chooseOperation}
								focusOperation={operationFocus}
								connected={derivedConnected}
								{localCopies}
								{duplicateWarning}
								focusPreview={() => shell?.focusPreview()}
								errors={derivedCheck && !derivedCheck.ok ? derivedCheck.errors : {}}
							/>
						{/key}
					{:else if composer.model === "z-image"}
						<ZImageFields
							copy={reviewCatalog.review.fields}
							onEdit={editDraft}
							bind:draft={composer.request}
							bind:privateName={composer.privateName}
							connected={data.zImageConnected}
							promptError={zImage && !zImage.ok ? zImage.errors.prompt : undefined}
						/>
					{/if}
				{/key}
			</div>
		{/snippet}
		{#snippet reviewPanel()}
			{#if reviewOnly}
				<ReviewOnlyPanel row={reviewOnly} headingId={reviewOnlyHeadingId} />
			{/if}
			<div class={setAside} hidden={!!reviewOnly}>
				{#key draftVersion}
					<ImageReview
						{cancelPrefill}
						{ratioSource}
						held={!!reviewOnly}
						catalog={reviewCatalog}
						modelId={composer.model === "derived" ? composer.request.model : composer.model}
						connected={composer.model === "seedream-5.5"
							? composer.request.provider !== null &&
								data.eligibleProviders.includes(composer.request.provider)
							: derivedConnected}
						entry={active?.entry ?? null}
						review={active?.review ?? null}
						derivedTemplate={active?.derivedTemplate}
						draft={derivedDraft ?? composer.request}
						referenceLabels={editSlots().map((slot) => referenceLabel(slot.identity))}
						{duplicateWarning}
						{headingId}
						feeds={data.pricingFeeds}
						nowMs={data.pricingNowMs}
						provider={composer.model === "seedream-5.5"
							? (composer.request.provider ?? undefined)
							: (derivedRow?.key.provider ?? "poyo")}
						operation={withReferences ? "edit" : "generate"}
						catalogRow={derivedRow ?? null}
						{refusedAt}
						{localCopies}
						bind:pending
					/>
				{/key}
			</div>
		{/snippet}
	</ImageComposer>
{:else if catalog === null}
	<p class={requestHelp} role="status">
		Image Studio couldn't load its model options. Reload the page.
	</p>
{/if}
