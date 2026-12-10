<script lang="ts">
import { tick, untrack } from "svelte";
import DerivedImageFields from "#lib/components/image-studio/DerivedImageFields.svelte";
import {
	type ComposerDraft,
	createGuideDraft,
	createReferenceDraft,
	getImageDraftContext,
	referenceLabel,
	restoredRatioSource,
} from "#lib/components/image-studio/draft-context.ts";
import ImageComposer from "#lib/components/image-studio/ImageComposer.svelte";
import ImageReview from "#lib/components/image-studio/ImageReview.svelte";
import { LocalCopies } from "#lib/components/image-studio/local-copy.svelte.ts";
import { setAside } from "#lib/components/image-studio/request-styles.ts";
import SeedreamFields from "#lib/components/image-studio/SeedreamFields.svelte";
import ZImageFields from "#lib/components/image-studio/ZImageFields.svelte";
import ReviewOnlyPanel from "#lib/components/media-catalog/ReviewOnlyPanel.svelte";
import { offersBriaGif } from "#lib/shared/image-studio/bria-gif.ts";
import {
	buildDerivedFor,
	createDerivedDraft,
	type DerivedDraft,
	validateDerivedDraft,
} from "#lib/shared/image-studio/derived.ts";
import { statedOutput } from "#lib/shared/image-studio/derived-review.ts";
import {
	isBriaWebpKey,
	isQwenWebpKey,
	qwenWebpProfile,
	qwenWebpProfileHeader,
} from "#lib/shared/image-studio/local-webp.ts";
import {
	capitalised,
	duplicateReferenceSlots,
	isWebpReferenceFile,
	labelList,
	repeatMessage,
	type SeedreamReference,
	stageableReferences,
} from "#lib/shared/image-studio/references.ts";
import { createImageReview } from "#lib/shared/image-studio/review.ts";
import {
	buildSeedreamRequest,
	createSeedreamDraft,
	validateSeedreamDraft,
} from "#lib/shared/image-studio/seedream.ts";
import {
	buildZImageRequest,
	createZImageDraft,
	validateZImageDraft,
} from "#lib/shared/image-studio/z-image.ts";
import { queueRowFor } from "#lib/shared/media-catalog/image-queue.ts";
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
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
const memory = getImageDraftContext();
const headingId = "studio-review-title";
const reviewOnlyHeadingId = "studio-review-only-title";
let composer = $state<ComposerDraft>(
	untrack(
		() =>
			memory.draft ?? {
				model: "seedream-5.5",
				request: createSeedreamDraft(data.eligibleProviders[0] ?? null),
				references: createReferenceDraft(),
			},
	),
);
// The references an edit composer holds, with their files, in position order: Seedream 5.5's, or
// a derived edit's, followed by its guides on a row with a second-role input (G6b).
const editSources = (): readonly SeedreamReference[] | null =>
	composer.model === "seedream-5.5"
		? composer.request.operation === "edit"
			? composer.request.references
			: null
		: composer.model === "derived" && composer.request.references
			? [...composer.sources, ...(composer.request.guides ? composer.guideSources : [])]
			: null;
/**
 * The slots behind `editSources()`, in the same order. A second-role row lists only each group's
 * filled slots, so a guide attached beside an empty source slot keeps its own slot's key.
 */
const editSlots = () =>
	composer.model === "z-image"
		? []
		: composer.model === "derived" && composer.request.guides
			? [
					...composer.references.slots.slice(0, composer.sources.length),
					...(composer.references.guides ?? []).slice(0, composer.guideSources.length),
				]
			: [...composer.references.slots, ...(composer.references.guides ?? [])];
// A second-role edit's role counts, which name each slot by role (G6b).
const roleCounts = $derived(
	composer.model === "derived" && composer.request.guides
		? { references: composer.sources.length, guides: composer.guideSources.length }
		: undefined,
);
const qwenWebp = () => !!derivedRow && isQwenWebpKey(derivedRow.key);
// Siluet cleans each attached local file as soon as it is attached, in its own draft.
const localCopies = new LocalCopies(
	() => {
		const sources = editSources();
		if (composer.model === "z-image" || !sources) return null;
		const bria = !!derivedRow && isBriaWebpKey(derivedRow.key);
		if (
			!stageableReferences(
				sources,
				bria || (qwenWebp() && sources.length === 1),
				!!derivedRow && offersBriaGif(derivedRow.key),
			)
		)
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
// Where the derived edit's shape field value came from (G15); a new model or operation starts over.
let ratioSource = $state<RatioSource>(untrack(() => restoredRatioSource(memory)));
let shell: ReturnType<typeof ImageComposer>;
let previewIndex = $state(0);
// A Review-only row sets the composer's draft aside, so nothing can queue. The draft's fields and
// Review stay mounted, hidden, so a lost Queue's Retry and any file check survive.
let reviewOnly = $state.raw<ReviewOnlyRow | null>(null);
let pending = $state<"review" | "queue" | null>(null);
// A Queue-eligible derived row for one operation, by its provider and exact model ID.
const queueRow = (
	provider: PickerProvider,
	model: string,
	operation: ImageQueueOperation = "text-to-image",
) =>
	queueRowFor(
		provider === "poyo"
			? { provider, model, route: "POST /api/generate/submit", operation }
			: { provider, model, route: "POST /v1/images/generations", operation },
	);
const derivedOperations: readonly ImageQueueOperation[] = [
	"text-to-image",
	"reference-image-edit",
	"image-background-removal",
	"sequential-image-set",
];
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
		references: row.guides ? createGuideDraft() : createReferenceDraft(),
		sources: [],
		guideSources: [],
	};
}
function switchModel(id: string) {
	reviewOnly = data.reviewOnlyImageRows.find((row) => pickerToken(row) === id) ?? null;
	if (reviewOnly) return;
	const { prompt } = composer.request;
	const operation = editing ? "edit" : "generate";
	if (id === composerModel) return;
	// The same kind of request where the model offers it, else the model's first.
	const preferred = editing ? "reference-image-edit" : "text-to-image";
	const derived = parsePickerToken(id);
	const eligible =
		derived &&
		(queueRow(derived.provider, derived.model, preferred) ??
			derivedOperations
				.map((candidate) => queueRow(derived.provider, derived.model, candidate))
				.find((row) => !!row));
	ratioSource = "default";
	composer = eligible
		? derivedComposer(eligible, prompt)
		: id === zImageModel.id
			? { model: id, request: createZImageDraft(operation, prompt), privateName: "" }
			: {
					model: seedreamModel.id,
					request: { ...createSeedreamDraft(data.eligibleProviders[0] ?? null, operation), prompt },
					references: createReferenceDraft(),
				};
	previewIndex = 0;
}
function switchOperation(operation: ImageQueueOperation) {
	if (composer.model !== "derived") return;
	const row = queueRow(composer.provider, composer.request.model, operation);
	if (!row || row.key.operation === composer.request.operation) return;
	composer = derivedComposer(row, composer.request.prompt);
	ratioSource = "default";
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
const derivedOffered = $derived.by(() => {
	if (composer.model !== "derived") return [];
	const { provider } = composer;
	const { model } = composer.request;
	return derivedOperations.filter((operation) => !!queueRow(provider, model, operation));
});
// The derived draft as signed: each reference and guide a public URL, or a file slot by position.
const derivedDraft = $derived.by((): DerivedDraft | null => {
	if (composer.model !== "derived") return null;
	if (!composer.request.references) return composer.request;
	const signed = (list: readonly SeedreamReference[]) =>
		list.map((source): NonNullable<DerivedDraft["references"]>[number] =>
			source.kind === "url" ? { kind: "url", url: source.url } : { kind: "file" },
		);
	return {
		...composer.request,
		references: signed(composer.sources),
		...(composer.request.guides && { guides: signed(composer.guideSources) }),
	};
});
const derivedCheck = $derived(
	derivedDraft && derivedRow ? validateDerivedDraft(derivedRow, derivedDraft) : null,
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
		? validateSeedreamDraft(composer.request, data.eligibleProviders)
		: null,
);
const zImage = $derived(
	composer.model === "z-image" ? validateZImageDraft(composer.request) : null,
);
const active = $derived.by(() => {
	if (derivedCheck?.ok && derivedRow && composer.model === "derived") {
		// A file slot keeps its placeholder here; Review shows it as a local image.
		const request = buildDerivedFor(derivedRow, derivedCheck.draft);
		const format =
			derivedCheck.draft.options.output_format ??
			derivedCheck.draft.options["metadata.output_format"];
		const sources = derivedRow.references ? (editSources() ?? []) : [];
		return {
			entry: { key: derivedRow.key, evidence: derivedRow.d4 },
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
		return { reference: editSources()?.[previewIndex], name: undefined };
	const offset = composer.references.slots.length;
	return previewIndex < offset
		? { reference: composer.sources[previewIndex], name: "Source image" }
		: {
				reference: composer.guideSources[previewIndex - offset],
				name: `Reference image ${previewIndex - offset + 1}`,
			};
});
$effect(() => {
	memory.draft = composer;
	memory.ratioSource = ratioSource;
});
</script>
<svelte:head><title>Image Studio · Siluet</title></svelte:head>
<ImageComposer
	bind:this={shell}
	modelId={reviewOnly ? pickerToken(reviewOnly) : composerModel}
	stageGif={!!derivedRow && offersBriaGif(derivedRow.key)}
	family={reviewOnly
		? reviewOnlyFamily("image", reviewOnly.provider)
		: composer.model === "derived"
			? reviewOnlyFamily("image", composer.provider)
			: (composer.model === "z-image" ? zImageModel : seedreamModel).family}
	reviewOnly={!!reviewOnly}
	locked={!!pending}
	queueImageRows={data.queueImageRows}
	reviewOnlyImageRows={data.reviewOnlyImageRows}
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
		<div class={setAside} hidden={!!reviewOnly}>
			{#if composer.model === "seedream-5.5" && seedream}
				<SeedreamFields
					eligibleProviders={data.eligibleProviders}
					unavailableProviders={data.unavailableProviders}
					bind:draft={composer.request}
					bind:referenceDraft={composer.references}
					validation={seedream}
					{duplicateWarning}
					{localCopies}
					bind:previewIndex
					focusPreview={() => shell.focusPreview()}
				/>
			{:else if composer.model === "derived" && derivedRow}
				{#key `${derivedRow.key.provider} ${derivedRow.key.model} ${derivedRow.key.operation}`}
					<DerivedImageFields
						bind:draft={composer.request}
						bind:sources={composer.sources}
						bind:guideSources={composer.guideSources}
						bind:referenceDraft={composer.references}
						bind:previewIndex
						bind:ratioSource
						row={derivedRow}
						operations={derivedOffered}
						onOperation={chooseOperation}
						focusOperation={operationFocus}
						connected={derivedConnected}
						{localCopies}
						{duplicateWarning}
						focusPreview={() => shell.focusPreview()}
						errors={derivedCheck && !derivedCheck.ok ? derivedCheck.errors : {}}
					/>
				{/key}
			{:else if composer.model === "z-image"}
				<ZImageFields
					bind:draft={composer.request}
					bind:privateName={composer.privateName}
					connected={data.zImageConnected}
					promptError={zImage && !zImage.ok ? zImage.errors.prompt : undefined}
				/>
			{/if}
		</div>
	{/snippet}
	{#snippet reviewPanel()}
		{#if reviewOnly}
			<ReviewOnlyPanel row={reviewOnly} headingId={reviewOnlyHeadingId} />
		{/if}
		<div class={setAside} hidden={!!reviewOnly}>
			<ImageReview
				modelId={composer.model === "derived" ? composer.request.model : composer.model}
				connected={composer.model === "seedream-5.5"
					? !!composer.request.provider
					: derivedConnected}
				entry={active?.entry ?? null}
				review={active?.review ?? null}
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
		</div>
	{/snippet}
</ImageComposer>
