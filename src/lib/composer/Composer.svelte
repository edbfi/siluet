<script lang="ts">
import { tick, untrack } from "svelte";
import Icon from "#lib/components/Icon.svelte";
import { attachmentIds } from "#lib/core/form/request.ts";
import { type ModelSpec, modelKey } from "#lib/core/model.ts";
import { nameIn } from "#lib/core/model-names.ts";
import { caution, label, note } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { Composer, type ComposerProps, emptyDraft, setComposer } from "./composer.svelte.ts";
import Fields from "./Fields.svelte";
import { goTo } from "./focus.ts";
import Help from "./Help.svelte";
import JobsPerSend from "./JobsPerSend.svelte";
import ModelPicker from "./ModelPicker.svelte";
import RequestDetails from "./RequestDetails.svelte";
import SendBar from "./SendBar.svelte";
import { unlistedIn } from "./values.ts";
import WaitingFiles from "./WaitingFiles.svelte";

let { draft = $bindable(emptyDraft), ...rest }: ComposerProps = $props();

const id = $props.id();
const composer = setComposer(
	new Composer(() => rest, {
		get draft() {
			return draft;
		},
		set draft(next) {
			draft = next;
		},
	}),
);

let root: HTMLElement;
let detailsOpen = $state(false);
const { common, more } = $derived(composer.arranged);
const attachments = $derived(composer.draft.attachments);
const attached = $derived(attachments.map(({ kind }) => kind));
const about = $derived(
	composer.spec && composer.helpText(composer.spec.description, composer.spec.title),
);
const setInMore = $derived(
	more.filter((field) => composer.draft.values[field.name] !== undefined).length,
);

let moreOpen = $state(false);
/** One text, so that other edits do not open what the user has folded. */
const filesInMore = $derived(
	more.flatMap(({ name }) => attachmentIds(composer.draft.values[name])).join(),
);
// A file that went there would be out of sight.
$effect(() => {
	if (filesInMore) moreOpen = true;
});

async function choose(spec: ModelSpec) {
	composer.chooseModel(spec);
	moreOpen = !!filesInMore;
	if (!matchMedia("(max-width: 900px)").matches) return;
	// The combobox returns focus to its search field on the next frame.
	await tick();
	requestAnimationFrame(() => {
		if (!root?.isConnected || !composer.spec || modelKey(composer.spec) !== modelKey(spec)) return;
		const first = composer.needed[0]?.[0]?.path;
		if (first) goTo(first);
		else if (!composer.draft.values.prompt) goTo(["prompt"]);
	});
}

/** Brings a file of the draft into view, with the form around it. */
async function reveal(file: string) {
	if (filesInMore.includes(file)) moreOpen = true;
	await tick();
	if (!root) return;
	const tile = [...root.querySelectorAll<HTMLElement>("[data-file]")].find(
		({ dataset }) => dataset.file === file,
	);
	root.scrollIntoView({ block: "start" });
	tile?.scrollIntoView({ block: "nearest" });
	tile?.focus({ preventScroll: true });
}

$effect(() => {
	if (!draft.arrived?.length) return;
	const file = untrack(() => composer.settle());
	// Someone who went on in the form meanwhile is not interrupted.
	if (file && !root.contains(document.activeElement)) untrack(() => void reveal(file));
});

function sendByKey(event: KeyboardEvent) {
	if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.defaultPrevented) return;
	const target = event.target as Element;
	if (
		!(root.contains(target) || target === document.body) ||
		target.closest("dialog, [data-enhancer]")
	)
		return;
	event.preventDefault();
	if (!event.repeat && !event.isComposing) composer.send();
}

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files");

function paste(event: ClipboardEvent) {
	const files = [...(event.clipboardData?.files ?? [])];
	// Copied document text can bring a picture of itself. The text is what was meant.
	if (!files.length || event.clipboardData?.types.includes("text/plain")) return;
	event.preventDefault();
	if (event.target instanceof Element && event.target.closest("[data-enhancer]")) return;
	composer.addFiles(files);
}
</script>

<svelte:window onkeydown={sendByKey} />

<section
	bind:this={root}
	class={css({
		containerType: "inline-size",
		minWidth: 0,
		display: "flex",
		flexDirection: "column",
		flex: "1 0 auto",
		gap: "1rem",
		// Keeps the studio's name in view above it.
		scrollMarginBlockStart: "5.5rem",
	})}
	aria-label="Request"
	ondragover={(event) => {
		if (hasFiles(event)) event.preventDefault();
	}}
	ondrop={(event) => {
		if (!hasFiles(event)) return;
		event.preventDefault();
		if (event.target instanceof Element && event.target.closest("[data-enhancer]")) return;
		composer.addFiles([...(event.dataTransfer?.files ?? [])]);
	}}
	onpaste={paste}
>
	<div
		class={css({
			display: "grid",
			gap: "1.15rem",
			gridTemplateColumns: "minmax(0, 1fr)",
			// The bar below covers the end of the page, also when a field is focused by keyboard.
			"& :is(input, select, textarea, button, [data-field], [data-file])": {
				scrollMarginBlock: "1rem 10rem",
			},
		})}
	>
		{#if composer.waiting.length}
			<WaitingFiles
				model={composer.spec && nameIn(rest.models, composer.spec)}
				onuse={(file) => {
					composer.useWaiting(file);
					void reveal(file);
				}}
			/>
		{/if}
		<div class={css({ display: "grid", gap: "0.35rem" })}>
			<ModelPicker
				models={rest.models}
				providers={rest.providers}
				selected={composer.spec}
				{attached}
				missing={!composer.spec && !!composer.draft.model}
				recent={rest.recentModels}
				onchoose={choose}
			/>
			{#if about && composer.spec}
				<Help id={`${id}-model-help`} text={about} about={composer.spec.title} />
			{:else if !composer.spec && composer.draft.model}
				<p class={note}>
					This model is not in the catalog. Choose another one. Your values are kept.
				</p>
			{/if}
		</div>
		{#if composer.fileNotice}
			<p class={caution} role="status">{composer.fileNotice}</p>
		{/if}
		{#if composer.spec && composer.leftOut.length}
			<p class={note} role="status">
				Not used with {nameIn(rest.models, composer.spec)}: {composer.leftOut.join(", ")}. Kept for
				a model that takes {composer.leftOut.length === 1 ? "it" : "them"}.
			</p>
		{/if}
		{#if composer.spec}
			{const values = $derived(composer.draft.values)}
			<Fields
				fields={common}
				path={[]}
				{values}
				unlisted={unlistedIn(values, composer.fields)}
				onchange={(next) => composer.change(next)}
			>
				{#if composer.provider?.connected && !composer.draft.continues}
					<JobsPerSend />
				{/if}
			</Fields>
			{#if more.length}
				<details bind:open={moreOpen} class={css({ borderBlockStart: "1px solid {colors.line}" })}>
					<summary
						class={[
							label,
							css({
								display: "flex",
								alignItems: "center",
								gap: "0.55rem",
								listStyle: "none",
								minHeight: "44px",
								paddingBlock: "0.75rem",
								cursor: "pointer",
								"&::-webkit-details-marker": { display: "none" },
								_hover: { color: "accent" },
								"& > svg:last-child": { marginInlineStart: "auto" },
								"&:is(details[open] > summary) > svg:last-child": { transform: "rotate(90deg)" },
							}),
						]}
					>
						<Icon name="settings" /> More options
						<span class={css({ color: "muted", fontWeight: 400 })}>
							{setInMore ? `${setInMore} of ${more.length} set` : more.length}
						</span><Icon name="forward" />
					</summary>
					<Fields fields={more} path={[]} {values} onchange={(next) => composer.change(next)} />
				</details>
			{/if}
			{#if detailsOpen}
				<RequestDetails id={`${id}-details`} />
			{/if}
		{/if}
	</div>
	{#if composer.spec}
		<SendBar detailsId={`${id}-details`} bind:detailsOpen />
	{/if}
</section>
