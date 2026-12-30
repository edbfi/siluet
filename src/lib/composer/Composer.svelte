<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import { caution, label, note } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { Composer, type ComposerProps, emptyDraft, setComposer } from "./composer.svelte.ts";
import Fields from "./Fields.svelte";
import { arrange } from "./fields.ts";
import Help from "./Help.svelte";
import JobsPerSend from "./JobsPerSend.svelte";
import ModelPicker from "./ModelPicker.svelte";
import RequestDetails from "./RequestDetails.svelte";
import SendBar from "./SendBar.svelte";
import { unlistedIn } from "./values.ts";

let {
	models,
	enhancer,
	providers,
	draft = $bindable(emptyDraft),
	uploads,
	reconnecting,
	failedSends,
	earlierJobs,
	validate,
	estimate,
	onsend,
	onattach,
	ondetach,
	onretry,
}: ComposerProps = $props();

const id = $props.id();
const composer = setComposer(
	new Composer({
		get enhancer() {
			return enhancer;
		},
		get models() {
			return models;
		},
		get providers() {
			return providers;
		},
		get draft() {
			return draft;
		},
		set draft(next) {
			draft = next;
		},
		get uploads() {
			return uploads;
		},
		get reconnecting() {
			return reconnecting;
		},
		get failedSends() {
			return failedSends;
		},
		get earlierJobs() {
			return earlierJobs;
		},
		validate: (schema, value) => validate(schema, value),
		estimate: (price, request) => estimate(price, request),
		onsend: (sending) => onsend(sending),
		onattach: (attachment) => onattach(attachment),
		ondetach: (id) => ondetach(id),
		onretry: (id, unchanged) => onretry(id, unchanged),
	}),
);

let root: HTMLElement;
let detailsOpen = $state(false);
const { common, more } = $derived(arrange(composer.fields));
const setInMore = $derived(
	more.filter((field) => composer.draft.values[field.name] !== undefined).length,
);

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
			"& :is(input, select, textarea, button)": { scrollMarginBlock: "1rem 10rem" },
		})}
	>
		<div class={css({ display: "grid", gap: "0.35rem" })}>
			<ModelPicker
				{models}
				{providers}
				selected={composer.spec}
				missing={!composer.spec && !!composer.draft.model}
				recent={earlierJobs?.map((job) => job.model)}
				onchoose={(spec) => composer.chooseModel(spec)}
			/>
			{#if composer.spec?.description}
				<Help id={`${id}-model-help`} text={composer.spec.description} />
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
				Not used with {composer.spec.title}: {composer.leftOut.join(", ")}. Kept for a model that
				takes {composer.leftOut.length === 1 ? "it" : "them"}.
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
				<details class={css({ borderBlockStart: "1px solid {colors.line}" })}>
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
