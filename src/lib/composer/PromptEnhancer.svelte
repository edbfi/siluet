<script lang="ts">
import { onDestroy, onMount, type Snippet, tick, untrack } from "svelte";
import { MediaQuery } from "svelte/reactivity";
import Icon from "#lib/components/Icon.svelte";
import {
	type EnhanceInput,
	type EnhanceResult,
	type EnhancerConfig,
	instructionLimit,
	promptLimit,
} from "#lib/core/enhancer.ts";
import type { OutputKind } from "#lib/core/model.ts";
import { modelsKey } from "#lib/jobs/live.svelte.ts";
import { getWorkspace } from "#lib/jobs/workspace.svelte.ts";
import { caution, controlBase, label, note, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { studioButton } from "#styled-system/recipes";
import { invalidate, replaceState } from "$app/navigation";
import { page } from "$app/state";
import formats from "../../../prompts/formats.json";
import { changes } from "./changes.ts";
import { getComposer } from "./composer.svelte.ts";
import { attachmentIds } from "./values.ts";

let {
	original,
	heading,
	id,
	output,
	config,
	prompt,
	onchange,
}: {
	original: Snippet;
	heading: Snippet;
	id: string;
	output: OutputKind;
	config: EnhancerConfig & { creativeSuggestions: boolean };
	prompt: string;
	onchange: (value: string) => void;
} = $props();

const composer = getComposer();
const workspace = getWorkspace();
const review = workspace.reviews[untrack(() => output)];
let mounted = true;
const mobile = new MediaQuery("(max-width: 700px)");
const format = $derived(formats[output]);
const settings = $derived(`/settings/enhancer?return=/${output}`);
const files = $derived(attachmentIds(composer.request));
const references = $derived(files.map((file) => composer.attachment(file)?.kind));
const identity = $derived(JSON.stringify([prompt, files, config.revision]));
let open = $state(false);
let dialog = $state<HTMLDialogElement>();
let compare = $state(false);
let undo = $state<{ before: string; after: string }>();
let followUp = $state("");
const stale = $derived(!!review.source && review.source !== identity);
const asking = $derived(review.candidate === undefined);
const text = $derived(review.candidate ?? prompt);
const problem = $derived(
	composer.jsonError
		? "Fix the JSON in Request details first."
		: !text.trim()
			? "Write a prompt first."
			: text.length > promptLimit
				? "Shorten the prompt before sending it to the text model."
				: "",
);
const busy = $derived(!!review.pending);
const trigger = $derived(`${id}-enhancer`);

function focus(target: string) {
	void tick().then(() => document.getElementById(target)?.focus());
}

onMount(() => {
	const url = new URL((page.shallow?.url ?? page.url).href);
	if (!url.searchParams.has("enhancer")) return;
	followUp = url.searchParams.get("enhancer") ?? "";
	url.searchParams.delete("enhancer");
	replaceState(url, page.state);
	open = true;
	if (!mobile.current) focus(trigger);
});
$effect(() => {
	if (dialog && open && !dialog.open) dialog.showModal();
});
$effect(() => {
	if (undo && undo.after !== prompt) undo = undefined;
});
onDestroy(() => {
	mounted = false;
});

function reset() {
	workspace.clearReview(output);
	compare = false;
}

function dismiss() {
	reset();
	followUp = "";
	open = false;
	focus(id);
}

function apply() {
	if (!review.candidate?.trim() || stale || composer.jsonError || busy) return;
	undo = { before: prompt, after: review.candidate };
	onchange(review.candidate);
	dismiss();
}

function cancel() {
	review.pending?.abort();
	review.pending = undefined;
	review.error = "Stopped waiting. The provider may still process the request.";
}

async function request(action: EnhanceInput["action"], directions = "") {
	if (busy || problem || stale) return;
	const started = identity;
	review.error = "";
	const controller = new AbortController();
	review.pending = controller;
	const count = (kind: string) => references.filter((k) => k === kind).length;
	const input: EnhanceInput = {
		requestId: crypto.randomUUID(),
		revision: config.revision,
		output,
		action,
		prompt: text,
		instructions: directions,
		images: count("image"),
		videos: count("video"),
		audio: count("audio"),
	};
	try {
		const response = await fetch("/enhance", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(input),
			signal: controller.signal,
		});
		if (controller.signal.aborted) return;
		if (response.status === 413) {
			review.error = "Shorten the prompt or instructions before sending.";
			return;
		}
		if (!response.ok && response.status !== 400) throw new Error();
		const result: EnhanceResult = await response.json();
		if (controller.signal.aborted) return;
		if ("error" in result) {
			review.error = result.error;
			if (mounted && result.changed) await invalidate(modelsKey, true);
		} else if ("critique" in result) {
			review.critique = result;
			review.selected = [];
		} else {
			review.source = started;
			review.candidate = result.prompt;
			if (directions.trim()) followUp = "";
			if (action === "refine") review.revision++;
			compare = false;
			review.notes = false;
			review.critique = undefined;
			review.instructions = "";
			const active = document.activeElement;
			if (
				mounted &&
				open &&
				started === identity &&
				(active === document.body || active?.closest("[data-enhancer]"))
			)
				focus(mobile.current ? `${id}-formatted` : `${id}-result`);
		}
	} catch {
		if (!controller.signal.aborted)
			review.error = "No reply arrived. Check your text provider before requesting another.";
	} finally {
		if (review.pending === controller) review.pending = undefined;
	}
}

const stack = css({
	display: "grid",
	gridTemplateColumns: "minmax(0, 1fr)",
	gap: "0.65rem",
	minWidth: 0,
});
const row = css({
	display: "flex",
	alignItems: "center",
	justifyContent: "space-between",
	gap: "0.5rem",
	flexWrap: "wrap",
});
const fold = css({ background: "canvas", borderRadius: "9px", padding: "0.8rem", minWidth: 0 });
const action = css({
	display: "inline-flex",
	alignItems: "center",
	gap: "0.28rem",
	minHeight: "44px",
	fontSize: "0.85rem",
	fontWeight: 650,
	padding: 0,
	border: 0,
	color: "accent",
	background: "transparent",
	_hover: { textDecoration: "underline" },
	_disabled: { color: "muted" },
});
const buttons = css({ borderTop: "1px solid {colors.line}", paddingBlockStart: "0.7rem" });
const primary = [
	studioButton(),
	css({ minHeight: "44px", _disabled: { background: "line", color: "muted", cursor: "default" } }),
];
const tabs = css({
	display: "flex",
	gap: "1rem",
	alignItems: "center",
	"& button[aria-pressed=false]": { color: "muted" },
	"& button[aria-pressed=true]": { borderRadius: 0, boxShadow: "inset 0 -2px {colors.accent}" },
});
const reviewing = $derived(!mobile.current && open && !asking);
const editor = css.raw({
	fieldSizing: "content",
	resize: "vertical",
	lineHeight: 1.55,
	minHeight: "5rem",
	maxHeight: "48vh",
	fontSize: "1rem",
});
const paired = css({
	display: "grid",
	gridTemplateColumns: "minmax(0, 1fr)",
	gap: "1rem",
	alignItems: "start",
	"@container (min-width: 42rem)": { gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.15fr)" },
});
const bodyText = css({ whiteSpace: "pre-wrap", overflowWrap: "anywhere" });
</script>

{#snippet destination()}
	<a class={[note, css({ width: "fit-content", textUnderlineOffset: "0.18em" })]} href={settings}>
		Text via {config.model} · {new URL(config.base).host}
	</a>
	{#if files.length}
		<p class={note}>Shares counts of attached files. Files stay here.</p>
	{/if}
{/snippet}

{#snippet directions()}
	<label class={label} for={`${id}-instructions`}>Instructions</label>
	<textarea
		id={`${id}-instructions`}
		class={css(controlBase, editor)}
		rows="2"
		bind:value={review.instructions}
		maxlength={instructionLimit}
		disabled={busy}
		placeholder={output === "video"
			? "Hold the last frame for two seconds."
			: "Make the title smaller."}
	></textarea>
{/snippet}

{#snippet start()}
	{#if !config.base}
		<div class={[fold, row]}>
			<div class={css({ flex: "1 1 17rem" })}>
				<strong>Connect a text model</strong>
				<p class={note}>Use your own OpenAI-compatible provider to format and refine prompts.</p>
			</div>
			<a
				href={settings}
				class={css({
					display: "inline-flex",
					alignItems: "center",
					gap: "0.5rem",
					borderRadius: "7px",
					padding: "0.62rem 0.8rem",
					background: "accent",
					color: "accentInk",
					fontWeight: 650,
					textDecoration: "none",
					minHeight: "44px",
				})}
				>Set up in Settings <Icon name="forward" /></a
			>
		</div>
	{:else}
		<div class={[fold, stack]}>
			<div class={row}>
				<div class={[stack, css({ flex: "1 1 16rem" })]}>
					<div>
						<strong>Format for {format.name}</strong>
						<p class={note}>{format.description}</p>
					</div>
					{#if config.creativeSuggestions && followUp === "done"}
						<p class={note}>
							The text model can’t see your result.
							{config.early
								? "Describe what to keep or change."
								: "Format first, then describe what to keep or change."}
						</p>
					{:else if config.creativeSuggestions && followUp === "failed"}
						<p class={note}>
							Check the job message before revising. The text model can’t see the error.
						</p>
					{/if}
					{@render destination()}
				</div>
				{#if !config.early && !busy}
					<button
						class={[primary, mobile.current && css({ width: "100%" })]}
						type="button"
						disabled={!!problem || stale}
						onclick={() => request("format")}
					>
						Format prompt
					</button>
				{/if}
			</div>
			{#if config.early}
				{@render directions()}
				{#if !busy}
					<button
						class={[primary, css({ justifySelf: "end" })]}
						type="button"
						disabled={!!problem || stale}
						onclick={() => request("format", review.instructions)}
					>
						{review.instructions.trim() ? "Format with instructions" : "Format prompt"}
					</button>
				{/if}
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet result()}
	<div class={stack}>
		<div class={tabs}>
			<button
				id={`${id}-formatted`}
				class={action}
				type="button"
				aria-pressed={!compare}
				onclick={() => (compare = false)}
			>
				{review.revision ? `Revision ${review.revision}` : "Formatted"}
			</button>
			<button class={action} type="button" aria-pressed={compare} onclick={() => (compare = true)}>
				Changes
			</button>
		</div>
		{#if compare}
			{const diff = $derived(changes(prompt, text))}
			{#if diff}
				<div class={[fold, bodyText]}>
					{#each diff as part}
						{#if part.kind === "added"}
							<ins class={css({ color: "success", background: "successSurface" })}>{part.text}</ins>
						{:else if part.kind === "removed"}
							<del class={css({ color: "danger" })}>{part.text}</del>
						{:else}
							{part.text}
						{/if}
					{/each}
				</div>
			{:else}
				<p class={note}>This prompt is too long to highlight changes.</p>
				<p class={bodyText}>{text}</p>
			{/if}
		{:else}
			<textarea
				id={`${id}-result`}
				aria-label="Formatted prompt"
				class={css(controlBase, editor, {
					minHeight: "7.5rem",
					fontFamily: "display",
					fontSize: "1.22rem",
					lineHeight: 1.4,
					fontWeight: 400,
				})}
				rows="6"
				readonly={busy || (config.creativeSuggestions && !!review.critique)}
				bind:value={review.candidate}
			></textarea>
		{/if}
	</div>
{/snippet}

{#snippet reviewActions()}
	{#if !busy && !stale}
		{#if config.creativeSuggestions && followUp && !review.notes && !review.critique}
			<p class={note}>Add instructions to describe what you’d like to change.</p>
		{/if}
		{#if review.notes}
			<div class={stack}>
				{@render directions()}
				{@render destination()}
				<div class={[row, buttons]}>
					<button
						class={action}
						type="button"
						onclick={() => {
							review.notes = false;
							review.instructions = "";
						}}
					>
						Cancel
					</button>
					<button
						class={primary}
						type="button"
						disabled={!review.instructions.trim() || !!problem}
						onclick={() => request("refine", review.instructions)}
					>
						Refine prompt
					</button>
				</div>
			</div>
		{:else if review.critique && config.creativeSuggestions}
			<div class={[fold, stack]}>
				<strong>Suggested edits</strong>
				<p class={bodyText}>{review.critique.critique}</p>
				{#each review.critique.ideas as idea, i}
					<label
						class={css({
							display: "flex",
							alignItems: "baseline",
							gap: "0.5rem",
							overflowWrap: "anywhere",
						})}
					>
						<input type="checkbox" value={idea} bind:group={review.selected}>
						{i + 1}. {idea}
					</label>
				{/each}
				{@render destination()}
				<div class={row}>
					<button class={action} type="button" onclick={() => (review.critique = undefined)}>
						Dismiss
					</button>
					<button
						class={primary}
						type="button"
						disabled={!review.selected.length || !!problem}
						onclick={() => request("refine", review.selected.join("\n"))}
					>
						Refine with selection
					</button>
				</div>
			</div>
		{:else}
			<div class={row}>
				<button
					type="button"
					class={action}
					onclick={() => {
						review.notes = true;
						focus(`${id}-instructions`);
					}}
				>
					<Icon name="forward" />Add instructions
				</button>
				{#if config.creativeSuggestions}
					<button
						type="button"
						class={action}
						disabled={!!problem}
						onclick={() => request("suggest")}
					>
						Suggest edits
					</button>
				{/if}
			</div>
			{#if config.creativeSuggestions}
				{@render destination()}
			{/if}
			<div class={[row, buttons]}>
				<button type="button" class={action} onclick={dismiss}>Keep original</button>
				<button type="button" class={primary} disabled={!!problem} onclick={apply}>
					Use this prompt
				</button>
			</div>
		{/if}
	{/if}
{/snippet}

{#snippet status()}
	<div role="status" class={css({ "&:empty": { display: "none" } })}>
		{#if busy}
			<div class={row}>
				<p class={note}>Waiting for {config.model}…</p>
				<button type="button" class={action} onclick={cancel}>Stop waiting</button>
			</div>
		{:else if stale}
			<p class={caution}>
				Your draft or connection changed. You can still copy this reply.
				<button type="button" class={textAction} onclick={reset}>Review again</button>
			</p>
		{:else if review.error}
			<p class={caution}>{review.error}</p>
		{:else if config.base && problem}
			<p class={note}>{problem}</p>
		{/if}
	</div>
{/snippet}

<div class={reviewing ? paired : undefined}>
	<div
		class={css({
			display: "grid",
			gridTemplateColumns: "minmax(0, 1fr)",
			gap: "0.35rem",
			minWidth: 0,
		})}
	>
		<div class={row}>
			{@render heading()}
			{#if reviewing}
				<strong class={label}>Original</strong>
				<button
					type="button"
					class={action}
					data-enhancer
					aria-label="Collapse prompt enhancer"
					onclick={() => {
						open = false;
						focus(trigger);
					}}
				>
					<Icon name="open" />
				</button>
			{:else}
				<button
					data-enhancer
					type="button"
					id={trigger}
					aria-expanded={open}
					aria-haspopup={mobile.current ? "dialog" : undefined}
					class={[
						action,
						css({
							minHeight: "44px",
							marginBlock: "-10px",
							flexWrap: "wrap",
							"& svg": { width: "1rem", height: "1rem" },
						}),
					]}
					aria-describedby={`${trigger}-status`}
					aria-label="Prompt enhancer"
					onclick={() => (open = !open)}
				>
					<Icon name={open ? "open" : "wand"} />Enhance
					<span id={`${trigger}-status`} class={css({ _empty: { display: "none" } })}>
						{#if !config.base}
							<span
								class={css({
									borderLeft: "1px solid {colors.line}",
									paddingLeft: "0.55rem",
									marginLeft: "0.3rem",
									fontWeight: 450,
								})}
								>Set up</span
							>
						{:else if !open && busy}
							<span class={note}>Waiting for reply…</span>
						{:else if !open && review.error}
							<span class={note}>Request failed</span>
						{:else if !open && !asking}
							<span class={note}>{stale ? "Earlier reply" : "Review ready"}</span>
						{/if}
					</span>
				</button>
			{/if}
		</div>
		{@render original()}
	</div>
	{#if reviewing}
		<div data-enhancer>{@render result()}</div>
	{/if}
</div>
{#if undo && undo.after === prompt}
	<div data-enhancer class={row} role="status">
		<p class={note}>Draft updated.</p>
		<button
			type="button"
			class={action}
			onclick={() => {
				if (undo) onchange(undo.before);
				undo = undefined;
				focus(id);
			}}
		>
			Undo
		</button>
	</div>
{/if}
{#if open}
	{#if mobile.current}
		<dialog
			bind:this={dialog}
			data-enhancer
			aria-labelledby={`${id}-title`}
			onclose={() => (open = false)}
			class={css({
				width: "min(100%, 34rem)",
				maxWidth: "100%",
				maxHeight: "94dvh",
				overflowY: "auto",
				border: "1px solid {colors.line}",
				borderRadius: "14px",
				background: "surface",
				color: "ink",
				padding: "1rem",
				_backdrop: { background: "rgb(12 10 16 / 64%)" },
			})}
		>
			<div class={stack}>
				<div class={row}>
					<h2 id={`${id}-title`}>Prompt enhancer</h2>
					<button
						type="button"
						aria-label="Close prompt enhancer"
						class={[action, css({ minWidth: "44px", justifyContent: "center" })]}
						onclick={() => dialog?.close()}
					>
						<Icon name="remove" />
					</button>
				</div>
				{#if asking}
					<div class={fold}>
						<strong>Original prompt</strong>
						<p class={bodyText}>{prompt}</p>
					</div>
					{@render start()}
				{:else}
					<details>
						<summary
							class={css({
								cursor: "pointer",
								color: "muted",
								fontSize: "0.875rem",
								fontWeight: 600,
								paddingBlock: "0.6rem",
							})}
						>
							Show original
						</summary>
						<p class={bodyText}>{prompt}</p>
					</details>
					{@render result()}
					{@render reviewActions()}
				{/if}
				{@render status()}
			</div>
		</dialog>
	{:else}
		<div data-enhancer class={stack}>
			{#if asking}
				{@render start()}
			{:else}
				{@render reviewActions()}
			{/if}
			{@render status()}
		</div>
	{/if}
{/if}
